// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test, Vm} from "forge-std/Test.sol";
import {IReactive} from "reactive-lib/interfaces/IReactive.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {ISystemContract} from "reactive-lib/interfaces/ISystemContract.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LastcallHub} from "../src/unichain/LastcallHub.sol";
import {LastcallResolver} from "../src/reactive/LastcallResolver.sol";
import {LastcallAutopilot} from "../src/reactive/LastcallAutopilot.sol";
import {AutopilotMaker} from "../src/unichain/AutopilotMaker.sol";
import {TestUSD} from "../src/unichain/TestUSD.sol";
import {DemoFeed} from "../src/base/DemoFeed.sol";
import {Predicate} from "../src/shared/Predicate.sol";
import {IConditionalTokens} from "../src/interfaces/IConditionalTokens.sol";
import {MockSystem} from "./utils/MockSystem.sol";

/// @notice The Autopilot loop in one EVM: Chainlink print on Base -> Autopilot on Lasna ->
/// maker opens a round on Unichain -> resolver closes it -> Autopilot replaces it.
contract AutopilotTest is Test {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    uint256 constant BASE = 84532;
    uint256 constant UNICHAIN = 1301;
    uint256 constant ANSWER_UPDATED = uint256(keccak256("AnswerUpdated(int256,uint256,uint256)"));
    address constant CRON = 0x0000000000000000000000000000000000fffFfF;
    uint256 constant CRON10 = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 constant CRON1000 = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;

    MockSystem sys;
    IConditionalTokens ctf;
    TestUSD usd;
    DemoFeed feed; // stands in for the Chainlink aggregator: same event
    LastcallResolver resolver;
    LastcallHub hub;
    LastcallAutopilot pilot;
    AutopilotMaker maker;

    address proxy = makeAddr("callbackProxy");
    address alice = makeAddr("alice");
    uint256 handled; // callbacks already executed

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));

        ctf = IConditionalTokens(deployCode("ConditionalTokens.sol:ConditionalTokens"));
        usd = new TestUSD();
        feed = new DemoFeed("ETH / USD", 3_000e8);

        resolver = new LastcallResolver();
        hub = new LastcallHub(IPayable(payable(proxy)), address(resolver), ctf, IERC20(address(usd)));
        resolver.setHub(UNICHAIN, address(hub));

        pilot = new LastcallAutopilot();
        maker = new AutopilotMaker(IPayable(payable(proxy)), address(pilot), hub, BASE, address(feed));
        pilot.configure(BASE, address(feed), UNICHAIN, address(hub), address(maker));
        usd.transfer(address(maker), 10_000e6);

        usd.transfer(alice, 10_000e6);
        vm.prank(alice);
        usd.approve(address(hub), type(uint256).max);
    }

    // ------------------------------------------------------------------ helpers

    function _record(uint256 chainId, address emitter, Vm.Log memory l)
        internal
        view
        returns (IReactive.LogRecord memory r)
    {
        uint256[4] memory t;
        for (uint256 i = 0; i < l.topics.length; i++) {
            t[i] = uint256(l.topics[i]);
        }
        r = IReactive.LogRecord({
            chainId: chainId,
            contractAddress: emitter,
            topic0: t[0],
            topic1: t[1],
            topic2: t[2],
            topic3: t[3],
            data: l.data,
            blockNumber: block.number,
            opCode: l.topics.length,
            blockHash: 0,
            txHash: uint256(keccak256(abi.encode(emitter, l.data, block.timestamp))),
            logIndex: 0
        });
    }

    /// Delivers every hub/feed log from the last recorded batch to both reactive contracts,
    /// then runs any callbacks they asked for, until nothing new happens.
    function _pump() internal {
        for (uint256 round = 0; round < 8; round++) {
            Vm.Log[] memory logs = vm.getRecordedLogs();
            bool any = false;
            for (uint256 i = 0; i < logs.length; i++) {
                uint256 chainId;
                if (logs[i].emitter == address(feed)) chainId = BASE;
                else if (logs[i].emitter == address(hub)) chainId = UNICHAIN;
                else continue;
                IReactive.LogRecord memory r = _record(chainId, logs[i].emitter, logs[i]);
                vm.startPrank(SYSTEM);
                resolver.react(r);
                pilot.react(r);
                vm.stopPrank();
                any = true;
            }
            vm.recordLogs();
            while (handled < sys.callbackCount()) {
                _execute(handled++);
                any = true;
            }
            if (!any) return;
        }
    }

    function _execute(uint256 i) internal {
        ISystemContract.CallbackConfiguration_V_1_0 memory c = sys.callback(i);
        assertEq(c.chainId, UNICHAIN);
        bytes memory p = c.payload;
        address rvm = c.recipient == address(maker) ? address(pilot) : address(resolver);
        assembly {
            mstore(add(p, 36), rvm)
        }
        vm.prank(proxy);
        (bool ok,) = c.recipient.call{gas: c.gasLimit}(p);
        assertTrue(ok, "callback reverted");
    }

    function _print(int256 price) internal {
        vm.recordLogs();
        feed.push(price);
        _pump();
    }

    function _rounds() internal view returns (uint256[] memory) {
        return maker.allRounds();
    }

    function _cronTicks(uint256 n) internal {
        IReactive.LogRecord memory r;
        r.chainId = block.chainid;
        r.contractAddress = CRON;
        r.topic0 = CRON1000;
        r.opCode = 1;
        for (uint256 i = 0; i < n; i++) {
            vm.prank(SYSTEM);
            pilot.react(r);
        }
    }

    function _feedSub(uint256 i) internal view returns (bool) {
        (uint256 c, address s, uint256 t0,) = sys.subs(i);
        return c == BASE && s == address(feed) && t0 == ANSWER_UPDATED;
    }

    // ------------------------------------------------------------------ tests

    function test_configure_subscriptionsAndListens() public view {
        // resolver: 3. pilot: MarketCreated(creator = maker), MarketResolved, Cron1000, then the feed.
        assertEq(sys.subCount(), 7);
        (uint256 c, address s, uint256 t0,) = sys.subs(3);
        assertEq(c, UNICHAIN);
        assertEq(s, address(hub));
        (,, t0,) = sys.subs(5);
        assertEq(t0, CRON1000);
        assertTrue(_feedSub(6));
        assertTrue(pilot.listening());
    }

    function test_configure_onlyOnceAndOnlyOwner() public {
        vm.expectRevert(LastcallAutopilot.AlreadyConfigured.selector);
        pilot.configure(BASE, address(feed), UNICHAIN, address(hub), address(maker));
        vm.prank(alice);
        vm.expectRevert(LastcallAutopilot.NotOwner.selector);
        pilot.configure(BASE, address(feed), UNICHAIN, address(hub), address(maker));
    }

    function test_firstPrint_opensRound_thenStopsListening() public {
        _print(3_010e8);
        uint256[] memory ids = _rounds();
        assertEq(ids.length, 1);
        assertEq(pilot.openRounds(), 1);
        assertEq(pilot.pending(), 0);
        assertTrue(pilot.isRound(ids[0]));
        assertFalse(pilot.listening());
        assertEq(sys.unsubCount(), 1);
        assertEq(sys.lastUnsubTopic(), ANSWER_UPDATED);

        LastcallHub.Market memory m = hub.getMarket(ids[0]);
        assertEq(uint8(m.status), uint8(LastcallHub.Status.Open));
        assertEq(m.orderDelay, 5);
        assertEq(m.deadline, block.timestamp + 2 hours);
        assertEq(hub.lpShares(ids[0], address(maker)), 200e6);

        Predicate.Spec memory s = hub.getSpec(ids[0]);
        assertEq(s.source, address(feed));
        assertEq(s.op, Predicate.OP_GTE);
        // 3,010 * 1.005 = 3,025.05 -> rounded up to 3,026
        assertEq(s.threshold, 3_026e8);
        (LastcallResolver.State st,,,,,,,,) = resolver.tracked(ids[0]);
        assertEq(uint8(st), uint8(LastcallResolver.State.Open)); // resolver picked it up too

        // Prints while not listening cost nothing and change nothing.
        _print(3_011e8);
        assertEq(_rounds().length, 1);
        assertEq(pilot.prints(), 1);
    }

    function test_question_readsWell() public view {
        assertEq(
            maker.questionFor(3_026e8, true),
            "Will Chainlink ETH/USD on Base Sepolia print $3,026 or higher in the next 2h?"
        );
        assertEq(
            maker.questionFor(103_005e8, false),
            "Will Chainlink ETH/USD on Base Sepolia print $103,005 or lower in the next 2h?"
        );
        assertEq(maker.thresholdFor(3_010e8, false), 2_994e8); // 3,010 * 0.995 = 2,994.95 -> 2,994
    }

    function test_cronTopsUp_alternatesSides_respectsMax() public {
        _print(3_000e8);
        _cronTicks(1); // everyTicks = 2: not yet
        assertFalse(pilot.listening());
        _cronTicks(1);
        assertTrue(pilot.listening());
        _print(3_002e8);
        uint256[] memory ids = _rounds();
        assertEq(ids.length, 2);
        assertEq(hub.getSpec(ids[0]).op, Predicate.OP_GTE);
        assertEq(hub.getSpec(ids[1]).op, Predicate.OP_LTE);

        _cronTicks(4); // full: never listens
        assertFalse(pilot.listening());
        _print(3_003e8);
        assertEq(_rounds().length, 2);
        assertEq(pilot.openRounds(), 2);
    }

    function test_resolvedRound_isReplacedAndRecycled() public {
        _print(3_000e8); // up round, line 3,015
        uint256 first = _rounds()[0];

        vm.prank(alice);
        hub.buy(first, 1, 100e6, 0); // queued NO order
        vm.warp(block.timestamp + 6);
        vm.prank(alice);
        hub.buy(first, 0, 1e6, 0); // settles alice's NO order

        uint256 before = usd.balanceOf(address(maker));
        vm.warp(block.timestamp + 10 minutes);
        _print(3_016e8); // crosses 3,015: resolver closes YES; pilot starts listening again
        assertEq(uint8(hub.getMarket(first).status), uint8(LastcallHub.Status.Resolved));
        assertEq(hub.getMarket(first).outcome, 0);
        assertFalse(pilot.isRound(first));
        assertEq(pilot.closed(), 1);
        assertTrue(pilot.listening());

        _print(3_017e8); // next print opens the replacement (down) and recycles the first
        uint256[] memory ids = _rounds();
        assertEq(ids.length, 2);
        assertEq(hub.getSpec(ids[1]).op, Predicate.OP_LTE);
        assertEq(hub.getSpec(ids[1]).threshold, 3_001e8); // 3,017 * 0.995 = 3,001.9

        (,,,,, bool recycled) = maker.rounds(first);
        assertTrue(recycled);
        // Alice bet NO and lost, so the recycled round returned more than the 200 that seeded
        // the next one: the maker ends up ahead.
        assertGt(usd.balanceOf(address(maker)), before);
    }

    function test_noRound_resolvesViaDeadline_thenReplaced() public {
        _print(3_000e8);
        uint256 first = _rounds()[0];
        vm.warp(block.timestamp + 2 hours + 21 seconds);
        // resolver's cron sweep resolves NO
        IReactive.LogRecord memory r;
        r.chainId = block.chainid;
        r.contractAddress = CRON;
        r.topic0 = CRON10;
        r.opCode = 1;
        vm.recordLogs();
        vm.prank(SYSTEM);
        resolver.react(r);
        _pump();
        assertEq(hub.getMarket(first).outcome, 1);
        assertTrue(pilot.listening());
        _print(2_990e8);
        assertEq(_rounds().length, 2);
        assertEq(pilot.openRounds(), 1);
    }

    function test_pause_stopsListeningAndRounds() public {
        pilot.setPaused(true);
        assertFalse(pilot.listening());
        _print(3_000e8);
        assertEq(sys.callbackCount(), 0);
        pilot.setPaused(false);
        assertTrue(pilot.listening());

        maker.setPaused(true);
        _print(3_001e8);
        assertEq(_rounds().length, 0); // maker refused
        assertEq(pilot.pending(), 1);
        vm.warp(block.timestamp + 21 minutes);
        maker.setPaused(false);
        _cronTicks(2); // pending expired, room again
        assertTrue(pilot.listening());
        _print(3_002e8);
        assertEq(_rounds().length, 1);
    }

    function test_kick_onlyOwner() public {
        _print(3_000e8);
        assertFalse(pilot.listening());
        vm.prank(alice);
        vm.expectRevert(LastcallAutopilot.NotOwner.selector);
        pilot.kick();
        pilot.kick();
        assertTrue(pilot.listening());
    }

    function test_lowBalance_skips() public {
        maker.withdrawCollateral(usd.balanceOf(address(maker)));
        _print(3_000e8);
        assertEq(_rounds().length, 0);
    }

    function test_onlyAutopilotCanOpen() public {
        vm.prank(proxy);
        vm.expectRevert();
        maker.openRound(address(resolver), 3_000e8, 0, true);
        vm.prank(alice);
        vm.expectRevert();
        maker.openRound(address(pilot), 3_000e8, 0, true);
    }

    function test_react_onlySystem() public {
        IReactive.LogRecord memory r;
        vm.expectRevert();
        pilot.react(r);
    }

    function test_paramsCapped() public {
        vm.expectRevert(LastcallAutopilot.BadParams.selector);
        pilot.setParams(4, 2);
        vm.expectRevert(LastcallAutopilot.BadParams.selector);
        pilot.setParams(2, 0);
        vm.expectRevert(LastcallAutopilot.BadParams.selector);
        pilot.setParams(2, 13);
        pilot.setParams(3, 4);
        assertEq(pilot.maxOpen(), 3);

        vm.expectRevert(AutopilotMaker.BadParams.selector);
        maker.setParams(5, 2 hours, 5, 200e6);
        vm.expectRevert(AutopilotMaker.BadParams.selector);
        maker.setParams(40, 2 hours, 5, 5_000e6);
        vm.expectRevert(AutopilotMaker.BadParams.selector);
        maker.setParams(40, 2 hours, 60, 200e6);
        maker.setParams(30, 1 hours, 5, 100e6);
        assertEq(
            maker.questionFor(3_000e8, true),
            "Will Chainlink ETH/USD on Base Sepolia print $3,000 or higher in the next 1h?"
        );

        vm.prank(alice);
        vm.expectRevert(AutopilotMaker.NotOwner.selector);
        maker.setParams(30, 1 hours, 5, 100e6);
        vm.prank(alice);
        vm.expectRevert(LastcallAutopilot.NotOwner.selector);
        pilot.setPaused(true);
    }

    function test_callbackGas_fitsLimit() public {
        // Fill the recycle window with resolved rounds, then measure the worst-case open.
        for (uint256 k = 0; k < 6; k++) {
            _print(3_000e8);
            uint256 id = _rounds()[k];
            Predicate.Spec memory s = hub.getSpec(id);
            vm.warp(block.timestamp + 1 minutes);
            _print(s.op == Predicate.OP_GTE ? s.threshold : s.threshold - 1); // closes it, pilot listens again
            assertEq(uint8(hub.getMarket(id).status), uint8(LastcallHub.Status.Resolved));
        }
        vm.recordLogs();
        feed.push(3_000e8);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        vm.prank(SYSTEM);
        pilot.react(_record(BASE, address(feed), logs[0]));
        ISystemContract.CallbackConfiguration_V_1_0 memory c = sys.callback(sys.callbackCount() - 1);
        assertEq(c.recipient, address(maker));
        bytes memory p = c.payload;
        address rvm = address(pilot);
        assembly {
            mstore(add(p, 36), rvm)
        }
        uint256 g = gasleft();
        vm.prank(proxy);
        (bool ok,) = address(maker).call{gas: c.gasLimit}(p);
        uint256 used = g - gasleft();
        assertTrue(ok);
        assertLt(used, (uint256(c.gasLimit) * 3) / 4);
        assertEq(_rounds().length, 7);
    }
}
