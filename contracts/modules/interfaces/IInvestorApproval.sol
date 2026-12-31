// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What the Marketplace and the cohort registry ask the investor approval contract
interface IInvestorApproval {
    function isApproved(uint8 kind, address target) external view returns (bool);

    function hasOwedCohort() external view returns (bool);

    function openObjection(bytes32 key, uint64 duration) external;

    function objectionEnd(bytes32 key) external view returns (uint64);

    function blocked(bytes32 key) external view returns (bool);
}
