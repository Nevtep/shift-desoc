// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal ParamController stand-in exposing `getUint256` (holdings cap policy reads).
contract MockCapParams {
    mapping(uint256 => mapping(bytes32 => uint256)) public vals;

    function setUint(uint256 communityId, bytes32 key, uint256 value) external {
        vals[communityId][key] = value;
    }

    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256) {
        return vals[communityId][key];
    }
}
