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
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title InvestmentCohortManager
/// @notice Coordinates cohort lifecycle and investor entry scoped to cohorts
/// @dev Investor capital goes directly to the community treasury (Safe) in the same call that
///      issues the investment SBT. There is no investor withdrawal and no guaranteed return:
///      the investor only recovers a share of future sales (recovery target) through the router.
contract InvestmentCohortManager is AccessManaged, ReentrancyGuard, Pausable {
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
                         STAGED RELEASE (SHI-293)
    //////////////////////////////////////////////////////////////*/
    enum ValidationMode {
        INVESTORS,
        ATTESTOR,
        BOTH
    }

    enum MilestoneStatus {
        NONE,
        OPEN,
        APPROVED,
        FAILED
    }

    struct PlanTerms {
        uint256[] cohortIds; // one pre-created, inactive, empty cohort per tranche
        uint16[] trancheBps; // sums to 10000; index 0 is released when commitments close
        bytes32[] milestoneHashes; // acceptance criteria for tranche k >= 1 (index k-1)
        ValidationMode mode;
        uint16 thresholdBps; // > 5000
        uint64 voteWindow;
        uint64 deadline; // after it governance may enable the refund
        uint32 maxInvestors; // <= MAX_PLAN_INVESTORS
        address attestor; // optional validator for ATTESTOR / BOTH
        uint128 minCommit; // 0 = none
        uint128 maxTotalCommit; // 0 = none
    }

    struct Plan {
        PlanTerms terms;
        bytes32 termsHash;
        bool closed;
        bool refundEnabled;
        uint8 released; // number of tranches released so far
        uint128 totalCommit;
        uint128 releasedTotal;
        uint128 refundedTotal;
        address[] investors;
    }

    struct Milestone {
        MilestoneStatus status;
        uint64 windowEnd;
        bytes32 evidenceHash;
        uint128 forWeight;
        uint128 againstWeight;
        uint8 attestation; // 0 none, 1 ok, 2 rejected
    }

    uint256 public constant MAX_PLAN_INVESTORS = 20;

    uint256 public nextPlanId = 1;
    mapping(uint256 => Plan) internal _plans;
    mapping(uint256 => uint256) public cohortPlan; // cohortId => planId (0 = ordinary cohort)
    mapping(uint256 => mapping(address => uint128)) public committed; // planId => investor => amount
    mapping(uint256 => mapping(address => uint128)) public releasedOf; // planId => investor => released share
    mapping(uint256 => mapping(address => bool)) public refundClaimed;
    mapping(uint256 => mapping(uint256 => Milestone)) internal _milestones; // planId => tranche k
    mapping(uint256 => mapping(uint256 => mapping(address => bool))) public voted;

    event PlanCreated(uint256 indexed planId, bytes32 termsHash, uint256 tranches, uint256[] cohortIds);
    event Committed(uint256 indexed planId, address indexed investor, uint256 amount, uint256 totalCommit);
    event CommitmentsClosed(uint256 indexed planId, uint256 totalCommit, uint256 investors);
    event TrancheReleased(uint256 indexed planId, uint256 indexed tranche, uint256 total, address treasury);
    event MilestoneSubmitted(uint256 indexed planId, uint256 indexed tranche, bytes32 evidenceHash, uint64 windowEnd);
    event MilestoneVoted(uint256 indexed planId, uint256 indexed tranche, address indexed investor, bool support, uint256 weight);
    event MilestoneAttested(uint256 indexed planId, uint256 indexed tranche, address indexed attestor, bool ok);
    event MilestoneValidated(uint256 indexed planId, uint256 indexed tranche);
    event MilestoneFailed(uint256 indexed planId, uint256 indexed tranche);
    event RefundEnabled(uint256 indexed planId);
    event RefundClaimed(uint256 indexed planId, address indexed investor, uint256 amount);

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
    ) external restricted whenNotPaused returns (uint256 cohortId) {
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
        whenNotPaused returns (uint256 tokenId)
    {
        if (amount == 0) revert Errors.InvalidInput("Zero amount");
        if (amount > type(uint128).max) revert Errors.InvalidInput("Amount too large");
        if (cohortPlan[cohortId] != 0) revert Errors.InvalidInput("Staged cohort");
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
    function _issue(address to, CohortRegistry.Cohort memory cohort, uint256 amount, bytes memory metadata)
        internal
        returns (uint256 tokenId)
    {
        tokenId = valuableActionRegistry.issueInvestment(to, cohort.id, uint128(amount), metadata);
        cohortRegistry.addInvestment(cohort.id, to, amount, tokenId);
        emit InvestmentIssued(to, tokenId, cohort.id, cohort.communityId, uint128(amount));
    }

    /*//////////////////////////////////////////////////////////////
                         STAGED RELEASE: PLAN AND COMMIT
    //////////////////////////////////////////////////////////////*/
    /// @notice Create a staged-release plan. Plan cohorts must be pre-created, inactive and empty.
    function createPlan(PlanTerms calldata t) external restricted returns (uint256 planId) {
        uint256 n = t.cohortIds.length;
        if (n < 2 || n > 8) revert Errors.InvalidInput("Invalid tranche count");
        if (t.trancheBps.length != n || t.milestoneHashes.length != n - 1) revert Errors.InvalidInput("Length mismatch");
        if (t.thresholdBps <= 5000 || t.thresholdBps > 10_000) revert Errors.InvalidInput("Invalid threshold");
        if (t.voteWindow == 0 || t.deadline <= block.timestamp) revert Errors.InvalidInput("Invalid schedule");
        if (t.minCommit == 0) revert Errors.InvalidInput("Min commit required");
        if (t.maxInvestors == 0 || t.maxInvestors > MAX_PLAN_INVESTORS) revert Errors.InvalidInput("Invalid maxInvestors");
        if (t.mode != ValidationMode.INVESTORS && t.attestor == address(0)) revert Errors.ZeroAddress();

        planId = nextPlanId++;
        uint256 sum;
        for (uint256 i = 0; i < n; i++) {
            if (t.trancheBps[i] == 0) revert Errors.InvalidInput("Zero tranche");
            sum += t.trancheBps[i];
            uint256 cid = t.cohortIds[i];
            if (cohortPlan[cid] != 0) revert Errors.InvalidInput("Cohort already bound");
            cohortPlan[cid] = planId; // bind now so a duplicate id inside this plan is rejected
            CohortRegistry.Cohort memory c = cohortRegistry.getCohort(cid);
            if (c.active || c.investedTotal != 0) revert Errors.InvalidInput("Cohort must be inactive and empty");
            if (i > 0 && t.milestoneHashes[i - 1] == bytes32(0)) revert Errors.InvalidInput("Empty milestone");
        }
        if (sum != 10_000) revert Errors.InvalidInput("Tranches must sum to 10000");

        Plan storage p = _plans[planId];
        p.terms = t;
        p.termsHash = keccak256(abi.encode(t));
        emit PlanCreated(planId, p.termsHash, n, t.cohortIds);
    }

    /// @notice Commit capital into escrow (held here, not sent to the treasury, nothing minted yet).
    function commit(uint256 planId, uint256 amount, bytes32 acceptedTermsHash) external nonReentrant whenNotPaused {
        Plan storage p = _plans[planId];
        if (p.termsHash == bytes32(0)) revert Errors.InvalidInput("Unknown plan");
        if (p.closed) revert Errors.InvalidInput("Commitments closed");
        if (p.refundEnabled) revert Errors.InvalidInput("Refund enabled");
        if (acceptedTermsHash != p.termsHash) revert Errors.InvalidInput("Terms mismatch");
        if (amount == 0) revert Errors.InvalidInput("Zero amount");
        if (amount > type(uint128).max) revert Errors.InvalidInput("Amount too large");
        uint128 prior = committed[planId][msg.sender];
        if (prior == 0) {
            if (p.investors.length >= p.terms.maxInvestors) revert Errors.InvalidInput("Too many investors");
            p.investors.push(msg.sender);
        }
        uint128 newTotal = p.totalCommit + uint128(amount);
        if (prior + amount < p.terms.minCommit) revert Errors.InvalidInput("Below minimum");
        if (p.terms.maxTotalCommit != 0 && newTotal > p.terms.maxTotalCommit) revert Errors.InvalidInput("Above maximum");

        investmentToken.safeTransferFrom(msg.sender, address(this), amount);
        committed[planId][msg.sender] = prior + uint128(amount);
        p.totalCommit = newTotal;
        emit Committed(planId, msg.sender, amount, newTotal);
    }

    /// @notice End the commitment window and release tranche 0 to the treasury.
    function closeCommitments(uint256 planId) external restricted nonReentrant whenNotPaused {
        Plan storage p = _plans[planId];
        if (p.termsHash == bytes32(0)) revert Errors.InvalidInput("Unknown plan");
        if (p.closed) revert Errors.InvalidInput("Already closed");
        if (p.refundEnabled) revert Errors.InvalidInput("Refund enabled");
        if (p.investors.length == 0) revert Errors.InvalidInput("No commitments");
        p.closed = true;
        emit CommitmentsClosed(planId, p.totalCommit, p.investors.length);
        _release(planId, p, 0);
    }

    /*//////////////////////////////////////////////////////////////
                         STAGED RELEASE: MILESTONES
    //////////////////////////////////////////////////////////////*/
    /// @notice Open the validation window for the next unreleased tranche.
    function submitMilestone(uint256 planId, uint256 k, bytes32 evidenceHash) external restricted {
        Plan storage p = _plans[planId];
        if (!p.closed || p.refundEnabled) revert Errors.InvalidInput("Plan not active");
        if (k == 0 || k != p.released) revert Errors.InvalidInput("Not the next tranche");
        Milestone storage m = _milestones[planId][k];
        if (m.status != MilestoneStatus.NONE) revert Errors.InvalidInput("Already submitted");
        m.status = MilestoneStatus.OPEN;
        m.evidenceHash = evidenceHash;
        m.windowEnd = uint64(block.timestamp) + p.terms.voteWindow;
        emit MilestoneSubmitted(planId, k, evidenceHash, m.windowEnd);
    }

    /// @notice Committed investors vote with their commitment as weight (one vote each).
    function voteMilestone(uint256 planId, uint256 k, bool support) external {
        Plan storage p = _plans[planId];
        Milestone storage m = _openMilestone(planId, k);
        if (p.terms.mode == ValidationMode.ATTESTOR) revert Errors.InvalidInput("Investors do not vote");
        uint128 w = committed[planId][msg.sender];
        if (w == 0) revert Errors.NotAuthorized(msg.sender);
        if (voted[planId][k][msg.sender]) revert Errors.InvalidInput("Already voted");
        voted[planId][k][msg.sender] = true;
        if (support) m.forWeight += w;
        else m.againstWeight += w;
        emit MilestoneVoted(planId, k, msg.sender, support, w);
        _resolve(planId, p, k, m);
    }

    /// @notice The configured attestor approves or rejects the milestone.
    function attest(uint256 planId, uint256 k, bool ok) external {
        Plan storage p = _plans[planId];
        Milestone storage m = _openMilestone(planId, k);
        if (p.terms.mode == ValidationMode.INVESTORS || msg.sender != p.terms.attestor) {
            revert Errors.NotAuthorized(msg.sender);
        }
        if (m.attestation != 0) revert Errors.InvalidInput("Already attested");
        m.attestation = ok ? 1 : 2;
        emit MilestoneAttested(planId, k, msg.sender, ok);
        _resolve(planId, p, k, m);
    }

    /// @notice After the window ends anybody can close a milestone that did not reach approval.
    function finalizeMilestone(uint256 planId, uint256 k) external {
        Milestone storage m = _milestones[planId][k];
        if (m.status != MilestoneStatus.OPEN) revert Errors.InvalidInput("Not open");
        if (block.timestamp <= m.windowEnd) revert Errors.InvalidInput("Window open");
        m.status = MilestoneStatus.FAILED;
        emit MilestoneFailed(planId, k);
    }

    /// @notice Release an approved tranche to the treasury (anybody may call).
    function releaseTranche(uint256 planId, uint256 k) external nonReentrant whenNotPaused {
        Plan storage p = _plans[planId];
        if (p.refundEnabled) revert Errors.InvalidInput("Refund enabled");
        if (k == 0 || k != p.released) revert Errors.InvalidInput("Out of order");
        if (_milestones[planId][k].status != MilestoneStatus.APPROVED) revert Errors.InvalidInput("Not approved");
        _release(planId, p, k);
    }

    function _openMilestone(uint256 planId, uint256 k) internal view returns (Milestone storage m) {
        m = _milestones[planId][k];
        if (m.status != MilestoneStatus.OPEN) revert Errors.InvalidInput("Not open");
        if (block.timestamp > m.windowEnd) revert Errors.InvalidInput("Window ended");
    }

    function _resolve(uint256 planId, Plan storage p, uint256 k, Milestone storage m) internal {
        ValidationMode mode = p.terms.mode;
        uint256 total = p.totalCommit;
        uint256 th = p.terms.thresholdBps;
        bool invPass = uint256(m.forWeight) * 10_000 >= th * total;
        bool invFail = uint256(m.againstWeight) * 10_000 > (10_000 - th) * total;
        bool attPass = m.attestation == 1;
        bool attFail = m.attestation == 2;

        bool pass;
        bool fail;
        if (mode == ValidationMode.INVESTORS) {
            pass = invPass;
            fail = invFail;
        } else if (mode == ValidationMode.ATTESTOR) {
            pass = attPass;
            fail = attFail;
        } else {
            pass = invPass && attPass;
            fail = invFail || attFail;
        }
        if (fail) {
            m.status = MilestoneStatus.FAILED;
            emit MilestoneFailed(planId, k);
        } else if (pass) {
            m.status = MilestoneStatus.APPROVED;
            emit MilestoneValidated(planId, k);
        }
    }

    /// @dev Moves tranche k to the treasury, activates its cohort and issues one SBT per investor.
    ///      Non-final tranches release the sum of per-investor floors; the final tranche releases
    ///      each investor's exact residue, so commitments are fully accounted for.
    function _release(uint256 planId, Plan storage p, uint256 k) internal {
        address treasury = communityRegistry.getCommunityModules(communityId).treasuryVault;
        if (treasury == address(0)) revert Errors.ZeroAddress();

        bool last = k == p.terms.trancheBps.length - 1;
        uint256 n = p.investors.length;
        uint256[] memory shares = new uint256[](n);
        uint256 total;
        for (uint256 i = 0; i < n; i++) {
            address inv = p.investors[i];
            uint128 c = committed[planId][inv];
            uint256 share = last ? c - releasedOf[planId][inv] : (uint256(c) * p.terms.trancheBps[k]) / 10_000;
            shares[i] = share;
            total += share;
            releasedOf[planId][inv] += uint128(share);
        }
        p.released = uint8(k + 1);
        p.releasedTotal += uint128(total);

        // Plan cohorts are exempt from MAX_INVESTOR_COHORTS_ACTIVE: a release must never be blocked.
        cohortRegistry.activatePlanCohort(p.terms.cohortIds[k]);
        CohortRegistry.Cohort memory cohort = cohortRegistry.getCohort(p.terms.cohortIds[k]);
        for (uint256 i = 0; i < n; i++) {
            if (shares[i] != 0) _issue(p.investors[i], cohort, shares[i], "");
        }

        if (total != 0) investmentToken.safeTransfer(treasury, total);
        emit TrancheReleased(planId, k, total, treasury);
    }

    /*//////////////////////////////////////////////////////////////
                         STAGED RELEASE: REFUND
    //////////////////////////////////////////////////////////////*/
    /// @notice Governance decision: allow investors to reclaim capital that was never released.
    /// @dev Only after a failed milestone or the plan deadline. Released capital is never refundable.
    function enableRefund(uint256 planId) external restricted {
        Plan storage p = _plans[planId];
        if (p.termsHash == bytes32(0)) revert Errors.InvalidInput("Unknown plan");
        if (p.refundEnabled) revert Errors.InvalidInput("Already enabled");
        bool failed = p.closed && p.released < p.terms.cohortIds.length
            && _milestones[planId][p.released].status == MilestoneStatus.FAILED;
        if (!failed && block.timestamp <= p.terms.deadline) revert Errors.InvalidInput("Refund not allowed");
        p.refundEnabled = true;
        emit RefundEnabled(planId);
    }

    /// @notice Reclaim the unreleased part of your commitment once governance enabled the refund.
    function claimRefund(uint256 planId) external nonReentrant whenNotPaused {
        Plan storage p = _plans[planId];
        if (!p.refundEnabled) revert Errors.InvalidInput("Refund not enabled");
        if (refundClaimed[planId][msg.sender]) revert Errors.InvalidInput("Already claimed");
        uint256 amount = committed[planId][msg.sender] - releasedOf[planId][msg.sender];
        if (amount == 0) revert Errors.InvalidInput("Nothing to refund");
        refundClaimed[planId][msg.sender] = true;
        p.refundedTotal += uint128(amount);
        investmentToken.safeTransfer(msg.sender, amount);
        emit RefundClaimed(planId, msg.sender, amount);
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

    function getPlan(uint256 planId)
        external
        view
        returns (bytes32 termsHash, bool closed, bool refundEnabled, uint8 released, uint128 totalCommit, uint128 releasedTotal, uint128 refundedTotal)
    {
        Plan storage p = _plans[planId];
        return (p.termsHash, p.closed, p.refundEnabled, p.released, p.totalCommit, p.releasedTotal, p.refundedTotal);
    }

    function getPlanTerms(uint256 planId) external view returns (PlanTerms memory) {
        return _plans[planId].terms;
    }

    function getPlanInvestors(uint256 planId) external view returns (address[] memory) {
        return _plans[planId].investors;
    }

    function getMilestone(uint256 planId, uint256 k) external view returns (Milestone memory) {
        return _milestones[planId][k];
    }

    /// @notice Capital still held in escrow for a plan (unreleased and not yet refunded).
    function escrowBalanceOf(uint256 planId) external view returns (uint256) {
        Plan storage p = _plans[planId];
        return uint256(p.totalCommit) - p.releasedTotal - p.refundedTotal;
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
