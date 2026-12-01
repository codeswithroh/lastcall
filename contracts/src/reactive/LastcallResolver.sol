// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { AbstractReactive } from "reactive-lib/base/AbstractReactive.sol";
import { ISystemContract } from "reactive-lib/interfaces/ISystemContract.sol";
import { Predicate } from "../shared/Predicate.sol";

/// @title LastcallResolver
/// @notice The oracle for every Lastcall market, running on Reactive Network.
///
/// 1. It watches the hub for `MarketCreated` and subscribes, at runtime, to whatever event
///    that market names as its answer (any contract, any supported chain).
/// 2. When a matching log arrives and the predicate holds, it sends one callback that stops
///    trading and reports YES on the CTF. Nothing off-chain is involved.
/// 3. On Cron ticks it resolves markets whose deadline passed with no answer as NO, and
///    re-sends any resolve callback that the hub has not acknowledged (Reactive callbacks have
///    no delivery receipt, so the hub's `MarketResolved` event is the receipt).
contract LastcallResolver is AbstractReactive {
    // Hub events (Unichain)
    uint256 internal constant MARKET_CREATED_TOPIC = uint256(
        keccak256("MarketCreated(uint256,address,uint256,address,uint256,uint256,uint8,uint8,int256,uint64,bytes32,string)")
    );
    uint256 internal constant MARKET_RESOLVED_TOPIC =
        uint256(keccak256("MarketResolved(uint256,uint8,uint256,uint256,uint256,uint256)"));

    // Legacy system contract that emits Cron events (protocol constant).
    address internal constant CRON_SOURCE = 0x0000000000000000000000000000000000fffFfF;
    uint256 internal constant CRON10_TOPIC = 0x04463f7c1651e6b9774d7f85c85bb94654e3c46ca79b0c16fb16d4183307b687;
    uint256 internal constant CRON1000_TOPIC = 0xe20b31294d84c3661ddc8f423abb9c70310d0cf172aa2714ead78029b325e3f4;

    uint64 internal constant CALLBACK_GAS = 600_000;
    uint8 internal constant YES = 0;
    uint8 internal constant NO = 1;

    /// @notice An answering event that lands this long after the deadline can still resolve YES
    /// if it gets to Reactive before the NO decision. Trading already stopped at the deadline.
    uint256 public constant DEADLINE_GRACE = 20 seconds;
    /// @notice A resolve callback with no acknowledgement after this long is sent again.
    uint256 public constant RETRY_AFTER = 45 seconds;
    uint8 public constant MAX_ATTEMPTS = 4;
    uint256 public constant MAX_SWEEP = 25; // markets checked per Cron tick
    /// @notice Cron ticks are billed even when idle. The ~10 s tick is only subscribed while a
    /// deadline is this close or a resolve is waiting for its receipt; a ~17 min tick wakes it.
    uint256 public constant FINE_HORIZON = 20 minutes;
    uint256 internal constant MAX_SCAN = 200;

    enum State {
        None,
        Open,
        Requested,
        Done
    }

    struct Tracked {
        State state;
        uint8 outcome;
        uint8 attempts;
        uint64 deadline;
        uint64 requestedAt;
        uint256 originChainId;
        uint256 originTxHash;
        uint256 originLogIndex;
        uint256 originBlock;
    }

    address public immutable owner;
    uint256 public hubChainId;
    address public hub;

    mapping(uint256 => Tracked) public tracked;
    mapping(uint256 => Predicate.Spec) public specs;

    /// @dev source key => market ids listening to it
    mapping(bytes32 => uint256[]) internal _listeners;
    mapping(bytes32 => bool) internal _subscribed;

    /// @dev markets that still need deadline / retry attention
    uint256[] internal _active;
    mapping(uint256 => uint256) internal _activeIndex; // 1-based
    uint256 internal _sweepCursor;
    bool public fineCron;

    event HubSet(uint256 chainId, address hub);
    event MarketTracked(uint256 indexed marketId, bytes32 indexed sourceKey, uint64 deadline);
    event SourceSubscribed(bytes32 indexed sourceKey, uint256 chainId, address source, uint256 topic0, uint256 topic1);
    event ResolveRequested(
        uint256 indexed marketId, uint8 outcome, uint8 attempt, uint256 originChainId, uint256 originTxHash
    );
    event ResolveAcknowledged(uint256 indexed marketId, uint8 outcome);
    event GaveUp(uint256 indexed marketId);
    event FineCron(bool on);

    error NotOwner();
    error HubAlreadySet();

    constructor() payable {
        owner = msg.sender;
    }

    /// @notice One-time wiring after the hub is deployed with this contract as its callback sender.
    function setHub(uint256 chainId_, address hub_) external {
        if (msg.sender != owner) revert NotOwner();
        if (hub != address(0)) revert HubAlreadySet();
        hubChainId = chainId_;
        hub = hub_;
        SYSTEM.subscribe(chainId_, hub_, MARKET_CREATED_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(chainId_, hub_, MARKET_RESOLVED_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        SYSTEM.subscribe(block.chainid, CRON_SOURCE, CRON1000_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        emit HubSet(chainId_, hub_);
    }

    /// @notice Recover unused REACT.
    function withdraw(uint256 amount) external {
        if (msg.sender != owner) revert NotOwner();
        (bool ok,) = payable(owner).call{ value: amount }("");
        require(ok);
    }

    /// @notice Anyone may settle this contract's debt from its balance and restart it.
    function coverDebt() external {
        _coverDebt();
    }

    // ---------------------------------------------------------------------
    // react()
    // ---------------------------------------------------------------------

    function react(LogRecord calldata log_) external onlySystem {
        if (log_.chainId == hubChainId && log_.contractAddress == hub) {
            if (log_.topic0 == MARKET_CREATED_TOPIC) return _onMarketCreated(log_);
            if (log_.topic0 == MARKET_RESOLVED_TOPIC) return _onResolved(log_);
        }
        if (log_.contractAddress == CRON_SOURCE) {
            if (log_.topic0 == CRON10_TOPIC) _onCron();
            if (log_.topic0 == CRON10_TOPIC || log_.topic0 == CRON1000_TOPIC) _updateFine();
            return;
        }
        _onSourceLog(log_);
    }

    function _onMarketCreated(LogRecord calldata log_) internal {
        uint256 id = log_.topic1;
        if (tracked[id].state != State.None) return;
        (
            uint256 chainId,
            address source,
            uint256 topic0,
            uint256 topic1,
            uint8 field,
            uint8 op,
            int256 threshold,
            uint64 deadline,,
        ) = abi.decode(log_.data, (uint256, address, uint256, uint256, uint8, uint8, int256, uint64, bytes32, string));

        Predicate.Spec memory s = Predicate.Spec(chainId, source, topic0, topic1, field, op, threshold);
        specs[id] = s;
        tracked[id].state = State.Open;
        tracked[id].deadline = deadline;

        bytes32 key = sourceKey(chainId, source, topic0, topic1);
        _listeners[key].push(id);
        _activate(id);
        if (!_subscribed[key]) {
            _subscribed[key] = true;
            SYSTEM.subscribe(chainId, source, topic0, topic1 == 0 ? REACTIVE_IGNORE : topic1, REACTIVE_IGNORE, REACTIVE_IGNORE);
            emit SourceSubscribed(key, chainId, source, topic0, topic1);
        }
        emit MarketTracked(id, key, deadline);
        if (uint256(deadline) <= block.timestamp + FINE_HORIZON) _setFine(true);
    }

    function _onResolved(LogRecord calldata log_) internal {
        uint256 id = log_.topic1;
        Tracked storage t = tracked[id];
        if (t.state == State.Done) return;
        (uint8 outcome,,,,) = abi.decode(log_.data, (uint8, uint256, uint256, uint256, uint256));
        t.state = State.Done;
        t.outcome = outcome;
        _deactivate(id);
        emit ResolveAcknowledged(id, outcome);
    }

    function _onSourceLog(LogRecord calldata log_) internal {
        uint256[3] memory topics = [log_.topic1, log_.topic2, log_.topic3];
        // A market either filters on topic1 or takes any topic1; check both listener lists.
        _scan(sourceKey(log_.chainId, log_.contractAddress, log_.topic0, 0), log_, topics);
        if (log_.topic1 != 0) {
            _scan(sourceKey(log_.chainId, log_.contractAddress, log_.topic0, log_.topic1), log_, topics);
        }
    }

    function _scan(bytes32 key, LogRecord calldata log_, uint256[3] memory topics) internal {
        uint256[] storage ids = _listeners[key];
        uint256 i = 0;
        while (i < ids.length) {
            uint256 id = ids[i];
            Tracked storage t = tracked[id];
            if (t.state != State.Open) {
                // Prune settled markets from the listener list.
                ids[i] = ids[ids.length - 1];
                ids.pop();
                continue;
            }
            if (block.timestamp <= uint256(t.deadline) + DEADLINE_GRACE
                && Predicate.matches(specs[id], log_.opCode, topics, log_.data))
            {
                t.originChainId = log_.chainId;
                t.originTxHash = log_.txHash;
                t.originLogIndex = log_.logIndex;
                t.originBlock = log_.blockNumber;
                _request(id, t, YES);
                ids[i] = ids[ids.length - 1];
                ids.pop();
                continue;
            }
            i++;
        }
    }

    function _onCron() internal {
        uint256 n = _active.length;
        if (n == 0) return;
        uint256 steps = n < MAX_SWEEP ? n : MAX_SWEEP;
        uint256 cursor = _sweepCursor % n;
        for (uint256 k = 0; k < steps && _active.length > 0; k++) {
            if (cursor >= _active.length) cursor = 0;
            uint256 id = _active[cursor];
            Tracked storage t = tracked[id];
            if (t.state == State.Open && block.timestamp > uint256(t.deadline) + DEADLINE_GRACE) {
                _request(id, t, NO);
            } else if (t.state == State.Requested && block.timestamp >= uint256(t.requestedAt) + RETRY_AFTER) {
                if (t.attempts >= MAX_ATTEMPTS) {
                    t.state = State.Done;
                    _deactivate(id);
                    emit GaveUp(id);
                    continue; // swap-remove moved another id into `cursor`
                }
                _request(id, t, t.outcome);
            }
            cursor++;
        }
        _sweepCursor = cursor;
    }

    function _request(uint256 id, Tracked storage t, uint8 outcome) internal {
        t.state = State.Requested;
        t.outcome = outcome;
        t.attempts += 1;
        t.requestedAt = uint64(block.timestamp);
        bytes memory payload = abi.encodeWithSignature(
            "resolve(address,uint256,uint8,uint256,uint256,uint256,uint256)",
            address(0), // replaced by the network with this contract's address
            id,
            outcome,
            t.originChainId,
            t.originTxHash,
            t.originLogIndex,
            t.originBlock
        );
        SYSTEM.requestCallbackV_1_0(
            ISystemContract.CallbackConfiguration_V_1_0({
                chainId: hubChainId,
                recipient: hub,
                gasLimit: CALLBACK_GAS,
                payload: payload
            })
        );
        emit ResolveRequested(id, outcome, t.attempts, t.originChainId, t.originTxHash);
        _setFine(true);
    }

    /// @dev Fine ticks are needed while any market waits for a receipt or nears its deadline.
    function _updateFine() internal {
        uint256 n = _active.length;
        bool need = n > MAX_SCAN;
        for (uint256 i = 0; i < n && !need; i++) {
            Tracked storage t = tracked[_active[i]];
            if (t.state == State.Requested) need = true;
            else if (t.state == State.Open && uint256(t.deadline) <= block.timestamp + FINE_HORIZON) need = true;
        }
        _setFine(need);
    }

    function _setFine(bool on) internal {
        if (on == fineCron) return;
        fineCron = on;
        if (on) {
            SYSTEM.subscribe(block.chainid, CRON_SOURCE, CRON10_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        } else {
            SYSTEM.unsubscribe(block.chainid, CRON_SOURCE, CRON10_TOPIC, REACTIVE_IGNORE, REACTIVE_IGNORE, REACTIVE_IGNORE);
        }
        emit FineCron(on);
    }

    function _activate(uint256 id) internal {
        if (_activeIndex[id] != 0) return;
        _active.push(id);
        _activeIndex[id] = _active.length;
    }

    function _deactivate(uint256 id) internal {
        uint256 idx = _activeIndex[id];
        if (idx == 0) return;
        uint256 last = _active[_active.length - 1];
        _active[idx - 1] = last;
        _activeIndex[last] = idx;
        _active.pop();
        delete _activeIndex[id];
    }

    // ---------------------------------------------------------------------
    // Views
    // ---------------------------------------------------------------------

    function sourceKey(uint256 chainId, address source, uint256 topic0, uint256 topic1) public pure returns (bytes32) {
        return keccak256(abi.encode(chainId, source, topic0, topic1));
    }

    function activeCount() external view returns (uint256) {
        return _active.length;
    }

    function listeners(bytes32 key) external view returns (uint256[] memory) {
        return _listeners[key];
    }
}
