// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICommunityRegistry} from "./interfaces/ICommunityRegistry.sol";
import {Errors} from "../libs/Errors.sol";
import {CohortRegistry} from "./CohortRegistry.sol";
import {ValuableActionRegistry} from "./ValuableActionRegistry.sol";
import {ValuableActionSBT} from "./ValuableActionSBT.sol";

/// @title InvestmentCohortManager
/// @notice Coordinates cohort lifecycle and investor entry scoped to cohorts
/// @dev Investor capital goes directly to the community treasury (Safe) in the same call that
///      issues the investment SBT. There is no investor withdrawal and no guaranteed return:
///      the investor only recovers a share of future sales (recovery target) through the router.
contract InvestmentCohortManager is AccessManaged, ReentrancyGuard {
    using SafeERC20 for IERC20;

    /*//////////////////////////////////////////////////////////////
                                    EVENTS
    //////////////////////////////////////////////////////////////*/
    event CohortCreated(uint256 indexed cohortId, uint256 indexed communityId, bool active);
    event CohortActivationUpdated(uint256 indexed cohortId, bool active);
    event InvestmentIssued(
        address indexed investor,
        uint256 indexed tokenId,
        uint256 indexed cohortId,
        uint256 communityId,
        uint128 weight
    );
    event InvestorEntered(
        address indexed investor,
        uint256 indexed cohortId,
        uint256 indexed tokenId,
        address treasury,
        uint256 amount
    );

    /*//////////////////////////////////////////////////////////////
                                   STORAGE
    //////////////////////////////////////////////////////////////*/
    CohortRegistry public immutable cohortRegistry;
    ValuableActionRegistry public immutable valuableActionRegistry;
    ValuableActionSBT public immutable sbt;
    uint256 public immutable communityId;
    ICommunityRegistry public immutable communityRegistry;
    IERC20 public immutable investmentToken;

    /*//////////////////////////////////////////////////////////////
                                 CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/
    constructor(address manager, address _cohortRegistry, address _valuableActionRegistry, address _sbt,
        uint256 _communityId,
        address _communityRegistry,
        address _investmentToken
    )
        AccessManaged(manager)
    {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_cohortRegistry == address(0)) revert Errors.ZeroAddress();
        if (_valuableActionRegistry == address(0)) revert Errors.ZeroAddress();
        if (_sbt == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");
        if (_communityRegistry == address(0)) revert Errors.ZeroAddress();
        if (_investmentToken == address(0)) revert Errors.ZeroAddress();

        cohortRegistry = CohortRegistry(_cohortRegistry);
        valuableActionRegistry = ValuableActionRegistry(_valuableActionRegistry);
        sbt = ValuableActionSBT(_sbt);
        communityId = _communityId;
        communityRegistry = ICommunityRegistry(_communityRegistry);
        investmentToken = IERC20(_investmentToken);
    }

    /*//////////////////////////////////////////////////////////////
                               COHORT LIFECYCLE
    //////////////////////////////////////////////////////////////*/
    function createCohort(
        uint16 targetRoiBps,
        uint32 priorityWeight,
        bytes32 termsHash,
        uint64 startAt,
        uint64 endAt,
        bool active
    ) external restricted returns (uint256 cohortId) {
        cohortId = cohortRegistry.createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active);
        emit CohortCreated(cohortId, communityId, active);
    }

    function setCohortActive(uint256 cohortId, bool active) external restricted {
        cohortRegistry.setCohortActive(cohortId, active);
        emit CohortActivationUpdated(cohortId, active);
    }

    /*//////////////////////////////////////////////////////////////
                               INVESTMENT ISSUANCE
    //////////////////////////////////////////////////////////////*/
    /// @notice Invest in a cohort: `amount` of the investment token goes straight to the treasury.
    /// @dev The treasury address is read from the community registry (`treasuryVault`, a Safe).
    ///      Capital is never held here and cannot be withdrawn by the investor afterwards.
    /// @param acceptedTermsHash Must equal the cohort terms hash (the plain risk statement)
    function invest(uint256 cohortId, uint256 amount, bytes32 acceptedTermsHash, bytes calldata metadata)
        external
        nonReentrant
        returns (uint256 tokenId)
    {
        if (amount == 0) revert Errors.InvalidInput("Zero amount");
        if (amount > type(uint128).max) revert Errors.InvalidInput("Amount too large");
        CohortRegistry.Cohort memory cohort = cohortRegistry.getCohort(cohortId);
        if (acceptedTermsHash != cohort.termsHash) revert Errors.InvalidInput("Terms mismatch");
        _requireOpen(cohort);

        address treasury = communityRegistry.getCommunityModules(communityId).treasuryVault;
        if (treasury == address(0)) revert Errors.ZeroAddress();

        investmentToken.safeTransferFrom(msg.sender, treasury, amount);
        tokenId = _issue(msg.sender, cohort, amount, metadata);
        emit InvestorEntered(msg.sender, cohortId, tokenId, treasury, amount);
    }

    function _requireOpen(CohortRegistry.Cohort memory cohort) internal view {
        if (!cohort.active) revert Errors.InvalidInput("Cohort inactive");
        if (cohort.endAt != 0 && block.timestamp > cohort.endAt) {
            revert Errors.InvalidInput("Cohort expired");
        }
    }

    /// @dev Single internal issuance path: SBT with weight == amount, then the registry record.
    function _issue(address to, CohortRegistry.Cohort memory cohort, uint256 amount, bytes calldata metadata)
        internal
        returns (uint256 tokenId)
    {
        tokenId = valuableActionRegistry.issueInvestment(to, cohort.id, uint128(amount), metadata);
        cohortRegistry.addInvestment(cohort.id, to, amount, tokenId);
        emit InvestmentIssued(to, tokenId, cohort.id, cohort.communityId, uint128(amount));
    }

    /*//////////////////////////////////////////////////////////////
                                  VIEWS
    //////////////////////////////////////////////////////////////*/
    function isCohortActive(uint256 cohortId) external view returns (bool) {
        return cohortRegistry.isCohortActive(cohortId);
    }

    function getCohortCommunity(uint256 cohortId) external view returns (uint256) {
        return cohortRegistry.getCohortCommunity(cohortId);
    }

    function getInvestmentWeightByToken(uint256 tokenId) external view returns (uint256) {
        return cohortRegistry.getInvestmentAmountByToken(tokenId);
    }

    function getInvestmentWeight(uint256 cohortId, address investor) external view returns (uint256) {
        return cohortRegistry.getInvestmentAmount(cohortId, investor);
    }
}
