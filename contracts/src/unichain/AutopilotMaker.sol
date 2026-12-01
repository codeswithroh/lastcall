// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {AbstractCallback} from "reactive-lib/base/AbstractCallback.sol";
import {IPayable} from "reactive-lib/interfaces/IPayable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Strings} from "@openzeppelin/contracts/utils/Strings.sol";
import {IConditionalTokens} from "../interfaces/IConditionalTokens.sol";
import {Predicate} from "../shared/Predicate.sol";
import {LastcallHub} from "./LastcallHub.sol";

/// @title AutopilotMaker
/// @notice Opens rolling ETH/USD rounds on the Lastcall hub when the Lasna Autopilot asks it to.
/// It holds the tUSD that seeds each round and, when a round is over, pulls its liquidity back
/// out and redeems it so the next round is funded from the last one.
///
/// Only the Reactive callback proxy, carrying the Autopilot's address, can open a round.
contract AutopilotMaker is AbstractCallback {
    using SafeERC20 for IERC20;
    using Strings for uint256;

    uint256 internal constant ANSWER_UPDATED = uint256(keccak256("AnswerUpdated(int256,uint256,uint256)"));
    uint256 internal constant BPS = 10_000;
    int256 internal constant DOLLAR = 1e8; // Chainlink USD feeds use 8 decimals

    // Caps on everything the owner can tune.
    uint16 public constant MIN_BAND_BPS = 10; // 0.1%
    uint16 public constant MAX_BAND_BPS = 200; // 2%
    uint32 public constant MIN_DURATION = 15 minutes;
    uint32 public constant MAX_DURATION = 24 hours;
    uint256 public constant MAX_LIQUIDITY = 1_000e6; // 1,000 tUSD
    uint32 public constant MAX_ORDER_DELAY = 30;
    uint256 internal constant RECYCLE_SCAN = 6;

    struct Round {
        bool up;
        int256 price; // the Chainlink print the round was based on
        int256 threshold;
        uint64 openedAt;
        uint64 deadline;
        bool recycled;
    }

    LastcallHub public immutable hub;
    IConditionalTokens public immutable ctf;
    IERC20 public immutable collateral;
    uint256 public immutable sourceChainId;
    address public immutable feed;
    address public immutable owner;

    bool public paused;
    uint16 public bandBps = 50; // 0.5%
    uint32 public duration = 2 hours;
    uint32 public orderDelay = 5;
    uint256 public liquidity = 200e6;

    uint256 public roundCount;
    uint256[] public roundIds;
    mapping(uint256 => Round) public rounds; // by hub market id

    event RoundOpened(
        uint256 indexed marketId, bool up, int256 price, int256 threshold, uint64 deadline, uint256 priceUpdatedAt
    );
    event RoundSkipped(uint8 reason); // 1 paused, 2 bad price, 3 low balance, 4 hub rejected
    event Recycled(uint256 indexed marketId, uint256 returned);
    event Paused(bool paused);
    event ParamsSet(uint16 bandBps, uint32 duration, uint32 orderDelay, uint256 liquidity);

    error NotOwner();
    error BadParams();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor(IPayable callbackProxy_, address autopilot_, LastcallHub hub_, uint256 sourceChainId_, address feed_)
        payable
        AbstractCallback(callbackProxy_, autopilot_)
    {
        owner = msg.sender;
        hub = hub_;
        ctf = hub_.ctf();
        collateral = hub_.collateral();
        sourceChainId = sourceChainId_;
        feed = feed_;
        collateral.forceApprove(address(hub_), type(uint256).max);
    }

    // ---------------------------------------------------------------------
    // Callback from Lasna
    // ---------------------------------------------------------------------

    /// @notice Opens one round around `price`. `up` picks the side of the threshold.
    /// Finished rounds among the last few are recycled first, so their tUSD funds this one.
    function openRound(address rvm, int256 price, uint256 priceUpdatedAt, bool up)
        external
        onlyServiceProvider
        onlyCallbackSender(rvm)
    {
        _recycleRecent();
        if (paused) {
            emit RoundSkipped(1);
            return;
        }
        if (price <= 0 || price > 1e15 * DOLLAR) {
            emit RoundSkipped(2);
            return;
        }
        if (collateral.balanceOf(address(this)) < liquidity) {
            emit RoundSkipped(3);
            return;
        }

        int256 threshold = thresholdFor(price, up);
        uint64 deadline = uint64(block.timestamp) + duration;
        Predicate.Spec memory spec = Predicate.Spec({
            chainId: sourceChainId,
            source: feed,
            topic0: ANSWER_UPDATED,
            topic1: 0,
            field: 1, // topic1 = int256 current
            op: up ? Predicate.OP_GTE : Predicate.OP_LTE,
            threshold: threshold
        });

        try hub.createMarket(spec, deadline, liquidity, orderDelay, questionFor(threshold, up)) returns (uint256 id) {
            rounds[id] = Round(up, price, threshold, uint64(block.timestamp), deadline, false);
            roundIds.push(id);
            roundCount++;
            emit RoundOpened(id, up, price, threshold, deadline, priceUpdatedAt);
        } catch {
            emit RoundSkipped(4);
        }
    }

    // ---------------------------------------------------------------------
    // Recycling: anyone can return a finished round's liquidity to the maker
    // ---------------------------------------------------------------------

    /// @notice Pulls the maker's liquidity out of a resolved round and redeems it to tUSD.
    function recycle(uint256 marketId) public returns (uint256 returned) {
        Round storage r = rounds[marketId];
        require(r.openedAt != 0 && !r.recycled, "not recyclable");
        LastcallHub.Market memory m = hub.getMarket(marketId);
        require(m.status == LastcallHub.Status.Resolved, "not resolved");
        r.recycled = true;

        uint256 before = collateral.balanceOf(address(this));
        uint256 shares = hub.lpShares(marketId, address(this));
        if (shares > 0) hub.removeLiquidity(marketId, shares);
        uint256[] memory partition = new uint256[](2);
        partition[0] = 1;
        partition[1] = 2;
        ctf.redeemPositions(address(collateral), bytes32(0), m.conditionId, partition);
        returned = collateral.balanceOf(address(this)) - before;
        emit Recycled(marketId, returned);
    }

    /// @dev Tries the last RECYCLE_SCAN rounds; ones still open just fail and are skipped.
    function _recycleRecent() internal {
        uint256 n = roundIds.length;
        uint256 stop = n > RECYCLE_SCAN ? n - RECYCLE_SCAN : 0;
        for (uint256 i = n; i > stop; i--) {
            uint256 id = roundIds[i - 1];
            if (rounds[id].recycled) continue;
            try this.recycle(id) {} catch {}
        }
    }

    // ---------------------------------------------------------------------
    // Round text and numbers
    // ---------------------------------------------------------------------

    /// @notice Threshold `bandBps` above or below `price`, rounded to a whole dollar away from it.
    function thresholdFor(int256 price, bool up) public view returns (int256) {
        int256 band = (price * int256(uint256(bandBps))) / int256(BPS);
        if (up) {
            int256 t = price + band;
            return ((t + DOLLAR - 1) / DOLLAR) * DOLLAR;
        }
        int256 d = price - band;
        return (d / DOLLAR) * DOLLAR;
    }

    /// @notice e.g. "Will Chainlink ETH/USD on Base Sepolia print $3,512 or higher in the next 2h?"
    function questionFor(int256 threshold, bool up) public view returns (string memory) {
        return string.concat(
            "Will Chainlink ETH/USD on Base Sepolia print $",
            _commas(uint256(threshold / DOLLAR)),
            up ? " or higher" : " or lower",
            " in the next ",
            _span(duration),
            "?"
        );
    }

    function _span(uint32 s) internal pure returns (string memory) {
        if (s % 1 hours == 0) return string.concat(uint256(s / 1 hours).toString(), "h");
        return string.concat(uint256(s / 1 minutes).toString(), " min");
    }

    function _commas(uint256 v) internal pure returns (string memory out) {
        if (v < 1000) return v.toString();
        uint256 rest = v % 1000;
        string memory tail = rest.toString();
        if (rest < 10) tail = string.concat("00", tail);
        else if (rest < 100) tail = string.concat("0", tail);
        return string.concat(_commas(v / 1000), ",", tail);
    }

    // ---------------------------------------------------------------------
    // Owner
    // ---------------------------------------------------------------------

    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit Paused(p);
    }

    function setParams(uint16 bandBps_, uint32 duration_, uint32 orderDelay_, uint256 liquidity_) external onlyOwner {
        if (bandBps_ < MIN_BAND_BPS || bandBps_ > MAX_BAND_BPS) revert BadParams();
        if (duration_ < MIN_DURATION || duration_ > MAX_DURATION) revert BadParams();
        if (orderDelay_ > MAX_ORDER_DELAY) revert BadParams();
        if (liquidity_ < hub.MIN_LIQUIDITY() || liquidity_ > MAX_LIQUIDITY) revert BadParams();
        bandBps = bandBps_;
        duration = duration_;
        orderDelay = orderDelay_;
        liquidity = liquidity_;
        emit ParamsSet(bandBps_, duration_, orderDelay_, liquidity_);
    }

    function withdrawCollateral(uint256 amount) external onlyOwner {
        collateral.safeTransfer(owner, amount);
    }

    function withdrawEth(uint256 amount) external onlyOwner {
        (bool ok,) = payable(owner).call{value: amount}("");
        require(ok);
    }

    /// @notice Anyone may settle this contract's callback debt from its balance.
    function coverDebt() external {
        _coverDebt();
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function allRounds() external view returns (uint256[] memory) {
        return roundIds;
    }

    // ERC-1155 receiver hooks (CTF positions come back on removeLiquidity)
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
