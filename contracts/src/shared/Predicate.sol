// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @notice How a market reads its answer out of a single event log.
/// A market names one event (chain, contract, topic0, optional topic1 filter),
/// one field of that event, a comparison and a threshold. The first matching
/// log before the deadline resolves the market YES; no match by the deadline is NO.
library Predicate {
    // Field selector. 0 = the event existing is enough. 1..3 = topic1..topic3.
    // 4 + i = the i-th 32-byte word of the log's data.
    uint8 internal constant FIELD_NONE = 0;
    uint8 internal constant FIELD_DATA_BASE = 4;

    // Comparisons. Values are compared as signed integers so Chainlink's
    // int256 answers (and any other signed field) behave as expected.
    uint8 internal constant OP_EXISTS = 0;
    uint8 internal constant OP_GT = 1;
    uint8 internal constant OP_GTE = 2;
    uint8 internal constant OP_LT = 3;
    uint8 internal constant OP_LTE = 4;
    uint8 internal constant OP_EQ = 5;
    uint8 internal constant OP_MAX = 5;

    error BadPredicate();

    struct Spec {
        uint256 chainId; // origin chain of the answering event
        address source; // contract that emits it
        uint256 topic0; // event signature
        uint256 topic1; // optional filter on topic1; 0 = any
        uint8 field;
        uint8 op;
        int256 threshold;
    }

    function validate(Spec memory s) internal pure {
        if (s.chainId == 0 || s.source == address(0) || s.topic0 == 0) revert BadPredicate();
        if (s.op > OP_MAX) revert BadPredicate();
        if (s.op == OP_EXISTS && s.field != FIELD_NONE) revert BadPredicate();
        if (s.op != OP_EXISTS && s.field == FIELD_NONE) revert BadPredicate();
    }

    /// @dev Reads the selected field. Returns ok=false when the log is too short or lacks the topic.
    function read(uint8 field, uint256 opCode, uint256[3] memory topics, bytes memory data)
        internal
        pure
        returns (bool ok, int256 value)
    {
        if (field >= 1 && field <= 3) {
            // opCode is the topic count (LOG1..LOG4 => 1..4); topic i exists when opCode > i.
            if (opCode <= field) return (false, 0);
            return (true, int256(topics[field - 1]));
        }
        if (field >= FIELD_DATA_BASE) {
            uint256 offset = uint256(field - FIELD_DATA_BASE) * 32;
            if (data.length < offset + 32) return (false, 0);
            uint256 word;
            assembly {
                word := mload(add(add(data, 32), offset))
            }
            return (true, int256(word));
        }
        return (false, 0);
    }

    function holds(uint8 op, int256 value, int256 threshold) internal pure returns (bool) {
        if (op == OP_GT) return value > threshold;
        if (op == OP_GTE) return value >= threshold;
        if (op == OP_LT) return value < threshold;
        if (op == OP_LTE) return value <= threshold;
        if (op == OP_EQ) return value == threshold;
        return false;
    }

    /// @notice Full check of one log against one spec. Assumes chain/contract/topic0 already matched.
    function matches(Spec memory s, uint256 opCode, uint256[3] memory topics, bytes memory data)
        internal
        pure
        returns (bool)
    {
        if (s.topic1 != 0 && (opCode < 2 || topics[0] != s.topic1)) return false;
        if (s.op == OP_EXISTS) return true;
        (bool ok, int256 v) = read(s.field, opCode, topics, data);
        return ok && holds(s.op, v, s.threshold);
    }
}
