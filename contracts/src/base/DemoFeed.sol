// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

/// @title DemoFeed
/// @notice A price feed on Base Sepolia that emits Chainlink's exact aggregator event,
/// `AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt)`.
/// A market written against this feed works unchanged against a real Chainlink aggregator.
/// Anyone can move it (within limits) so judges can fire an answer themselves.
contract DemoFeed {
    event AnswerUpdated(int256 indexed current, uint256 indexed roundId, uint256 updatedAt);

    uint8 public constant decimals = 8;
    string public description;
    uint256 public constant MAX_MOVE_BPS = 3_000; // 30% per update

    int256 public latestAnswer;
    uint256 public latestRound;
    uint256 public latestTimestamp;

    error MoveTooLarge();
    error BadPrice();

    constructor(string memory description_, int256 initial) {
        if (initial <= 0) revert BadPrice();
        description = description_;
        _push(initial);
    }

    /// @notice Set a new answer. At most a 30% move from the current one.
    function push(int256 answer) external {
        if (answer <= 0) revert BadPrice();
        int256 cur = latestAnswer;
        int256 diff = answer > cur ? answer - cur : cur - answer;
        if (diff * 10_000 > cur * int256(MAX_MOVE_BPS)) revert MoveTooLarge();
        _push(answer);
    }

    function latestRoundData() external view returns (uint80, int256, uint256, uint256, uint80) {
        return (uint80(latestRound), latestAnswer, latestTimestamp, latestTimestamp, uint80(latestRound));
    }

    function _push(int256 answer) private {
        latestAnswer = answer;
        latestRound += 1;
        latestTimestamp = block.timestamp;
        emit AnswerUpdated(answer, latestRound, block.timestamp);
    }
}
