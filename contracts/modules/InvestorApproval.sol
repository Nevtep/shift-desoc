// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";

/// @title InvestorApproval
/// @notice Counts investor votes per cohort. Executes nothing.
/// @dev Two uses:
///      - Approval to replace a contract that pays investors (router, cohort manager). Every cohort that is still
///        owed must approve one exact address by a majority of its own weight. Silence does not pass.
///      - Objection to a new Marketplace currency. It is blocked when a majority of any one owed cohort objects
///        within the window. Silence passes.
///      Within a cohort, what each investor is owed is proportional to what they invested, so a majority of the
///      investment is a majority of the weight. Counting per cohort means a cohort the community funds itself can
///      never outvote the others.
contract InvestorApproval is AccessManaged {
    CohortRegistry public immutable cohortRegistry;

    mapping(bytes32 => mapping(uint256 => uint256)) public approvedWeight; // key => cohortId => investment approving
    mapping(bytes32 => mapping(uint256 => mapping(address => uint256))) public approvedBy;
    mapping(bytes32 => mapping(uint256 => uint256)) public objectedWeight; // key => cohortId => investment objecting
    mapping(bytes32 => mapping(uint256 => mapping(address => uint256))) public objectedBy;
    mapping(bytes32 => uint64) public objectionEnd;

    event Approved(uint256 indexed cohortId, uint8 indexed kind, address indexed target, address investor, uint256 weight);
    event ObjectionOpened(bytes32 indexed key, uint64 endsAt);
    event Objected(uint256 indexed cohortId, bytes32 indexed key, address indexed investor, uint256 weight);

    constructor(address manager, address registry) AccessManaged(manager) {
        if (manager == address(0) || registry == address(0)) revert Errors.ZeroAddress();
        cohortRegistry = CohortRegistry(registry);
    }

    /// @notice Key of an approval for replacing the contract of `kind` with `target`
    function approvalKey(uint8 kind, address target) public pure returns (bytes32) {
        return keccak256(abi.encode(kind, target));
    }

    /// @notice Approve one exact address. Calling again after investing more adds the difference.
    function approve(uint256 cohortId, uint8 kind, address target) external {
        if (target == address(0)) revert Errors.ZeroAddress();
        bytes32 key = approvalKey(kind, target);
        uint256 added = _count(approvedBy[key][cohortId], cohortId);
        approvedWeight[key][cohortId] += added;
        emit Approved(cohortId, kind, target, msg.sender, added);
    }

    /// @notice True when every owed cohort approved `target` by a majority of its weight (or nobody is owed)
    function isApproved(uint8 kind, address target) external view returns (bool) {
        bytes32 key = approvalKey(kind, target);
        uint256[] memory active = cohortRegistry.getActiveCohorts();
        for (uint256 i = 0; i < active.length; i++) {
            uint256 id = active[i];
            if (cohortRegistry.owedTotal(id) == 0) continue;
            if (!_majority(approvedWeight[key][id], id)) return false;
        }
        return true;
    }

    /// @notice True while some cohort is still owed money
    function hasOwedCohort() public view returns (bool) {
        uint256[] memory active = cohortRegistry.getActiveCohorts();
        for (uint256 i = 0; i < active.length; i++) {
            if (cohortRegistry.owedTotal(active[i]) != 0) return true;
        }
        return false;
    }

    /// @notice Open an objection window (the Marketplace, for a new currency)
    function openObjection(bytes32 key, uint64 duration) external restricted {
        if (objectionEnd[key] != 0) revert Errors.InvalidInput("Already opened");
        if (duration == 0) revert Errors.InvalidInput("Zero window");
        uint64 end = uint64(block.timestamp) + duration;
        objectionEnd[key] = end;
        emit ObjectionOpened(key, end);
    }

    /// @notice Object within the window. Calling again after investing more adds the difference.
    function object(uint256 cohortId, bytes32 key) external {
        uint64 end = objectionEnd[key];
        if (end == 0 || block.timestamp > end) revert Errors.InvalidInput("No open window");
        if (cohortRegistry.owedTotal(cohortId) == 0) revert Errors.InvalidInput("Cohort not owed");
        uint256 added = _count(objectedBy[key][cohortId], cohortId);
        objectedWeight[key][cohortId] += added;
        emit Objected(cohortId, key, msg.sender, added);
    }

    /// @notice True when a majority of any one owed cohort objected
    function blocked(bytes32 key) external view returns (bool) {
        uint256[] memory active = cohortRegistry.getActiveCohorts();
        for (uint256 i = 0; i < active.length; i++) {
            uint256 id = active[i];
            if (cohortRegistry.owedTotal(id) != 0 && _majority(objectedWeight[key][id], id)) return true;
        }
        return false;
    }

    /// @dev Adds the caller's investment not counted yet; reverts when there is nothing to add
    function _count(mapping(address => uint256) storage counted, uint256 cohortId) internal returns (uint256 added) {
        uint256 invested = cohortRegistry.investedBy(cohortId, msg.sender);
        uint256 already = counted[msg.sender];
        if (invested <= already) revert Errors.NotAuthorized(msg.sender);
        added = invested - already;
        counted[msg.sender] = invested;
    }

    function _majority(uint256 weight, uint256 cohortId) internal view returns (bool) {
        return weight * 2 > cohortRegistry.getCohort(cohortId).raised;
    }
}
