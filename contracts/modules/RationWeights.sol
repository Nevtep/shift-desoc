// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Checkpoints} from "@openzeppelin/contracts/utils/structs/Checkpoints.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {Errors} from "contracts/libs/Errors.sol";
import {IRationWeights} from "contracts/modules/interfaces/IRationWeights.sol";

/// @title RationWeights
/// @notice One checkpointed number per community: the total ration-weight points of all active
///         position tokens and weighted credential tokens. No per-member state, no enumeration.
/// @dev Deployed and hooked into the SBT from day one (before the first mint), so ration can be
///      activated at any time. Credential counts are kept for every course, so weighting a course
///      later includes the credentials already issued.
contract RationWeights is IRationWeights, AccessManaged {
    using Checkpoints for Checkpoints.Trace208;

    event CoursePointsSet(bytes32 indexed courseId, uint32 points);
    event TotalWeightUpdated(uint256 total);

    address public immutable sbt;

    /// @notice Active (not ended) credential tokens per course
    mapping(bytes32 => uint256) public activeCount;

    Checkpoints.Trace208 private _total;
    mapping(bytes32 => Checkpoints.Trace208) private _coursePoints;

    constructor(address manager, address sbt_) AccessManaged(manager) {
        if (manager == address(0) || sbt_ == address(0)) revert Errors.ZeroAddress();
        sbt = sbt_;
    }

    modifier onlySbt() {
        if (msg.sender != sbt) revert Errors.NotAuthorized(msg.sender);
        _;
    }

    /// @notice Set the fixed points a credential of `courseId` adds to its holder's weight (0 removes it)
    function setCoursePoints(bytes32 courseId, uint32 points) external restricted {
        uint256 old = _coursePoints[courseId].latest();
        _coursePoints[courseId].push(uint48(block.timestamp), points);
        uint256 count = activeCount[courseId];
        _setTotal(_total.latest() + count * points - count * old);
        emit CoursePointsSet(courseId, points);
    }

    function onPositionWeight(uint32 points, bool added) external onlySbt {
        uint256 total = _total.latest();
        _setTotal(added ? total + points : total - points);
    }

    function onCredentialWeight(bytes32 courseId, bool added) external onlySbt {
        if (added) activeCount[courseId]++;
        else activeCount[courseId]--;

        uint256 points = _coursePoints[courseId].latest();
        if (points == 0) return;
        uint256 total = _total.latest();
        _setTotal(added ? total + points : total - points);
    }

    function totalWeight() external view returns (uint256) {
        return _total.latest();
    }

    function totalWeightAt(uint48 timestamp) external view returns (uint256) {
        return _total.upperLookupRecent(timestamp);
    }

    function coursePointsAt(bytes32 courseId, uint48 timestamp) external view returns (uint256) {
        return _coursePoints[courseId].upperLookupRecent(timestamp);
    }

    function _setTotal(uint256 total) private {
        _total.push(uint48(block.timestamp), SafeCast.toUint208(total));
        emit TotalWeightUpdated(total);
    }
}
