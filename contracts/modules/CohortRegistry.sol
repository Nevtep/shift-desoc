// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {IParamController} from "contracts/modules/interfaces/IParamController.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title CohortRegistry
/// @notice Manages investment cohorts with immutable terms and recovery-target tracking
/// @dev A recovery target, NOT a guarantee: investors recover a share of future sales until the target
///      (`targetRoiBps`) is reached; the whole amount can be lost and cannot be withdrawn.
contract CohortRegistry is AccessManaged, Pausable {
    /// @notice Immutable community scope for this registry instance
    uint256 public immutable communityId;

    /// @notice Cohort data structure with immutable terms
    struct Cohort {
        uint256 id;                 // Unique cohort identifier
        uint256 communityId;        // Associated community
        uint16 targetRoiBps;        // Recovery target in basis points of invested capital (e.g., 15000 = 150%); not a guarantee
        uint64 createdAt;           // Creation timestamp
        uint64 startAt;             // Optional start time (0 = immediate)
        uint64 endAt;               // Optional end/expiry time (0 = none)
        uint32 priorityWeight;      // Priority weight for distribution (default: 1)
        uint256 investedTotal;      // Total amount invested in this cohort
        uint256 recoveredTotal;     // Total revenue paid to this cohort
        bool active;                // Active until Target ROI reached or deactivated
        bytes32 termsHash;          // Immutable hash of cohort terms
    }
    

    /// @notice Cohort storage
    mapping(uint256 => Cohort) public cohorts;
    mapping(uint256 => mapping(address => uint256)) public investedBy; // [cohortId][investor] = amount
    mapping(uint256 => uint256) public investmentByToken; // tokenId => amount
    mapping(uint256 => uint256) public tokenCohort;       // tokenId => cohortId
    uint256[] internal localActiveCohorts;
    mapping(uint256 => address[]) public cohortInvestors; // [cohortId] = investor addresses
    
    /// @notice Global state
    uint256 public nextCohortId = 1;

    /// @notice Optional policy source for MAX_INVESTOR_COHORTS_ACTIVE (zero = no limit)
    IParamController public paramController;
    event ParamControllerUpdated(address oldController, address newController);
    
    /// @notice Events
    event CohortCreated(
        uint256 indexed communityId,
        uint256 indexed cohortId,
        uint16 targetRoiBps,
        uint32 priorityWeight,
        bytes32 termsHash
    );
    event InvestmentAdded(
        uint256 indexed cohortId,
        address indexed investor,
        uint256 amount
    );
    event CohortPaid(
        uint256 indexed cohortId,
        uint256 amount,
        uint256 newRecoveredTotal
    );
    event CohortCompleted(
        uint256 indexed cohortId,
        uint256 finalRecoveredTotal
    );
    event RevenueRouterUpdated(address oldRouter, address newRouter);
    event ValuableActionSBTUpdated(address oldSBT, address newSBT);

    /// @notice Constructor
    /// @param manager AccessManager address for governance-controlled operations
    constructor(address manager, uint256 _communityId) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        communityId = _communityId;
    }
    
    /// @notice Create a new investment cohort with immutable terms
    /// @param targetRoiBps Target ROI in basis points (e.g., 15000 = 150%)
    /// @param priorityWeight Priority weight for distribution (higher = faster recovery)
    /// @param termsHash Immutable hash of cohort terms
    /// @return cohortId Unique cohort identifier
    function createCohort(
        uint16 targetRoiBps,
        uint32 priorityWeight,
        bytes32 termsHash,
        uint64 startAt,
        uint64 endAt,
        bool active
    ) external restricted whenNotPaused returns (uint256 cohortId) {
        if (targetRoiBps < 10000) revert Errors.InvalidInput("Target ROI must be >= 100%");
        if (priorityWeight == 0) revert Errors.InvalidInput("Priority weight must be > 0");
        if (termsHash == bytes32(0)) revert Errors.InvalidInput("Terms hash cannot be empty");
        if (endAt != 0 && endAt <= startAt) revert Errors.InvalidInput("Invalid schedule");
        if (active) _requireActiveSlot();
        
        cohortId = nextCohortId++;
        
        cohorts[cohortId] = Cohort({
            id: cohortId,
            communityId: communityId,
            targetRoiBps: targetRoiBps,
            createdAt: uint64(block.timestamp),
            startAt: startAt,
            endAt: endAt,
            priorityWeight: priorityWeight,
            investedTotal: 0,
            recoveredTotal: 0,
            active: active,
            termsHash: termsHash
        });
        if (active) {
            localActiveCohorts.push(cohortId);
        }
        
        emit CohortCreated(communityId, cohortId, targetRoiBps, priorityWeight, termsHash);
    }
    
    /// @notice Add investment to a cohort (called by ValuableActionSBT)
    /// @param cohortId Cohort identifier
    /// @param investor Investor address
    /// @param amount Investment amount
    /// @param tokenId Investment SBT identifier
    function addInvestment(
        uint256 cohortId,
        address investor,
        uint256 amount,
        uint256 tokenId
    ) external restricted whenNotPaused {
        if (cohortId == 0 || cohortId >= nextCohortId) revert Errors.InvalidInput("Invalid cohort ID");
        if (investor == address(0)) revert Errors.ZeroAddress();
        if (amount == 0) revert Errors.InvalidInput("Investment amount must be > 0");
        if (!cohorts[cohortId].active) revert Errors.InvalidInput("Cohort is not active");
        // Index math cannot treat late money fairly once payments started.
        if (cohorts[cohortId].recoveredTotal != 0) revert Errors.InvalidInput("Cohort closed to new investment");
        if (tokenId == 0) revert Errors.InvalidInput("Invalid tokenId");
        
        // Add to investor's total in this cohort
        if (investedBy[cohortId][investor] == 0) {
            // First investment by this investor in this cohort
            cohortInvestors[cohortId].push(investor);
        }
        investedBy[cohortId][investor] += amount;
        cohorts[cohortId].investedTotal += amount;

        investmentByToken[tokenId] = amount;
        tokenCohort[tokenId] = cohortId;
        
        emit InvestmentAdded(cohortId, investor, amount);
    }
    
    /// @notice Mark revenue as recovered by a cohort (called by RevenueRouter)
    /// @param cohortId Cohort identifier
    /// @param amount Amount recovered
    function markRecovered(uint256 cohortId, uint256 amount) external restricted whenNotPaused {
        if (cohortId == 0 || cohortId >= nextCohortId) revert Errors.InvalidInput("Invalid cohort ID");
        if (amount == 0) return; // No-op if no amount
        
        Cohort storage cohort = cohorts[cohortId];
        if (!cohort.active) revert Errors.InvalidInput("Cohort is not active");
        
        cohort.recoveredTotal += amount;
        
        // Check if Target ROI reached
        uint256 targetTotal = cohort.investedTotal * cohort.targetRoiBps / 10000;
        if (cohort.recoveredTotal >= targetTotal) {
            cohort.active = false;
            _removeFromActiveCohorts(cohortId);
            emit CohortCompleted(cohortId, cohort.recoveredTotal);
        }
        
        emit CohortPaid(cohortId, amount, cohort.recoveredTotal);
    }

    /// @notice Manually toggle cohort active status
    /// @param cohortId Cohort identifier
    /// @param active New active status
    function setCohortActive(uint256 cohortId, bool active) external restricted {
        if (cohortId == 0 || cohortId >= nextCohortId) revert Errors.InvalidInput("Invalid cohort ID");
        Cohort storage cohort = cohorts[cohortId];
        if (cohort.active == active) return;
        if (active) _requireActiveSlot();

        cohort.active = active;
        if (active) {
            localActiveCohorts.push(cohortId);
        } else {
            _removeFromActiveCohorts(cohortId);
        }
    }
    
    /// @notice Activate a staged-release tranche cohort without the active-cohort cap
    /// @dev Used by the cohort manager at tranche release so a release is never blocked by
    ///      MAX_INVESTOR_COHORTS_ACTIVE (the capital was already committed by investors).
    function activatePlanCohort(uint256 cohortId) external restricted {
        if (cohortId == 0 || cohortId >= nextCohortId) revert Errors.InvalidInput("Invalid cohort ID");
        Cohort storage cohort = cohorts[cohortId];
        if (cohort.active) return;
        cohort.active = true;
        localActiveCohorts.push(cohortId);
    }

    /// @notice Set the optional ParamController used for the active-cohort limit
    function setParamController(address newController) external restricted {
        address old = address(paramController);
        paramController = IParamController(newController);
        emit ParamControllerUpdated(old, newController);
    }

    /// @notice Get cohort information
    /// @param cohortId Cohort identifier
    /// @return Cohort struct
    function getCohort(uint256 cohortId) external view returns (Cohort memory) {
        if (cohortId == 0 || cohortId >= nextCohortId) revert Errors.InvalidInput("Invalid cohort ID");
        return cohorts[cohortId];
    }

    /// @notice Check if cohort is active
    function isCohortActive(uint256 cohortId) external view returns (bool) {
        if (cohortId == 0 || cohortId >= nextCohortId) revert Errors.InvalidInput("Invalid cohort ID");
        return cohorts[cohortId].active;
    }

    /// @notice Get community for cohort
    function getCohortCommunity(uint256 cohortId) external view returns (uint256) {
        if (cohortId == 0 || cohortId >= nextCohortId) revert Errors.InvalidInput("Invalid cohort ID");
        return cohorts[cohortId].communityId;
    }
    
    /// @notice Get active cohorts for this contract's bound community
    /// @return Array of active cohort IDs
    function getActiveCohorts() external view returns (uint256[] memory) {
        return localActiveCohorts;
    }


    /// @notice Get investors in a cohort
    /// @param cohortId Cohort identifier
    /// @return Array of investor addresses
    function getCohortInvestors(uint256 cohortId) external view returns (address[] memory) {
        return cohortInvestors[cohortId];
    }
    
    /// @notice Get investment amount by investor in cohort
    /// @param cohortId Cohort identifier
    /// @param investor Investor address
    /// @return Investment amount
    function getInvestmentAmount(uint256 cohortId, address investor) external view returns (uint256) {
        return investedBy[cohortId][investor];
    }

    /// @notice Get investment amount by tokenId
    function getInvestmentAmountByToken(uint256 tokenId) external view returns (uint256) {
        return investmentByToken[tokenId];
    }
    
    /// @notice Calculate unrecovered amount for a cohort
    /// @param cohortId Cohort identifier
    /// @return Unrecovered amount needed to reach Target ROI
    function getUnrecoveredAmount(uint256 cohortId) external view returns (uint256) {
        Cohort memory cohort = cohorts[cohortId];
        if (!cohort.active) return 0;
        
        uint256 targetTotal = cohort.investedTotal * cohort.targetRoiBps / 10000;
        return targetTotal > cohort.recoveredTotal ? targetTotal - cohort.recoveredTotal : 0;
    }
    
    /// @notice Calculate cohort weight for distribution
    /// @param cohortId Cohort identifier
    /// @return Distribution weight using priority weighting (default behavior)
    function getCohortWeight(uint256 cohortId) external view returns (uint256) {
        return this.getCohortWeight(cohortId, true);
    }

    /// @notice Calculate cohort weight for distribution
    /// @param cohortId Cohort identifier
    /// @param useWeights Whether to apply priority weights
    /// @return Distribution weight
    function getCohortWeight(uint256 cohortId, bool useWeights) external view returns (uint256) {
        uint256 unrecovered = this.getUnrecoveredAmount(cohortId);
        if (unrecovered == 0) return 0;
        
        if (useWeights) {
            return unrecovered * cohorts[cohortId].priorityWeight;
        } else {
            return unrecovered;
        }
    }
    
    /// @notice Check if cohort has reached Target ROI
    /// @param cohortId Cohort identifier
    /// @return Whether Target ROI is reached
    function hasReachedTargetROI(uint256 cohortId) external view returns (bool) {
        Cohort memory cohort = cohorts[cohortId];
        uint256 targetTotal = cohort.investedTotal * cohort.targetRoiBps / 10000;
        return cohort.recoveredTotal >= targetTotal;
    }
    
    /// @notice Get cohort ROI progress as percentage (basis points)
    /// @param cohortId Cohort identifier
    /// @return ROI progress in basis points (10000 = 100% of target)
    function getCohortROIProgress(uint256 cohortId) external view returns (uint256) {
        Cohort memory cohort = cohorts[cohortId];
        if (cohort.investedTotal == 0) return 0;
        
        uint256 targetTotal = cohort.investedTotal * cohort.targetRoiBps / 10000;
        if (targetTotal == 0) return 0;
        
        return (cohort.recoveredTotal * 10000) / targetTotal;
    }
    
    /// @dev Reverts when the community's MAX_INVESTOR_COHORTS_ACTIVE (> 0) is already reached.
    function _requireActiveSlot() internal view {
        if (address(paramController) == address(0)) return;
        (uint256 maxActive,) = paramController.getCohortParams(communityId);
        if (maxActive != 0 && localActiveCohorts.length >= maxActive) {
            revert Errors.InvalidInput("Too many active cohorts");
        }
    }

    /// @notice Remove cohort from active list (internal helper)
    /// @param cohortId Cohort identifier to remove
    function _removeFromActiveCohorts(uint256 cohortId) internal {
        uint256[] storage activeCohorts = localActiveCohorts;
        
        for (uint256 i = 0; i < activeCohorts.length; i++) {
            if (activeCohorts[i] == cohortId) {
                activeCohorts[i] = activeCohorts[activeCohorts.length - 1];
                activeCohorts.pop();
                break;
            }
        }
    }

    // ============ Circuit breaker (SHI-284) ============

    /// @notice Stop the fund-moving entry points of this module (restricted: governance, or the admin in Admin-managed mode)
    function pause() external restricted {
        _pause();
    }

    /// @notice Resume the module
    function unpause() external restricted {
        _unpause();
    }
}
