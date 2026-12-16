// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IRationWeights
/// @notice Community total of ration-weight points, fed by the ValuableActionSBT.
interface IRationWeights {
    /// @notice SBT allowed to report position and credential changes
    function sbt() external view returns (address);
    function totalWeight() external view returns (uint256);
    function totalWeightAt(uint48 timestamp) external view returns (uint256);
    function coursePointsAt(bytes32 courseId, uint48 timestamp) external view returns (uint256);

    /// @notice A position token with `points` was issued (`added`) or ended
    function onPositionWeight(uint32 points, bool added) external;
    /// @notice A credential token of `courseId` was issued (`added`) or ended
    function onCredentialWeight(bytes32 courseId, bool added) external;
}
