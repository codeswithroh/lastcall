// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {Test} from "forge-std/Test.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {LastcallHub} from "../src/unichain/LastcallHub.sol";
import {TestUSD} from "../src/unichain/TestUSD.sol";
import {Predicate} from "../src/shared/Predicate.sol";
import {IConditionalTokens} from "../src/interfaces/IConditionalTokens.sol";

/// @notice Drives the hub with random trades, settles, liquidity moves, time jumps and
/// (repeated) resolve callbacks. Ghost variables record what the hub was asked to do.
contract HubHandler is Test {
    LastcallHub public hub;
    IConditionalTokens public ctf;
    TestUSD public usd;
    address public proxy;
    address public resolver;
    uint256[] public ids;
    address[] public actors;

    uint256 public ghostQueuedBuys; // collateral deposited into queued buy orders
    mapping(uint256 => uint256) public resolutions; // successful status flips per market
    uint256 public resolveCalls;

    constructor(
        LastcallHub hub_,
        IConditionalTokens ctf_,
        TestUSD usd_,
        address proxy_,
        address resolver_,
        uint256[] memory ids_
    ) {
        hub = hub_;
        ctf = ctf_;
        usd = usd_;
        proxy = proxy_;
        resolver = resolver_;
        ids = ids_;
        for (uint256 i = 0; i < 3; i++) {
            address a = makeAddr(string.concat("actor", vm.toString(i)));
            actors.push(a);
            vm.prank(a);
            usd.approve(address(hub), type(uint256).max);
            vm.prank(a);
            ctf.setApprovalForAll(address(hub), true);
        }
    }

    function actorList() external view returns (address[] memory) {
        return actors;
    }

    function _pick(uint256 seed) internal view returns (address actor, uint256 id) {
        actor = actors[seed % actors.length];
        id = ids[(seed / 7) % ids.length];
    }

    function buy(uint256 seed, bool yes, uint256 amount) external {
        (address a, uint256 id) = _pick(seed);
        if (!hub.isTradable(id)) return;
        amount = bound(amount, 1e6, 300e6);
        deal(address(usd), a, usd.balanceOf(a) + amount);
        vm.prank(a);
        (uint256 orderId,) = hub.buy(id, yes ? 0 : 1, amount, 0);
        if (orderId != 0) ghostQueuedBuys += amount;
    }

    function sell(uint256 seed, bool yes, uint256 frac) external {
        (address a, uint256 id) = _pick(seed);
        if (!hub.isTradable(id)) return;
        LastcallHub.Market memory m = hub.getMarket(id);
        uint256 bal = ctf.balanceOf(a, yes ? m.yesId : m.noId);
        uint256 amount = (bal * bound(frac, 1, 100)) / 100;
        if (amount == 0) return;
        vm.prank(a);
        hub.sell(id, yes ? 0 : 1, amount, 0);
    }

    function settle(uint256 orderSeed) external {
        uint256 n = hub.orderCount();
        if (n == 0) return;
        uint256 oid = (orderSeed % n) + 1;
        LastcallHub.Order memory o = hub.getOrder(oid);
        if (o.state != LastcallHub.OrderState.Pending) return;
        LastcallHub.Market memory m = hub.getMarket(o.marketId);
        if (
            m.status == LastcallHub.Status.Open && block.timestamp < m.deadline
                && block.timestamp < o.committedAt + m.orderDelay
        ) {
            return;
        }
        hub.settle(oid);
    }

    function addLiquidity(uint256 seed, uint256 amount) external {
        (address a, uint256 id) = _pick(seed);
        if (!hub.isTradable(id)) return;
        amount = bound(amount, 1e6, 500e6);
        deal(address(usd), a, usd.balanceOf(a) + amount);
        vm.prank(a);
        hub.addLiquidity(id, amount);
    }

    function removeLiquidity(uint256 seed, uint256 frac) external {
        (address a, uint256 id) = _pick(seed);
        uint256 shares = (hub.lpShares(id, a) * bound(frac, 1, 100)) / 100;
        if (shares == 0) return;
        vm.prank(a);
        hub.removeLiquidity(id, shares);
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 1, 90));
    }

    /// Reactive may deliver the same close more than once (retries); the hub must act once.
    function resolve(uint256 seed, bool yes) external {
        uint256 id = ids[seed % ids.length];
        bool wasOpen = hub.getMarket(id).status == LastcallHub.Status.Open;
        resolveCalls++;
        vm.prank(proxy);
        hub.resolve(resolver, id, yes ? 0 : 1, 84532, seed, 0, block.number);
        if (wasOpen && hub.getMarket(id).status == LastcallHub.Status.Resolved) resolutions[id]++;
    }
}

contract HubInvariantTest is Test {
    IConditionalTokens ctf;
    TestUSD usd;
    LastcallHub hub;
    HubHandler handler;
    uint256[] ids;
    address proxy = makeAddr("callbackProxy");
    address resolver = makeAddr("resolver");

    function setUp() public {
        vm.warp(1_800_000_000);
        ctf = IConditionalTokens(deployCode("ConditionalTokens.sol:ConditionalTokens"));
        usd = new TestUSD();
        hub = new LastcallHub(IPayable(payable(proxy)), resolver, ctf, IERC20(address(usd)));
        usd.approve(address(hub), type(uint256).max);
        Predicate.Spec memory s = Predicate.Spec({
            chainId: 84532,
            source: address(0xFEED),
            topic0: uint256(keccak256("AnswerUpdated(int256,uint256,uint256)")),
            topic1: 0,
            field: 1,
            op: Predicate.OP_GTE,
            threshold: 4_000e8
        });
        ids.push(hub.createMarket(s, uint64(block.timestamp + 2 hours), 1_000e6, 5, "delayed"));
        ids.push(hub.createMarket(s, uint64(block.timestamp + 2 hours), 1_000e6, 0, "instant"));
        handler = new HubHandler(hub, ctf, usd, proxy, resolver, ids);
        targetContract(address(handler));
    }

    /// The hub always holds the outcome tokens behind its pools and queued sells, and the
    /// collateral behind its fee pools and queued buys: every refund and fee can be paid.
    function invariant_solvent() public view {
        uint256 owedCollateral;
        uint256[] memory owedYes = new uint256[](ids.length);
        uint256[] memory owedNo = new uint256[](ids.length);
        for (uint256 i = 0; i < ids.length; i++) {
            LastcallHub.Market memory m = hub.getMarket(ids[i]);
            owedCollateral += m.feePool;
            owedYes[i] = m.yesReserve;
            owedNo[i] = m.noReserve;
        }
        for (uint256 oid = 1; oid <= hub.orderCount(); oid++) {
            LastcallHub.Order memory o = hub.getOrder(oid);
            if (o.state != LastcallHub.OrderState.Pending) continue;
            uint256 k = o.marketId == ids[0] ? 0 : 1;
            if (o.isBuy) owedCollateral += o.amount;
            else if (o.outcome == 0) owedYes[k] += o.amount;
            else owedNo[k] += o.amount;
        }
        assertGe(usd.balanceOf(address(hub)), owedCollateral, "collateral");
        for (uint256 i = 0; i < ids.length; i++) {
            LastcallHub.Market memory m = hub.getMarket(ids[i]);
            assertGe(ctf.balanceOf(address(hub), m.yesId), owedYes[i], "yes tokens");
            assertGe(ctf.balanceOf(address(hub), m.noId), owedNo[i], "no tokens");
        }
    }

    /// However many resolve callbacks arrive, each market flips to Resolved at most once.
    function invariant_resolvesOnce() public view {
        for (uint256 i = 0; i < ids.length; i++) {
            assertLe(handler.resolutions(ids[i]), 1);
        }
    }

    /// Refunded buy orders never return more collateral than was put into queued buys.
    function invariant_refundsWithinDeposits() public view {
        uint256 refunded;
        for (uint256 oid = 1; oid <= hub.orderCount(); oid++) {
            LastcallHub.Order memory o = hub.getOrder(oid);
            if (o.isBuy && o.state == LastcallHub.OrderState.Refunded) refunded += o.amount;
        }
        assertLe(refunded, handler.ghostQueuedBuys());
    }

    /// Pool prices stay a probability.
    function invariant_priceInRange() public view {
        for (uint256 i = 0; i < ids.length; i++) {
            uint256 p = hub.yesPrice(ids[i]);
            assertGt(p, 0);
            assertLt(p, 1e6);
        }
    }
}
