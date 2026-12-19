// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IParamController
/// @notice ParamController interface for revenue policy and verifier parameters.
interface IParamController {
    function getRevenuePolicy(uint256 communityId) external view returns (uint16 investorShareCapBps, uint16 workShareBps);

    function getCohortParams(uint256 communityId) external view returns (uint256 maxActiveCohorts);

    function getBool(uint256 communityId, bytes32 key) external view returns (bool);

    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256);
}
