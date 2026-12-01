// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { AbstractCallback } from "reactive-lib/base/AbstractCallback.sol";
import { IPayable } from "reactive-lib/interfaces/IPayable.sol";
import { IERC20 } from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import { SafeERC20 } from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import { Math } from "@openzeppelin/contracts/utils/math/Math.sol";
import { ReentrancyGuard } from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import { IConditionalTokens } from "../interfaces/IConditionalTokens.sol";
import { Predicate } from "../shared/Predicate.sol";

/// @title LastcallHub
/// @notice Binary prediction markets on Gnosis Conditional Tokens whose answer is an on-chain
/// event on another chain. The Lastcall reactive contract on Reactive Network watches that event
/// and, in one callback, stops trading and reports payouts to the CTF. This contract is the CTF
/// oracle for every market it creates, and only the Reactive callback can make it report.
///
/// Each market is a constant-product pool over its YES and NO position tokens (the FPMM design
/// used by Gnosis/Omen), so prices are always available and the pool is the counterparty that a
/// late trader would take money from.
contract LastcallHub is AbstractCallback, ReentrancyGuard {
    using SafeERC20 for IERC20;

    uint8 public constant YES = 0;
    uint8 public constant NO = 1;
    uint256 public constant FEE_BPS = 200; // 2% to liquidity providers
    uint256 private constant BPS = 10_000;
    uint256 public constant MIN_LIQUIDITY = 1e6; // 1 tUSD (6 decimals)
    uint32 public constant MAX_ORDER_DELAY = 120;
    uint256 public constant AUTO_SETTLE = 4; // matured orders settled for free by each new trade

    uint8 internal constant REFUND_RESOLVED = 1;
    uint8 internal constant REFUND_DEADLINE = 2;
    uint8 internal constant REFUND_SLIPPAGE = 3;

    enum Status {
        None,
        Open,
        Resolved
    }

    struct Market {
        Status status;
        uint8 outcome; // valid once Resolved
        uint64 deadline; // trading stops at this timestamp; no answer by then resolves NO
        uint64 createdAt;
        uint64 resolvedAt;
        bytes32 questionId;
        bytes32 conditionId;
        uint256 yesId; // CTF position ids
        uint256 noId;
        uint256 yesReserve;
        uint256 noReserve;
        uint256 lpSupply;
        uint256 feePool; // collateral fees owed to LPs
        uint32 orderDelay; // seconds every order waits before it can fill (0 = instant)
    }

    enum OrderState {
        None,
        Pending,
        Filled,
        Refunded
    }

    /// @notice A trade waiting out its market's order delay. If the answer reaches the hub
    /// before the order fills, the order is refunded instead.
    struct Order {
        address trader;
        uint64 marketId;
        uint64 committedAt;
        uint8 outcome;
        bool isBuy;
        OrderState state;
        uint256 amount; // collateral for a buy, outcome tokens for a sell
        uint256 minOut;
    }

    struct Resolution {
        uint256 originChainId;
        uint256 originTxHash;
        uint256 originLogIndex;
        uint256 originBlock;
    }

    IConditionalTokens public immutable ctf;
    IERC20 public immutable collateral;

    uint256 public marketCount;
    mapping(uint256 => Market) internal markets;
    mapping(uint256 => Predicate.Spec) public specs;
    mapping(uint256 => Resolution) public resolutions;
    mapping(uint256 => mapping(address => uint256)) public lpShares;

    uint256 public orderCount;
    mapping(uint256 => Order) internal orders;
    uint256 public settleCursor; // FIFO pointer for opportunistic settlement

    event MarketCreated(
        uint256 indexed marketId,
        address indexed creator,
        uint256 sourceChainId,
        address source,
        uint256 topic0,
        uint256 topic1,
        uint8 field,
        uint8 op,
        int256 threshold,
        uint64 deadline,
        bytes32 conditionId,
        string question
    );
    event Trade(
        uint256 indexed marketId,
        address indexed trader,
        uint8 outcome,
        bool isBuy,
        uint256 collateralAmount,
        uint256 tokenAmount,
        uint256 yesPriceE6
    );
    event LiquidityAdded(uint256 indexed marketId, address indexed provider, uint256 amount, uint256 shares);
    event LiquidityRemoved(
        uint256 indexed marketId, address indexed provider, uint256 shares, uint256 yesOut, uint256 noOut, uint256 fees
    );
    /// @notice Lasna subscribes to this as the delivery acknowledgement for a resolve callback.
    event MarketResolved(
        uint256 indexed marketId,
        uint8 outcome,
        uint256 originChainId,
        uint256 originTxHash,
        uint256 originLogIndex,
        uint256 originBlock
    );
    event ResolveIgnored(uint256 indexed marketId, uint8 outcome);
    event OrderQueued(
        uint256 indexed orderId,
        uint256 indexed marketId,
        address indexed trader,
        uint8 outcome,
        bool isBuy,
        uint256 amount,
        uint64 executableAt
    );
    event OrderFilled(uint256 indexed orderId, uint256 indexed marketId, uint256 amountOut);
    event OrderRefunded(uint256 indexed orderId, uint256 indexed marketId, uint8 reason);

    error MarketNotOpen(uint256 marketId);
    error TradingClosed(uint256 marketId);
    error BadDeadline();
    error BadOutcome();
    error Slippage(uint256 got, uint256 limit);
    error ZeroAmount();
    error NotEnoughShares();
    error BadOrderDelay();
    error OrderNotPending(uint256 orderId);
    error OrderNotMatured(uint256 orderId, uint64 executableAt);

    constructor(IPayable callbackProxy_, address resolver_, IConditionalTokens ctf_, IERC20 collateral_)
        payable
        AbstractCallback(callbackProxy_, resolver_)
    {
        ctf = ctf_;
        collateral = collateral_;
        collateral_.forceApprove(address(ctf_), type(uint256).max);
    }

    // ---------------------------------------------------------------------
    // Market creation
    // ---------------------------------------------------------------------

    /// @notice Opens a market and seeds it with `liquidity` collateral at 50/50.
    /// @param orderDelay Seconds each trade waits before filling. Set it above the measured
    /// Reactive loop latency and no trade placed after the answer can ever fill.
    function createMarket(
        Predicate.Spec calldata spec,
        uint64 deadline,
        uint256 liquidity,
        uint32 orderDelay,
        string calldata question
    )
        external
        nonReentrant
        returns (uint256 id)
    {
        Predicate.validate(spec);
        if (deadline <= block.timestamp + 60 || deadline > block.timestamp + 365 days) revert BadDeadline();
        if (liquidity < MIN_LIQUIDITY) revert ZeroAmount();
        if (orderDelay > MAX_ORDER_DELAY) revert BadOrderDelay();

        id = ++marketCount;
        bytes32 questionId = keccak256(abi.encode(block.chainid, address(this), id));
        ctf.prepareCondition(address(this), questionId, 2);
        bytes32 conditionId = ctf.getConditionId(address(this), questionId, 2);

        Market storage m = markets[id];
        m.status = Status.Open;
        m.deadline = deadline;
        m.createdAt = uint64(block.timestamp);
        m.orderDelay = orderDelay;
        m.questionId = questionId;
        m.conditionId = conditionId;
        m.yesId = ctf.getPositionId(address(collateral), ctf.getCollectionId(bytes32(0), conditionId, 1));
        m.noId = ctf.getPositionId(address(collateral), ctf.getCollectionId(bytes32(0), conditionId, 2));
        specs[id] = spec;

        collateral.safeTransferFrom(msg.sender, address(this), liquidity);
        _split(m.conditionId, liquidity);
        m.yesReserve = liquidity;
        m.noReserve = liquidity;
        m.lpSupply = liquidity;
        lpShares[id][msg.sender] = liquidity;

        _emitCreated(id, deadline, conditionId, question);
        emit LiquidityAdded(id, msg.sender, liquidity, liquidity);
    }

    function _emitCreated(uint256 id, uint64 deadline, bytes32 conditionId, string calldata question) private {
        Predicate.Spec storage s = specs[id];
        emit MarketCreated(
            id, msg.sender, s.chainId, s.source, s.topic0, s.topic1, s.field, s.op, s.threshold, deadline, conditionId, question
        );
    }

    // ---------------------------------------------------------------------
    // Trading: every order waits `orderDelay`, then fills unless the answer arrived first
    // ---------------------------------------------------------------------

    /// @notice Buy `outcome` tokens with `amountIn` collateral.
    /// @return orderId 0 when the market has no delay and the trade filled immediately.
    /// @return tokensOut tokens received now (0 when queued).
    function buy(uint256 id, uint8 outcome, uint256 amountIn, uint256 minTokensOut)
        external
        nonReentrant
        returns (uint256 orderId, uint256 tokensOut)
    {
        Market storage m = _tradable(id);
        if (outcome > NO) revert BadOutcome();
        if (amountIn == 0) revert ZeroAmount();
        collateral.safeTransferFrom(msg.sender, address(this), amountIn);

        if (m.orderDelay == 0) {
            tokensOut = quoteBuy(id, outcome, amountIn);
            if (tokensOut < minTokensOut) revert Slippage(tokensOut, minTokensOut);
            _fillBuy(m, id, msg.sender, outcome, amountIn, tokensOut);
        } else {
            orderId = _queue(m, id, outcome, true, amountIn, minTokensOut);
        }
        _autoSettle();
    }

    /// @notice Sell `tokensIn` of `outcome` back to the pool for collateral.
    function sell(uint256 id, uint8 outcome, uint256 tokensIn, uint256 minCollateralOut)
        external
        nonReentrant
        returns (uint256 orderId, uint256 collateralOut)
    {
        Market storage m = _tradable(id);
        if (outcome > NO) revert BadOutcome();
        if (tokensIn == 0) revert ZeroAmount();
        ctf.safeTransferFrom(msg.sender, address(this), outcome == YES ? m.yesId : m.noId, tokensIn, "");

        if (m.orderDelay == 0) {
            collateralOut = _quoteSellNet(m, outcome, tokensIn);
            if (collateralOut < minCollateralOut) revert Slippage(collateralOut, minCollateralOut);
            _fillSell(m, id, msg.sender, outcome, tokensIn);
        } else {
            orderId = _queue(m, id, outcome, false, tokensIn, minCollateralOut);
        }
        _autoSettle();
    }

    /// @notice Fill or refund a queued order. Anyone may call it once the order has matured.
    /// An order whose market resolved or expired is refunded at any time.
    function settle(uint256 orderId) external nonReentrant returns (bool filled) {
        Order storage o = orders[orderId];
        if (o.state != OrderState.Pending) revert OrderNotPending(orderId);
        Market storage m = markets[o.marketId];
        uint64 executableAt = o.committedAt + m.orderDelay;
        if (m.status == Status.Open && block.timestamp < m.deadline && block.timestamp < executableAt) {
            revert OrderNotMatured(orderId, executableAt);
        }
        filled = _settle(orderId, o, m);
    }

    function _queue(Market storage m, uint256 id, uint8 outcome, bool isBuy, uint256 amount, uint256 minOut)
        private
        returns (uint256 orderId)
    {
        orderId = ++orderCount;
        orders[orderId] = Order({
            trader: msg.sender,
            marketId: uint64(id),
            committedAt: uint64(block.timestamp),
            outcome: outcome,
            isBuy: isBuy,
            state: OrderState.Pending,
            amount: amount,
            minOut: minOut
        });
        emit OrderQueued(orderId, id, msg.sender, outcome, isBuy, amount, uint64(block.timestamp) + m.orderDelay);
    }

    /// @dev Settles up to AUTO_SETTLE matured orders, oldest first. Orders from contracts are
    /// skipped (their ERC-1155 hook could revert) and must be settled by their owner.
    function _autoSettle() private {
        uint256 cursor = settleCursor;
        uint256 done = 0;
        while (done < AUTO_SETTLE && cursor < orderCount) {
            uint256 oid = cursor + 1;
            Order storage o = orders[oid];
            if (o.state == OrderState.Pending) {
                Market storage m = markets[o.marketId];
                bool closed = m.status != Status.Open || block.timestamp >= m.deadline;
                if (!closed && block.timestamp < o.committedAt + m.orderDelay) break;
                if (o.trader.code.length != 0) break;
                _settle(oid, o, m);
                done++;
            }
            cursor = oid;
        }
        settleCursor = cursor;
    }

    function _settle(uint256 oid, Order storage o, Market storage m) private returns (bool filled) {
        uint256 id = o.marketId;
        if (m.status != Status.Open) return _refund(oid, o, REFUND_RESOLVED);
        if (block.timestamp >= m.deadline) return _refund(oid, o, REFUND_DEADLINE);
        if (o.isBuy) {
            uint256 out = quoteBuy(id, o.outcome, o.amount);
            if (out < o.minOut) return _refund(oid, o, REFUND_SLIPPAGE);
            o.state = OrderState.Filled;
            _fillBuy(m, id, o.trader, o.outcome, o.amount, out);
            emit OrderFilled(oid, id, out);
        } else {
            uint256 out = _quoteSellNet(m, o.outcome, o.amount);
            if (out < o.minOut) return _refund(oid, o, REFUND_SLIPPAGE);
            o.state = OrderState.Filled;
            _fillSell(m, id, o.trader, o.outcome, o.amount);
            emit OrderFilled(oid, id, out);
        }
        return true;
    }

    function _refund(uint256 oid, Order storage o, uint8 reason) private returns (bool) {
        o.state = OrderState.Refunded;
        Market storage m = markets[o.marketId];
        if (o.isBuy) {
            collateral.safeTransfer(o.trader, o.amount);
        } else {
            ctf.safeTransferFrom(address(this), o.trader, o.outcome == YES ? m.yesId : m.noId, o.amount, "");
        }
        emit OrderRefunded(oid, o.marketId, reason);
        return false;
    }

    /// @dev Collateral `amountIn` is already held by the hub.
    function _fillBuy(Market storage m, uint256 id, address trader, uint8 outcome, uint256 amountIn, uint256 tokensOut)
        private
    {
        uint256 fee = (amountIn * FEE_BPS) / BPS;
        uint256 net = amountIn - fee;
        _split(m.conditionId, net);
        m.feePool += fee;
        if (outcome == YES) {
            m.yesReserve = m.yesReserve + net - tokensOut;
            m.noReserve += net;
            ctf.safeTransferFrom(address(this), trader, m.yesId, tokensOut, "");
        } else {
            m.noReserve = m.noReserve + net - tokensOut;
            m.yesReserve += net;
            ctf.safeTransferFrom(address(this), trader, m.noId, tokensOut, "");
        }
        emit Trade(id, trader, outcome, true, amountIn, tokensOut, yesPrice(id));
    }

    /// @dev Outcome tokens `tokensIn` are already held by the hub.
    function _fillSell(Market storage m, uint256 id, address trader, uint8 outcome, uint256 tokensIn) private {
        uint256 gross = _sellGross(m, outcome, tokensIn);
        uint256 fee = (gross * FEE_BPS) / BPS;
        if (outcome == YES) {
            m.yesReserve = m.yesReserve + tokensIn - gross;
            m.noReserve -= gross;
        } else {
            m.noReserve = m.noReserve + tokensIn - gross;
            m.yesReserve -= gross;
        }
        _merge(m.conditionId, gross);
        m.feePool += fee;
        collateral.safeTransfer(trader, gross - fee);
        emit Trade(id, trader, outcome, false, gross - fee, tokensIn, yesPrice(id));
    }

    function _quoteSellNet(Market storage m, uint8 outcome, uint256 tokensIn) private view returns (uint256) {
        uint256 gross = _sellGross(m, outcome, tokensIn);
        return gross - (gross * FEE_BPS) / BPS;
    }

    // ---------------------------------------------------------------------
    // Liquidity
    // ---------------------------------------------------------------------

    /// @notice Add liquidity while the market is open. Excess of the cheaper side is returned as tokens.
    function addLiquidity(uint256 id, uint256 amount) external nonReentrant returns (uint256 shares) {
        Market storage m = _tradable(id);
        if (amount == 0) revert ZeroAmount();
        collateral.safeTransferFrom(msg.sender, address(this), amount);
        _split(m.conditionId, amount);

        uint256 maxR = Math.max(m.yesReserve, m.noReserve);
        shares = (amount * m.lpSupply) / maxR;
        uint256 yesKeep = (amount * m.yesReserve) / maxR;
        uint256 noKeep = (amount * m.noReserve) / maxR;
        m.yesReserve += yesKeep;
        m.noReserve += noKeep;
        m.lpSupply += shares;
        lpShares[id][msg.sender] += shares;

        if (amount > yesKeep) ctf.safeTransferFrom(address(this), msg.sender, m.yesId, amount - yesKeep, "");
        if (amount > noKeep) ctf.safeTransferFrom(address(this), msg.sender, m.noId, amount - noKeep, "");
        emit LiquidityAdded(id, msg.sender, amount, shares);
    }

    /// @notice Withdraw a share of both reserves plus accrued fees, at any time.
    /// After resolution, redeem the returned tokens on the CTF as usual.
    function removeLiquidity(uint256 id, uint256 shares) external nonReentrant {
        Market storage m = markets[id];
        if (m.status == Status.None) revert MarketNotOpen(id);
        if (shares == 0) revert ZeroAmount();
        if (lpShares[id][msg.sender] < shares) revert NotEnoughShares();

        uint256 yesOut = (m.yesReserve * shares) / m.lpSupply;
        uint256 noOut = (m.noReserve * shares) / m.lpSupply;
        uint256 fees = (m.feePool * shares) / m.lpSupply;
        m.yesReserve -= yesOut;
        m.noReserve -= noOut;
        m.feePool -= fees;
        m.lpSupply -= shares;
        lpShares[id][msg.sender] -= shares;

        if (yesOut > 0) ctf.safeTransferFrom(address(this), msg.sender, m.yesId, yesOut, "");
        if (noOut > 0) ctf.safeTransferFrom(address(this), msg.sender, m.noId, noOut, "");
        if (fees > 0) collateral.safeTransfer(msg.sender, fees);
        emit LiquidityRemoved(id, msg.sender, shares, yesOut, noOut, fees);
    }

    // ---------------------------------------------------------------------
    // Resolution: only Reactive can call this
    // ---------------------------------------------------------------------

    /// @notice Callback from the Lastcall reactive contract. Stops trading and reports payouts.
    /// Idempotent: a retried or duplicate callback for a settled market is recorded and ignored.
    function resolve(
        address rvm,
        uint256 id,
        uint8 outcome,
        uint256 originChainId,
        uint256 originTxHash,
        uint256 originLogIndex,
        uint256 originBlock
    ) external onlyServiceProvider onlyCallbackSender(rvm) {
        Market storage m = markets[id];
        if (m.status != Status.Open || outcome > NO) {
            emit ResolveIgnored(id, outcome);
            return;
        }
        m.status = Status.Resolved;
        m.outcome = outcome;
        m.resolvedAt = uint64(block.timestamp);
        resolutions[id] = Resolution(originChainId, originTxHash, originLogIndex, originBlock);

        uint256[] memory payouts = new uint256[](2);
        payouts[outcome] = 1;
        ctf.reportPayouts(m.questionId, payouts);

        emit MarketResolved(id, outcome, originChainId, originTxHash, originLogIndex, originBlock);
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function quoteBuy(uint256 id, uint8 outcome, uint256 amountIn) public view returns (uint256) {
        Market storage m = markets[id];
        uint256 net = amountIn - (amountIn * FEE_BPS) / BPS;
        (uint256 rOut, uint256 rOther) = outcome == YES ? (m.yesReserve, m.noReserve) : (m.noReserve, m.yesReserve);
        // k = rOut * rOther is kept: (rOut + net - out) * (rOther + net) >= k
        uint256 newOther = rOther + net;
        uint256 keepOut = Math.mulDiv(rOut, rOther, newOther, Math.Rounding.Ceil);
        return rOut + net - keepOut;
    }

    function quoteSell(uint256 id, uint8 outcome, uint256 tokensIn) external view returns (uint256) {
        return _quoteSellNet(markets[id], outcome, tokensIn);
    }

    function getOrder(uint256 orderId) external view returns (Order memory) {
        return orders[orderId];
    }

    /// @notice Price of YES in collateral, scaled by 1e6. 500000 = 50%.
    function yesPrice(uint256 id) public view returns (uint256) {
        Market storage m = markets[id];
        uint256 sum = m.yesReserve + m.noReserve;
        if (sum == 0) return 0;
        return (m.noReserve * 1e6) / sum;
    }

    function isTradable(uint256 id) external view returns (bool) {
        Market storage m = markets[id];
        return m.status == Status.Open && block.timestamp < m.deadline;
    }

    function getMarket(uint256 id) external view returns (Market memory) {
        return markets[id];
    }

    function getSpec(uint256 id) external view returns (Predicate.Spec memory) {
        return specs[id];
    }

    // ---------------------------------------------------------------------
    // Internals
    // ---------------------------------------------------------------------

    function _tradable(uint256 id) private view returns (Market storage m) {
        m = markets[id];
        if (m.status != Status.Open) revert MarketNotOpen(id);
        if (block.timestamp >= m.deadline) revert TradingClosed(id);
    }

    /// @dev Collateral released by merging after selling `t` tokens of one side.
    /// Solves (rIn + t - c)(rOther - c) = rIn * rOther for the smaller root c.
    function _sellGross(Market storage m, uint8 outcome, uint256 t) private view returns (uint256) {
        (uint256 rIn, uint256 rOther) = outcome == YES ? (m.yesReserve, m.noReserve) : (m.noReserve, m.yesReserve);
        uint256 s = rIn + t + rOther;
        uint256 disc = s * s - 4 * t * rOther;
        uint256 root = Math.sqrt(disc, Math.Rounding.Ceil);
        return (s - root) / 2;
    }

    function _partition() private pure returns (uint256[] memory p) {
        p = new uint256[](2);
        p[0] = 1;
        p[1] = 2;
    }

    function _split(bytes32 conditionId, uint256 amount) private {
        ctf.splitPosition(address(collateral), bytes32(0), conditionId, _partition(), amount);
    }

    function _merge(bytes32 conditionId, uint256 amount) private {
        ctf.mergePositions(address(collateral), bytes32(0), conditionId, _partition(), amount);
    }

    // ERC-1155 receiver hooks (CTF positions)
    function onERC1155Received(address, address, uint256, uint256, bytes calldata) external pure returns (bytes4) {
        return 0xf23a6e61;
    }

    function onERC1155BatchReceived(address, address, uint256[] calldata, uint256[] calldata, bytes calldata)
        external
        pure
        returns (bytes4)
    {
        return 0xbc197c81;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == 0x4e2312e0 || interfaceId == 0x01ffc9a7;
    }
}
