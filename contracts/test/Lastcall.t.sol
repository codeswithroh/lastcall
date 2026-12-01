// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { Test, Vm } from "forge-std/Test.sol";
import { IReactive } from "reactive-lib/interfaces/IReactive.sol";
import { IPayable } from "reactive-lib/interfaces/IPayable.sol";
import { ISystemContract } from "reactive-lib/interfaces/ISystemContract.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { LastcallHub } from "../src/unichain/LastcallHub.sol";
import { LastcallResolver } from "../src/reactive/LastcallResolver.sol";
import { TestUSD } from "../src/unichain/TestUSD.sol";
import { DemoFeed } from "../src/base/DemoFeed.sol";
import { Predicate } from "../src/shared/Predicate.sol";
import { IConditionalTokens } from "../src/interfaces/IConditionalTokens.sol";
import { MockSystem } from "./utils/MockSystem.sol";

/// @notice Replays the whole loop in one EVM: Base event -> Lasna react() -> Unichain callback.
contract LastcallTest is Test {
    address constant SYSTEM = 0x8888888888888888888888888888888888888888;
    address constant CRON = 0x0000000000000000000000000000000000fffFfF;
    uint256 constant CRON10 = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 constant CRON1000 = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;
    uint256 constant BASE = 84532;
    uint256 constant UNICHAIN = 1301;
    uint256 constant ANSWER_UPDATED = uint256(keccak256("AnswerUpdated(int256,uint256,uint256)"));

    MockSystem sys;
    IConditionalTokens ctf;
    TestUSD usd;
    DemoFeed feed;
    LastcallResolver resolver;
    LastcallHub hub;

    address proxy = makeAddr("callbackProxy");
    address creator = makeAddr("creator");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        vm.warp(1_800_000_000);
        vm.etch(SYSTEM, address(new MockSystem()).code);
        sys = MockSystem(payable(SYSTEM));

        ctf = IConditionalTokens(deployCode("ConditionalTokens.sol:ConditionalTokens"));
        usd = new TestUSD();
        feed = new DemoFeed("ETH / USD", 3_500e8);

        resolver = new LastcallResolver();
        hub = new LastcallHub(IPayable(payable(proxy)), address(resolver), ctf, IERC20(address(usd)));
        resolver.setHub(UNICHAIN, address(hub));

        for (uint256 i = 0; i < 3; i++) {
            address u = [creator, alice, bob][i];
            usd.transfer(u, 100_000e6);
            vm.prank(u);
            usd.approve(address(hub), type(uint256).max);
            vm.prank(u);
            ctf.setApprovalForAll(address(hub), true);
        }
    }

    // ------------------------------------------------------------------ helpers

    function _spec(int256 threshold) internal view returns (Predicate.Spec memory) {
        return Predicate.Spec({
            chainId: BASE,
            source: address(feed),
            topic0: ANSWER_UPDATED,
            topic1: 0,
            field: 1, // topic1 = int256 current
            op: Predicate.OP_GTE,
            threshold: threshold
        });
    }

    function _create(int256 threshold, uint64 ttl) internal returns (uint256 id) {
        return _createWithDelay(threshold, ttl, 0);
    }

    function _createWithDelay(int256 threshold, uint64 ttl, uint32 delay) internal returns (uint256 id) {
        vm.recordLogs();
        vm.prank(creator);
        id = hub.createMarket(_spec(threshold), uint64(block.timestamp) + ttl, 1_000e6, delay, "ETH >= threshold?");
        _deliver(UNICHAIN, address(hub), _findLog(vm.getRecordedLogs(), address(hub), LastcallHub.MarketCreated.selector));
    }

    function _findLog(Vm.Log[] memory logs, address emitter, bytes32 topic0) internal pure returns (Vm.Log memory) {
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].emitter == emitter && logs[i].topics[0] == topic0) return logs[i];
        }
        revert("log not found");
    }

    function _deliver(uint256 chainId, address emitter, Vm.Log memory l) internal {
        uint256[4] memory t;
        for (uint256 i = 0; i < l.topics.length; i++) {
            t[i] = uint256(l.topics[i]);
        }
        IReactive.LogRecord memory r = IReactive.LogRecord({
            chainId: chainId,
            contractAddress: emitter,
            topic0: t[0],
            topic1: t[1],
            topic2: t[2],
            topic3: t[3],
            data: l.data,
            blockNumber: block.number,
            opCode: l.topics.length,
            blockHash: uint256(blockhash(block.number - 1)),
            txHash: uint256(keccak256(abi.encode(emitter, l.data, block.timestamp))),
            logIndex: 0
        });
        vm.prank(SYSTEM);
        resolver.react(r);
    }

    function _cron() internal {
        IReactive.LogRecord memory r;
        r.chainId = block.chainid;
        r.contractAddress = CRON;
        r.topic0 = CRON10;
        r.opCode = 1;
        r.data = abi.encode(block.number);
        vm.prank(SYSTEM);
        resolver.react(r);
    }

    function _push(int256 price) internal {
        vm.recordLogs();
        feed.push(price);
        _deliver(BASE, address(feed), _findLog(vm.getRecordedLogs(), address(feed), DemoFeed.AnswerUpdated.selector));
    }

    /// Executes the callback the way the proxy would: first argument replaced by the requester.
    function _executeCallback(uint256 i) internal returns (bool ok) {
        ISystemContract.CallbackConfiguration_V_1_0 memory c = sys.callback(i);
        assertEq(c.chainId, UNICHAIN);
        assertEq(c.recipient, address(hub));
        bytes memory p = c.payload;
        address rvm = address(resolver);
        assembly {
            mstore(add(p, 36), rvm) // selector (4) + first word
        }
        vm.prank(proxy);
        (ok,) = c.recipient.call{ gas: c.gasLimit }(p);
    }

    function _deliverResolvedAck() internal {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        _deliver(UNICHAIN, address(hub), _findLog(logs, address(hub), LastcallHub.MarketResolved.selector));
    }

    function _status(uint256 id) internal view returns (LastcallHub.Status s, uint8 outcome) {
        LastcallHub.Market memory m = hub.getMarket(id);
        return (m.status, m.outcome);
    }

    function _state(uint256 id) internal view returns (LastcallResolver.State s, uint8 attempts) {
        (s,, attempts,,,,,,) = resolver.tracked(id);
    }

    // ------------------------------------------------------------------ tests

    function test_wiring_subscribesHubAndCron() public view {
        assertEq(sys.subCount(), 3);
        (uint256 c0, address s0,,) = sys.subs(0);
        assertEq(c0, UNICHAIN);
        assertEq(s0, address(hub));
        (,address s2, uint256 t2,) = sys.subs(2);
        assertEq(s2, CRON);
        assertEq(t2, CRON1000); // only the cheap ~17 min tick while idle
        assertFalse(resolver.fineCron());
    }

    function test_createMarket_subscribesToAnswerSourceAtRuntime() public {
        uint256 id = _create(4_000e8, 1 hours);
        assertEq(sys.subCount(), 4);
        (uint256 c, address s, uint256 t0, uint256 t1) = sys.subs(3);
        assertEq(c, BASE);
        assertEq(s, address(feed));
        assertEq(t0, ANSWER_UPDATED);
        assertEq(t1, 0xa65f96fc951c35ead38878e0f0b7a3c744a6f5ccc1476b313353ce31712313ad); // REACTIVE_IGNORE
        (LastcallResolver.State st,) = _state(id);
        assertEq(uint8(st), uint8(LastcallResolver.State.Open));
        assertEq(hub.yesPrice(id), 500_000);

        // A second market on the same source shares the subscription.
        _create(5_000e8, 1 hours);
        assertEq(sys.subCount(), 4);
    }

    function test_fullLoop_answerClosesMarketAndPaysWinners() public {
        uint256 id = _create(4_000e8, 1 hours);

        vm.prank(alice);
        (, uint256 aliceYes) = hub.buy(id, 0, 200e6, 0);
        vm.prank(bob);
        (, uint256 bobNo) = hub.buy(id, 1, 100e6, 0);
        assertGt(aliceYes, 200e6); // bought below 1.00
        assertGt(bobNo, 100e6);

        // Below threshold: nothing happens.
        _push(3_900e8);
        assertEq(sys.callbackCount(), 0);

        // The answer lands on Base.
        _push(4_050e8);
        assertEq(sys.callbackCount(), 1);
        (LastcallResolver.State st, uint8 attempts) = _state(id);
        assertEq(uint8(st), uint8(LastcallResolver.State.Requested));
        assertEq(attempts, 1);

        vm.recordLogs();
        assertTrue(_executeCallback(0));
        (LastcallHub.Status s, uint8 outcome) = _status(id);
        assertEq(uint8(s), uint8(LastcallHub.Status.Resolved));
        assertEq(outcome, 0);
        _deliverResolvedAck();
        (st,) = _state(id);
        assertEq(uint8(st), uint8(LastcallResolver.State.Done));

        // Trading is closed: a late buyer cannot take LP money.
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(LastcallHub.MarketNotOpen.selector, id));
        hub.buy(id, 0, 100e6, 0);

        // Winners redeem on the standard CTF.
        bytes32 cond = hub.getMarket(id).conditionId;
        uint256[] memory sets = new uint256[](2);
        sets[0] = 1;
        sets[1] = 2;
        uint256 before = usd.balanceOf(alice);
        vm.prank(alice);
        ctf.redeemPositions(address(usd), bytes32(0), cond, sets);
        assertEq(usd.balanceOf(alice) - before, aliceYes);

        before = usd.balanceOf(bob);
        vm.prank(bob);
        ctf.redeemPositions(address(usd), bytes32(0), cond, sets);
        assertEq(usd.balanceOf(bob), before); // NO lost
    }

    function test_deadline_resolvesNoViaCron() public {
        uint256 id = _create(4_000e8, 1 hours);
        vm.warp(block.timestamp + 1 hours);
        // Trading stops exactly at the deadline, before any callback.
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(LastcallHub.TradingClosed.selector, id));
        hub.buy(id, 0, 10e6, 0);

        _cron(); // inside grace: no decision yet
        assertEq(sys.callbackCount(), 0);
        vm.warp(block.timestamp + 21);
        _cron();
        assertEq(sys.callbackCount(), 1);
        assertTrue(_executeCallback(0));
        (, uint8 outcome) = _status(id);
        assertEq(outcome, 1);
    }

    function test_answerAfterGrace_isIgnored() public {
        uint256 id = _create(4_000e8, 1 hours);
        vm.warp(block.timestamp + 1 hours + 21);
        _push(4_100e8);
        assertEq(sys.callbackCount(), 0);
        _cron();
        assertEq(sys.callbackCount(), 1);
        assertTrue(_executeCallback(0));
        (, uint8 outcome) = _status(id);
        assertEq(outcome, 1);
    }

    function test_retry_whenNoAck() public {
        uint256 id = _create(4_000e8, 1 hours);
        _push(4_100e8);
        assertEq(sys.callbackCount(), 1);
        // Callback was lost: no MarketResolved arrives. Cron re-sends after RETRY_AFTER.
        vm.warp(block.timestamp + 30);
        _cron();
        assertEq(sys.callbackCount(), 1);
        vm.warp(block.timestamp + 20);
        _cron();
        assertEq(sys.callbackCount(), 2);
        (, uint8 attempts) = _state(id);
        assertEq(attempts, 2);
        // The duplicate is harmless.
        assertTrue(_executeCallback(1));
        assertTrue(_executeCallback(0));
        (LastcallHub.Status s, uint8 outcome) = _status(id);
        assertEq(uint8(s), uint8(LastcallHub.Status.Resolved));
        assertEq(outcome, 0);
    }

    function test_retry_givesUpAfterMaxAttempts() public {
        uint256 id = _create(4_000e8, 1 hours);
        _push(4_100e8);
        for (uint256 i = 0; i < 4; i++) {
            vm.warp(block.timestamp + 46);
            _cron();
        }
        assertEq(sys.callbackCount(), 4);
        (LastcallResolver.State st,) = _state(id);
        assertEq(uint8(st), uint8(LastcallResolver.State.Done));
        assertEq(resolver.activeCount(), 0);
    }

    function test_resolve_onlyFromProxyAndResolver() public {
        uint256 id = _create(4_000e8, 1 hours);
        vm.expectRevert();
        hub.resolve(address(resolver), id, 0, 0, 0, 0, 0);

        vm.prank(proxy);
        vm.expectRevert(
            abi.encodeWithSignature("CallbackNotAuthorized(address,address)", address(this), address(resolver))
        );
        hub.resolve(address(this), id, 0, 0, 0, 0, 0);
    }

    function test_react_onlySystem() public {
        IReactive.LogRecord memory r;
        vm.expectRevert();
        resolver.react(r);
    }

    function test_topic1Filter_andDataField() public {
        // Market: "round 7 of the feed reports at all" (topic2 = roundId, EXISTS with a topic1 filter
        // is not this; use field = topic2 == 7)
        Predicate.Spec memory s = _spec(0);
        s.field = 2;
        s.op = Predicate.OP_EQ;
        s.threshold = 3; // roundId 3
        vm.recordLogs();
        vm.prank(creator);
        uint256 id = hub.createMarket(s, uint64(block.timestamp) + 1 hours, 1_000e6, 0, "Does round 3 print?");
        _deliver(UNICHAIN, address(hub), _findLog(vm.getRecordedLogs(), address(hub), LastcallHub.MarketCreated.selector));

        _push(3_600e8); // round 2
        assertEq(sys.callbackCount(), 0);
        _push(3_700e8); // round 3
        assertEq(sys.callbackCount(), 1);
        id;
    }

    function test_predicate_dataWord() public pure {
        uint256[3] memory topics;
        bytes memory data = abi.encode(uint256(11), int256(-5), uint256(99));
        (bool ok, int256 v) = Predicate.read(5, 1, topics, data);
        assertTrue(ok);
        assertEq(v, -5);
        (ok,) = Predicate.read(7, 1, topics, data);
        assertFalse(ok);
        assertTrue(Predicate.holds(Predicate.OP_LT, -5, 0));
    }

    function test_sell_roundTripLosesOnlyFees() public {
        uint256 id = _create(4_000e8, 1 hours);
        vm.startPrank(alice);
        uint256 before = usd.balanceOf(alice);
        (, uint256 got) = hub.buy(id, 0, 100e6, 0);
        (, uint256 back) = hub.sell(id, 0, got, 0);
        vm.stopPrank();
        uint256 lost = before - usd.balanceOf(alice);
        assertEq(lost, 100e6 - back);
        assertLe(lost, 4.1e6); // ~2% in, ~2% out
    }

    function testFuzz_buyKeepsInvariant(uint96 a, uint96 b, bool sideA, bool sideB) public {
        uint256 id = _create(4_000e8, 1 hours);
        uint256 amtA = bound(uint256(a), 1e4, 50_000e6);
        uint256 amtB = bound(uint256(b), 1e4, 40_000e6);
        LastcallHub.Market memory m0 = hub.getMarket(id);
        uint256 k0 = m0.yesReserve * m0.noReserve;
        vm.prank(alice);
        hub.buy(id, sideA ? 0 : 1, amtA, 0);
        vm.prank(bob);
        hub.buy(id, sideB ? 0 : 1, amtB, 0);
        LastcallHub.Market memory m1 = hub.getMarket(id);
        assertGe(m1.yesReserve * m1.noReserve, k0);
        // The pool always holds the tokens it accounts for.
        assertGe(ctf.balanceOf(address(hub), m1.yesId), m1.yesReserve);
        assertGe(ctf.balanceOf(address(hub), m1.noId), m1.noReserve);
        uint256 p = hub.yesPrice(id);
        assertGt(p, 0);
        assertLt(p, 1e6);
    }

    function testFuzz_sellNeverPaysMoreThanBuyCost(uint96 a) public {
        uint256 id = _create(4_000e8, 1 hours);
        uint256 amt = bound(uint256(a), 1e4, 50_000e6);
        vm.startPrank(alice);
        (, uint256 got) = hub.buy(id, 1, amt, 0);
        (, uint256 back) = hub.sell(id, 1, got, 0);
        vm.stopPrank();
        assertLt(back, amt);
    }

    function test_liquidity_addAndRemoveWithFees() public {
        uint256 id = _create(4_000e8, 1 hours);
        vm.prank(alice);
        hub.buy(id, 0, 300e6, 0);
        vm.prank(bob);
        uint256 shares = hub.addLiquidity(id, 500e6);
        assertGt(shares, 0);
        vm.prank(alice);
        hub.buy(id, 1, 100e6, 0);
        uint256 before = usd.balanceOf(bob);
        vm.prank(bob);
        hub.removeLiquidity(id, shares);
        assertGt(usd.balanceOf(bob), before); // earned part of the second trade's fee
    }

    function test_createMarket_validates() public {
        Predicate.Spec memory s = _spec(1);
        s.op = 9;
        vm.prank(creator);
        vm.expectRevert(Predicate.BadPredicate.selector);
        hub.createMarket(s, uint64(block.timestamp) + 1 hours, 1_000e6, 0, "x");

        vm.prank(creator);
        vm.expectRevert(LastcallHub.BadDeadline.selector);
        hub.createMarket(_spec(1), uint64(block.timestamp) + 10, 1_000e6, 0, "x");
    }

    // ------------------------------------------------------------------ the anti-sniping delay

    /// The core claim: with an order delay longer than the Reactive loop, a trade placed after
    /// the answer exists is refunded, so LPs lose nothing to late traders.
    function test_delay_sniperAfterAnswerIsRefunded() public {
        uint256 id = _createWithDelay(4_000e8, 1 hours, 5);

        // The answer lands on Base. The sniper sees it and buys YES in the same second.
        vm.recordLogs();
        feed.push(4_100e8);
        Vm.Log memory answer = _findLog(vm.getRecordedLogs(), address(feed), DemoFeed.AnswerUpdated.selector);
        uint256 before = usd.balanceOf(alice);
        vm.prank(alice);
        (uint256 oid, uint256 now_) = hub.buy(id, 0, 500e6, 0);
        assertEq(now_, 0);
        assertGt(oid, 0);

        // ~2 s later Reactive delivers the answer and the market resolves.
        vm.warp(block.timestamp + 2);
        _deliver(BASE, address(feed), answer);
        assertTrue(_executeCallback(0));

        // The sniper's order matures after resolution: refunded, not filled.
        vm.warp(block.timestamp + 3);
        assertFalse(hub.settle(oid));
        assertEq(usd.balanceOf(alice), before);
        assertEq(uint8(hub.getOrder(oid).state), uint8(LastcallHub.OrderState.Refunded));
    }

    function test_delay_honestOrderFillsAfterDelay() public {
        uint256 id = _createWithDelay(4_000e8, 1 hours, 5);
        vm.prank(alice);
        (uint256 oid,) = hub.buy(id, 0, 100e6, 0);
        vm.expectRevert();
        hub.settle(oid); // not matured
        vm.warp(block.timestamp + 5);
        assertTrue(hub.settle(oid));
        assertGt(ctf.balanceOf(alice, hub.getMarket(id).yesId), 100e6);
    }

    function test_delay_nextTradeSettlesMaturedOrders() public {
        uint256 id = _createWithDelay(4_000e8, 1 hours, 5);
        vm.prank(alice);
        (uint256 o1,) = hub.buy(id, 0, 100e6, 0);
        vm.warp(block.timestamp + 6);
        vm.prank(bob);
        hub.buy(id, 1, 50e6, 0); // settles alice for free
        assertEq(uint8(hub.getOrder(o1).state), uint8(LastcallHub.OrderState.Filled));
        assertEq(hub.settleCursor(), 1);
    }

    function test_delay_sellOfLosingSideAfterAnswerIsRefunded() public {
        uint256 id = _createWithDelay(4_000e8, 1 hours, 5);
        vm.prank(bob);
        (uint256 o1,) = hub.buy(id, 1, 200e6, 0);
        vm.warp(block.timestamp + 5);
        hub.settle(o1);
        uint256 noBal = ctf.balanceOf(bob, hub.getMarket(id).noId);

        _push(4_100e8); // answer: YES. Bob tries to dump NO before the close.
        vm.prank(bob);
        (uint256 o2,) = hub.sell(id, 1, noBal, 0);
        assertTrue(_executeCallback(0));
        vm.warp(block.timestamp + 5);
        assertFalse(hub.settle(o2));
        assertEq(ctf.balanceOf(bob, hub.getMarket(id).noId), noBal); // got his worthless tokens back
    }

    function test_delay_slippageRefundsInsteadOfReverting() public {
        uint256 id = _createWithDelay(4_000e8, 1 hours, 5);
        vm.prank(alice);
        (uint256 oid,) = hub.buy(id, 0, 100e6, 500e6); // impossible minOut
        vm.warp(block.timestamp + 5);
        assertFalse(hub.settle(oid));
        assertEq(uint8(hub.getOrder(oid).state), uint8(LastcallHub.OrderState.Refunded));
    }

    function test_delay_capped() public {
        vm.prank(creator);
        vm.expectRevert(LastcallHub.BadOrderDelay.selector);
        hub.createMarket(_spec(1), uint64(block.timestamp) + 1 hours, 1_000e6, 121, "x");
    }

    function test_noDelay_sniperProfitsAtLPExpense() public {
        // The baseline Lastcall exists to fix: an instant market and a late trader.
        uint256 id = _create(4_000e8, 1 hours);
        vm.recordLogs();
        feed.push(4_100e8);
        Vm.Log memory answer = _findLog(vm.getRecordedLogs(), address(feed), DemoFeed.AnswerUpdated.selector);
        vm.prank(alice);
        (, uint256 got) = hub.buy(id, 0, 500e6, 0);
        _deliver(BASE, address(feed), answer);
        assertTrue(_executeCallback(0));
        assertGt(got, 500e6); // pays out `got` for 500 in: the difference came from LPs
    }

    // ------------------------------------------------------------------ cron economy

    function _cron1000() internal {
        IReactive.LogRecord memory r;
        r.chainId = block.chainid;
        r.contractAddress = CRON;
        r.topic0 = CRON1000;
        r.opCode = 1;
        r.data = abi.encode(block.number);
        vm.prank(SYSTEM);
        resolver.react(r);
    }

    function test_fineCron_onlyWhileNeeded() public {
        uint256 id = _create(4_000e8, 2 hours);
        assertFalse(resolver.fineCron()); // deadline far away: no 10 s billing

        // Coarse tick near the deadline switches the fine tick on.
        vm.warp(block.timestamp + 2 hours - 10 minutes);
        _cron1000();
        assertTrue(resolver.fineCron());
        (uint256 c, address s, uint256 t0,) = sys.subs(sys.subCount() - 1);
        assertEq(c, block.chainid);
        assertEq(s, CRON);
        assertEq(t0, CRON10);

        // Deadline passes, NO is requested, receipt arrives, fine tick goes away.
        vm.warp(block.timestamp + 11 minutes);
        _cron();
        assertEq(sys.callbackCount(), 1);
        vm.recordLogs();
        assertTrue(_executeCallback(0));
        _deliverResolvedAck();
        _cron();
        assertFalse(resolver.fineCron());
        assertEq(sys.lastUnsubTopic(), CRON10);
        id;
    }

    function test_fineCron_onWhileAwaitingReceipt() public {
        _create(4_000e8, 2 hours);
        _push(4_100e8);
        assertTrue(resolver.fineCron());
        vm.recordLogs();
        assertTrue(_executeCallback(0));
        _deliverResolvedAck();
        _cron();
        assertFalse(resolver.fineCron());
    }

    function test_withdraw_onlyOwner() public {
        vm.deal(address(resolver), 1 ether);
        vm.prank(alice);
        vm.expectRevert(LastcallResolver.NotOwner.selector);
        resolver.withdraw(1);
        uint256 b = address(this).balance;
        resolver.withdraw(0.5 ether);
        assertEq(address(this).balance - b, 0.5 ether);
    }

    receive() external payable { }
}
