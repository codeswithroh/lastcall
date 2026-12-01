// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import {AbstractReactive} from "reactive-lib/base/AbstractReactive.sol";
import {ISystemContract} from "reactive-lib/interfaces/ISystemContract.sol";

/// @title LastcallAutopilot
/// @notice Runs rolling ETH/USD rounds on Lastcall with no server.
///
/// 1. When there is room for a round (a round just closed, or a Cron tick finds fewer than
///    `maxOpen` open), it subscribes to Chainlink ETH/USD `AnswerUpdated` on Base Sepolia.
/// 2. The next print sets the round's line: it asks the AutopilotMaker on Unichain to open a
///    round around that price, then unsubscribes. Chainlink prints every few minutes on Base
///    Sepolia and every delivery is billed, so the feed is only followed while a price is needed.
/// 3. It follows the hub's `MarketCreated` (filtered to the maker as creator) to learn which
///    markets are its rounds, and `MarketResolved` to see them close and replace them.
///
/// The LastcallResolver closes the rounds like any other market. This contract only opens them.
contract LastcallAutopilot is AbstractReactive {
    uint256 internal constant ANSWER_UPDATED = uint256(keccak256("AnswerUpdated(int256,uint256,uint256)"));
    uint256 internal constant MARKET_CREATED_TOPIC = uint256(
        keccak256(
            "MarketCreated(uint256,address,uint256,address,uint256,uint256,uint8,uint8,int256,uint64,bytes32,string)"
        )
    );
    uint256 internal constant MARKET_RESOLVED_TOPIC =
        uint256(keccak256("MarketResolved(uint256,uint8,uint256,uint256,uint256,uint256)"));
    // Legacy system contract that emits Cron events (protocol constant).
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 internal constant CRON1000_TOPIC = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;

    uint64 internal constant CALLBACK_GAS = 1_500_000;
    /// @notice A requested round that never shows up as `MarketCreated` stops blocking after this.
    uint256 public constant PENDING_TTL = 20 minutes;

    uint8 public constant MAX_OPEN_CAP = 3;
    uint8 public constant MAX_EVERY_TICKS = 12;

    address public immutable owner;

    uint256 public originChainId;
    address public feed;
    uint256 public hubChainId;
    address public hub;
    address public maker;

    bool public paused;
    uint8 public maxOpen = 2;
    uint8 public everyTicks = 2; // Cron1000 ticks (~17 min each) between top-up checks

    bool public listening; // subscribed to the feed, waiting for a print
    int256 public lastPrice;
    uint256 public lastPriceAt; // Chainlink updatedAt of the last print used
    uint256 public prints; // prints received
    bool public nextUp = true;

    uint8 public openRounds;
    uint8 public pending;
    uint64 public pendingSince;
    uint256 public ticks;
    uint256 public requested; // callbacks sent, all time
    uint256 public closed; // rounds seen resolved, all time

    mapping(uint256 => bool) public isRound;

    event Configured(uint256 originChainId, address feed, uint256 hubChainId, address hub, address maker);
    event Listening(bool on);
    event Price(int256 price, uint256 updatedAt);
    event RoundRequested(int256 price, bool up, uint8 openRounds, uint8 pending);
    event RoundTracked(uint256 indexed marketId);
    event RoundClosed(uint256 indexed marketId, uint8 outcome);
    event PendingExpired(uint8 dropped);
    event Paused(bool paused);
    event ParamsSet(uint8 maxOpen, uint8 everyTicks);

    error NotOwner();
    error AlreadyConfigured();
    error BadParams();

    modifier onlyOwner() {
        if (msg.sender != owner) revert NotOwner();
        _;
    }

    constructor() payable {
        owner = msg.sender;
    }

    /// @notice One-time wiring once the maker is deployed on Unichain with this contract as its
    /// sender. Starts listening for a price right away so the first round opens on the next print.
    function configure(uint256 originChainId_, address feed_, uint256 hubChainId_, address hub_, address maker_)
        external
        onlyOwner
    {
        if (maker != address(0)) revert AlreadyConfigured();
        if (feed_ == address(0) || hub_ == address(0) || maker_ == address(0)) revert BadParams();
        originChainId = originChainId_;
        feed = feed_;
        hubChainId = hubChainId_;
        hub = hub_;
        maker = maker_;
        // creator is topic2 of MarketCreated: only the maker's markets wake this contract.
        SYSTEM.subscribe(
            hubChainId_, hub_, MARKET_CREATED_TOPIC, REACTIVE_IGNORE, uint256(uint160(maker_)), REACTIVE_IGNORE
        );
        SYSTEM.subscribe(hubChainId_, hub_, MARKET_RESOLVED_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(block.chainid, CRON_SOURCE, CRON1000_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit Configured(originChainId_, feed_, hubChainId_, hub_, maker_);
        _wantPrice();
    }

    // ---------------------------------------------------------------------
    // react()
    // ---------------------------------------------------------------------

    function react(LogRecord calldata log_) external onlySystem {
        _expirePending();
        if (log_.chainId == originChainId && log_.contractAddress == feed && log_.topic0 == ANSWER_UPDATED) {
            return _onPrice(log_);
        }
        if (log_.contractAddress == CRON_SOURCE) {
            if (log_.topic0 == CRON1000_TOPIC && ++ticks % everyTicks == 0) _wantPrice();
            return;
        }
        if (log_.chainId == hubChainId && log_.contractAddress == hub) {
            if (log_.topic0 == MARKET_CREATED_TOPIC && log_.topic2 == uint256(uint160(maker))) {
                return _onCreated(log_.topic1);
            }
            if (log_.topic0 == MARKET_RESOLVED_TOPIC && isRound[log_.topic1]) {
                (uint8 outcome,,,,) = abi.decode(log_.data, (uint8, uint256, uint256, uint256, uint256));
                return _onClosed(log_.topic1, outcome);
            }
        }
    }

    function _onPrice(LogRecord calldata log_) internal {
        if (!listening) return; // a print already in flight when we unsubscribed
        int256 price = int256(log_.topic1);
        if (price <= 0) return;
        lastPrice = price;
        lastPriceAt = log_.data.length >= 32 ? abi.decode(log_.data, (uint256)) : block.timestamp;
        prints++;
        emit Price(price, lastPriceAt);
        if (_room()) _request();
        _stopPrice();
    }

    function _onCreated(uint256 id) internal {
        if (isRound[id]) return;
        isRound[id] = true;
        openRounds++;
        if (pending > 0) pending--;
        emit RoundTracked(id);
    }

    function _onClosed(uint256 id, uint8 outcome) internal {
        isRound[id] = false;
        if (openRounds > 0) openRounds--;
        closed++;
        emit RoundClosed(id, outcome);
        _wantPrice();
    }

    function _room() internal view returns (bool) {
        return !paused && uint256(openRounds) + pending < maxOpen;
    }

    function _wantPrice() internal {
        if (listening || !_room()) return;
        listening = true;
        SYSTEM.subscribe(originChainId, feed, ANSWER_UPDATED, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit Listening(true);
    }

    function _stopPrice() internal {
        if (!listening) return;
        listening = false;
        SYSTEM.unsubscribe(originChainId, feed, ANSWER_UPDATED, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit Listening(false);
    }

    function _request() internal {
        bool up = nextUp;
        nextUp = !up;
        pending++;
        pendingSince = uint64(block.timestamp);
        requested++;
        bytes memory payload = abi.encodeWithSignature(
            "openRound(address,int256,uint256,bool)",
            address(0), // replaced by the network with this contract's address
            lastPrice,
            lastPriceAt,
            up
        );
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: hubChainId,
                recipient: maker,
                gasLimit: CALLBACK_GAS,
                payload: payload
            })
        );
        emit RoundRequested(lastPrice, up, openRounds, pending);
    }

    /// @dev A skipped or failed callback never produces MarketCreated; stop waiting for it.
    function _expirePending() internal {
        if (pending > 0 && block.timestamp > uint256(pendingSince) + PENDING_TTL) {
            emit PendingExpired(pending);
            pending = 0;
        }
    }

    // ---------------------------------------------------------------------
    // Owner
    // ---------------------------------------------------------------------

    /// @notice Pausing stops new rounds and stops following the feed. Open rounds still close.
    function setPaused(bool p) external onlyOwner {
        paused = p;
        emit Paused(p);
        if (p) _stopPrice();
        else _wantPrice();
    }

    function setParams(uint8 maxOpen_, uint8 everyTicks_) external onlyOwner {
        if (maxOpen_ == 0 || maxOpen_ > MAX_OPEN_CAP) revert BadParams();
        if (everyTicks_ == 0 || everyTicks_ > MAX_EVERY_TICKS) revert BadParams();
        maxOpen = maxOpen_;
        everyTicks = everyTicks_;
        emit ParamsSet(maxOpen_, everyTicks_);
    }

    /// @notice Start listening for a price now instead of waiting for the next tick.
    function kick() external onlyOwner {
        _expirePending();
        _wantPrice();
    }

    /// @notice Recover unused REACT.
    function withdraw(uint256 amount) external onlyOwner {
        (bool ok,) = payable(owner).call{value: amount}("");
        require(ok);
    }

    /// @notice Anyone may settle this contract's debt from its balance and restart it.
    function coverDebt() external {
        _coverDebt();
    }
}
