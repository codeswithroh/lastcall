// SPDX-License-Identifier: MIT
pragma solidity 0.8.29;

import { ISystemContract } from "reactive-lib/interfaces/ISystemContract.sol";

/// @notice Stand-in for Reactive's system contract at 0x8888...8888. Records subscriptions
/// and callback requests so tests can replay the network's behaviour deterministically.
contract MockSystem {
    struct Sub {
        uint256 chainId;
        address source;
        uint256 topic0;
        uint256 topic1;
    }

    Sub[] public subs;
    ISystemContract.CallbackConfiguration_V_1_0[] internal _callbacks;
    mapping(address => uint256) public debt;

    function subscribe(uint256 chainId, address source, uint256 topic0, uint256 topic1, uint256, uint256) external {
        subs.push(Sub(chainId, source, topic0, topic1));
    }

    uint256 public unsubCount;
    uint256 public lastUnsubTopic;

    function unsubscribe(uint256, address, uint256 topic0, uint256, uint256, uint256) external {
        unsubCount++;
        lastUnsubTopic = topic0;
    }

    function requestCallbackV_1_0(ISystemContract.CallbackConfiguration_V_1_0 memory c) external {
        _callbacks.push(c);
    }

    function subCount() external view returns (uint256) {
        return subs.length;
    }

    function callbackCount() external view returns (uint256) {
        return _callbacks.length;
    }

    function callback(uint256 i) external view returns (ISystemContract.CallbackConfiguration_V_1_0 memory) {
        return _callbacks[i];
    }

    receive() external payable { }
}
