// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ICommunityRegistry} from "./interfaces/ICommunityRegistry.sol";
import {IArbitrableV2} from "./interfaces/IArbitrableV2.sol";
import {IArbitratorV2} from "./interfaces/IArbitratorV2.sol";
import {Errors} from "../libs/Errors.sol";
import {CohortRegistry} from "./CohortRegistry.sol";
import {ValuableActionRegistry} from "./ValuableActionRegistry.sol";
import {ValuableActionSBT} from "./ValuableActionSBT.sol";

/// @title InvestmentCohortManager
/// @notice Raise rounds: open, invest, close, refund, milestones and tranche release. Does not split sales.
/// @dev One round is one cohort, however many milestones it has. Money stays in escrow here until the round closes:
///      the first tranche goes to the treasury at close and each met milestone releases the next one, which raises
///      the share of sales the cohort collects. A direct investment is a round with a single tranche.
///      Milestones: the community submits; with no majority objection within the window it is met. A majority of
///      the cohort can object; the burden of proof is then on the objectors, who take it to an ERC-792 jury and pay
///      for it. Ruling 2 rules for the investors; any other ruling, no request within ARBITRATION_REQUEST_PERIOD
///      of the objection, or no ruling within ARBITRATION_TIMEOUT of the request counts for the community. A milestone not
///      submitted by its due date, or ruled for the investors, lets every investor withdraw what was not released.
contract InvestmentCohortManager is AccessManaged, ReentrancyGuard, Pausable, IArbitrableV2 {
    using SafeERC20 for IERC20;

    uint256 internal constant BPS = 10_000;
    uint256 public constant MAX_TRANCHES = 8;
    /// @notice How long the objectors have to request the jury
    uint64 public constant ARBITRATION_REQUEST_PERIOD = 30 days;
    /// @notice How long the jury has to rule, from the request
    uint64 public constant ARBITRATION_TIMEOUT = 90 days;
    uint256 public constant RULING_FOR_INVESTORS = 2;

    enum MilestoneStatus {
        NONE,
        SUBMITTED, // Objection window open
        OBJECTED, // A cohort majority objected: the objectors may take it to the jury
        DISPUTED, // At the jury
        MET,
        NOT_MET, // Ruled for the investors
        LATE // Not submitted by its due date
    }

    struct RoundTerms {
        uint256 projectId; // ProjectFactory project, 0 = the whole venture
        uint16 shareBps; // Share of sales for a fully raised target
        uint16 targetRoiBps; // Return target (>= 10000)
        uint256 targetAmount;
        uint256 minAmount;
        uint64 deadline; // Target reached or deadline passed: anyone closes the round
        uint64 objectionWindow; // Per milestone
        bytes32 documentHash; // Plain-language investment terms
        uint16[] trancheBps; // Sums to 10000; tranche 0 is released at close
        uint64[] dueDates; // One per milestone (tranche k >= 1 at index k - 1)
        bytes32[] milestoneHashes;
    }

    struct Round {
        RoundTerms terms;
        address arbitrator; // Captured at creation
        bytes arbitratorExtraData;
        uint8 released; // Tranches released so far
        bool refundOpen;
        uint256 releasedTotal;
        uint256 withdrawnTotal;
    }

    struct Milestone {
        MilestoneStatus status;
        uint64 windowEnd;
        uint64 since; // When objected, then when sent to the jury
        bytes32 evidenceHash;
        uint256 objectedWeight;
        uint256 disputeId;
    }

    CohortRegistry public immutable cohortRegistry;
    ValuableActionRegistry public immutable valuableActionRegistry;
    ValuableActionSBT public immutable sbt;
    uint256 public immutable communityId;
    ICommunityRegistry public immutable communityRegistry;
    IERC20 public immutable investmentToken;

    /// @notice Jury used by rounds created from now on (address(0) = rounds with milestones cannot be created)
    address public arbitrator;
    bytes public arbitratorExtraData;

    mapping(uint256 => Round) internal _rounds; // cohortId => round
    mapping(uint256 => mapping(uint256 => Milestone)) internal _milestones; // cohortId => tranche k
    /// @notice Time the round's milestones spent in review; it moves every later due date out by as much
    mapping(uint256 => uint64) public dueDateShift;
    mapping(uint256 => mapping(uint256 => mapping(address => bool))) public objected;
    mapping(uint256 => mapping(address => bool)) public withdrawn;
    mapping(uint256 => mapping(address => uint256[])) internal _tokensOf; // cohortId => investor => SBTs
    mapping(address => mapping(uint256 => uint256)) internal _disputeCohort; // arbitrator => disputeId => cohortId

    event ArbitratorUpdated(address indexed arbitrator, bytes extraData);
    event RoundCreated(uint256 indexed cohortId, bytes32 termsHash, uint256 tranches, address arbitrator);
    event Invested(uint256 indexed cohortId, address indexed investor, uint256 indexed tokenId, uint256 amount);
    event TrancheReleased(uint256 indexed cohortId, uint256 indexed tranche, uint256 amount, address treasury);
    event MilestoneSubmitted(uint256 indexed cohortId, uint256 indexed tranche, bytes32 evidenceHash, uint64 windowEnd);
    event MilestoneObjected(uint256 indexed cohortId, uint256 indexed tranche, address indexed investor, uint256 weight);
    event MilestoneDisputed(uint256 indexed cohortId, uint256 indexed tranche, uint256 disputeId);
    event MilestoneResolved(uint256 indexed cohortId, uint256 indexed tranche, MilestoneStatus status);
    event DueDatesShifted(uint256 indexed cohortId, uint64 totalShift);
    event RefundOpened(uint256 indexed cohortId);
    event Withdrawn(uint256 indexed cohortId, address indexed investor, uint256 amount);

    error NoArbitrator();
    error NotArbitrator(address caller);
    error InvalidMilestoneStatus(MilestoneStatus status);

    constructor(
        address manager,
        address _cohortRegistry,
        address _valuableActionRegistry,
        address _sbt,
        uint256 _communityId,
        address _communityRegistry,
        address _investmentToken
    ) AccessManaged(manager) {
        if (
            manager == address(0) || _cohortRegistry == address(0) || _valuableActionRegistry == address(0)
                || _sbt == address(0) || _communityRegistry == address(0) || _investmentToken == address(0)
        ) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");

        cohortRegistry = CohortRegistry(_cohortRegistry);
        valuableActionRegistry = ValuableActionRegistry(_valuableActionRegistry);
        sbt = ValuableActionSBT(_sbt);
        communityId = _communityId;
        communityRegistry = ICommunityRegistry(_communityRegistry);
        investmentToken = IERC20(_investmentToken);
    }

    /// @notice Jury for rounds created from now on; open rounds keep the one they were created with
    function setArbitrator(address newArbitrator, bytes calldata extraData) external restricted {
        arbitrator = newArbitrator;
        arbitratorExtraData = extraData;
        emit ArbitratorUpdated(newArbitrator, extraData);
    }

    /*//////////////////////////////////////////////////////////////
                                  ROUNDS
    //////////////////////////////////////////////////////////////*/
    /// @notice Open a round. A round with milestones needs a configured arbitrator.
    function createRound(RoundTerms calldata t) external restricted whenNotPaused returns (uint256 cohortId) {
        uint256 n = t.trancheBps.length;
        if (n == 0 || n > MAX_TRANCHES) revert Errors.InvalidInput("Invalid tranche count");
        if (t.dueDates.length != n - 1 || t.milestoneHashes.length != n - 1) revert Errors.InvalidInput("Length mismatch");
        if (t.deadline <= block.timestamp) revert Errors.InvalidInput("Invalid deadline");
        if (n > 1) {
            if (arbitrator == address(0)) revert NoArbitrator();
            if (t.objectionWindow == 0) revert Errors.InvalidInput("Zero objection window");
        }
        uint256 sum;
        uint64 previous = t.deadline;
        for (uint256 i = 0; i < n; i++) {
            if (t.trancheBps[i] == 0) revert Errors.InvalidInput("Zero tranche");
            sum += t.trancheBps[i];
            if (i > 0) {
                if (t.dueDates[i - 1] <= previous) revert Errors.InvalidInput("Due dates must increase");
                if (t.milestoneHashes[i - 1] == bytes32(0)) revert Errors.InvalidInput("Empty milestone");
                previous = t.dueDates[i - 1];
            }
        }
        if (sum != BPS) revert Errors.InvalidInput("Tranches must sum to 10000");
        // The registry refuses an empty release: the minimum raise must fund every tranche but the last (the last
        // takes the remainder, which is never zero)
        for (uint256 i = 0; i + 1 < n; i++) {
            if ((t.minAmount * t.trancheBps[i]) / BPS == 0) revert Errors.InvalidInput("Minimum too small for tranches");
        }

        address arb = n > 1 ? arbitrator : address(0);
        bytes memory extra = n > 1 ? arbitratorExtraData : bytes("");
        bytes32 termsHash = keccak256(abi.encode(t, arb, extra));
        cohortId =
            cohortRegistry.createCohort(t.projectId, t.shareBps, t.targetRoiBps, t.targetAmount, t.minAmount, termsHash);

        Round storage r = _rounds[cohortId];
        r.terms = t;
        r.arbitrator = arb;
        r.arbitratorExtraData = extra;
        emit RoundCreated(cohortId, termsHash, n, arb);
    }

    /// @notice Invest into the round's escrow. The investment SBT is minted now; nothing reaches the community
    ///         before the round closes.
    /// @param acceptedTermsHash Must equal the cohort's terms hash
    function invest(uint256 cohortId, uint256 amount, bytes32 acceptedTermsHash, bytes calldata metadata)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 tokenId)
    {
        CohortRegistry.Cohort memory c = cohortRegistry.getCohort(cohortId);
        if (c.manager != address(this)) revert Errors.InvalidInput("Not a round of this manager");
        if (c.status != CohortRegistry.Status.OPEN || block.timestamp > _rounds[cohortId].terms.deadline) {
            revert Errors.InvalidInput("Round not open");
        }
        if (acceptedTermsHash != c.termsHash) revert Errors.InvalidInput("Terms mismatch");
        if (amount == 0 || amount > type(uint128).max) revert Errors.InvalidInput("Invalid amount");

        investmentToken.safeTransferFrom(msg.sender, address(this), amount);
        tokenId = valuableActionRegistry.issueInvestment(msg.sender, cohortId, uint128(amount), metadata);
        cohortRegistry.addInvestment(cohortId, msg.sender, amount, tokenId);
        _tokensOf[cohortId][msg.sender].push(tokenId);
        emit Invested(cohortId, msg.sender, tokenId, amount);
    }

    /// @notice Anyone closes a round once its target is reached or its deadline passed. Below the minimum it fails.
    function closeRound(uint256 cohortId) external nonReentrant whenNotPaused {
        Round storage r = _round(cohortId);
        CohortRegistry.Cohort memory c = cohortRegistry.getCohort(cohortId);
        if (c.status != CohortRegistry.Status.OPEN) revert Errors.InvalidInput("Round not open");
        if (c.raised < c.targetAmount && block.timestamp <= r.terms.deadline) revert Errors.InvalidInput("Round still open");
        if (c.raised < c.minAmount) {
            cohortRegistry.failRound(cohortId);
            return;
        }
        cohortRegistry.closeRound(cohortId);
        _releaseNext(cohortId, r, c.raised);
    }

    /// @notice Withdraw your money: all of it when the round failed, what was not released when refunds opened
    function withdraw(uint256 cohortId) external nonReentrant whenNotPaused {
        Round storage r = _round(cohortId);
        if (withdrawn[cohortId][msg.sender]) revert Errors.InvalidInput("Already withdrawn");
        CohortRegistry.Cohort memory c = cohortRegistry.getCohort(cohortId);
        uint256 invested = cohortRegistry.investedBy(cohortId, msg.sender);
        if (invested == 0) revert Errors.NotAuthorized(msg.sender);

        uint256 amount;
        if (c.status == CohortRegistry.Status.FAILED) {
            amount = invested;
            // A full refund ends the investment
            uint256[] storage tokens = _tokensOf[cohortId][msg.sender];
            for (uint256 i = 0; i < tokens.length; i++) {
                sbt.setEndedAt(tokens[i], uint64(block.timestamp));
            }
        } else if (r.refundOpen) {
            amount = (invested * (c.raised - r.releasedTotal)) / c.raised;
        } else {
            revert Errors.InvalidInput("Nothing to withdraw");
        }
        withdrawn[cohortId][msg.sender] = true;
        r.withdrawnTotal += amount;
        if (amount != 0) investmentToken.safeTransfer(msg.sender, amount);
        emit Withdrawn(cohortId, msg.sender, amount);
    }

    /*//////////////////////////////////////////////////////////////
                                MILESTONES
    //////////////////////////////////////////////////////////////*/
    /// @notice The community submits the next milestone before its due date
    function submitMilestone(uint256 cohortId, bytes32 evidenceHash) external restricted whenNotPaused {
        Round storage r = _round(cohortId);
        uint256 k = _nextMilestone(r);
        Milestone storage m = _milestones[cohortId][k];
        if (m.status != MilestoneStatus.NONE) revert InvalidMilestoneStatus(m.status);
        if (block.timestamp > _dueDate(cohortId, r, k)) revert Errors.InvalidInput("Due date passed");
        m.status = MilestoneStatus.SUBMITTED;
        m.evidenceHash = evidenceHash;
        m.windowEnd = uint64(block.timestamp) + r.terms.objectionWindow;
        emit MilestoneSubmitted(cohortId, k, evidenceHash, m.windowEnd);
    }

    /// @notice An investor objects within the window, with what they invested as weight
    function objectMilestone(uint256 cohortId) external {
        Round storage r = _round(cohortId);
        uint256 k = _nextMilestone(r);
        Milestone storage m = _milestones[cohortId][k];
        if (m.status != MilestoneStatus.SUBMITTED) revert InvalidMilestoneStatus(m.status);
        if (block.timestamp > m.windowEnd) revert Errors.InvalidInput("Window ended");
        if (objected[cohortId][k][msg.sender]) revert Errors.InvalidInput("Already objected");
        uint256 weight = cohortRegistry.investedBy(cohortId, msg.sender);
        if (weight == 0) revert Errors.NotAuthorized(msg.sender);

        objected[cohortId][k][msg.sender] = true;
        m.objectedWeight += weight;
        emit MilestoneObjected(cohortId, k, msg.sender, weight);
        if (m.objectedWeight * 2 > cohortRegistry.getCohort(cohortId).raised) {
            m.status = MilestoneStatus.OBJECTED;
            m.since = uint64(block.timestamp);
        }
    }

    /// @notice Native cost of the round's jury
    function arbitrationCost(uint256 cohortId) public view returns (uint256) {
        Round storage r = _rounds[cohortId];
        if (r.arbitrator == address(0)) revert NoArbitrator();
        return IArbitratorV2(r.arbitrator).arbitrationCost(r.arbitratorExtraData);
    }

    /// @notice Take an objected milestone to the jury. The caller pays; any excess is returned.
    function requestArbitration(uint256 cohortId) external payable nonReentrant {
        Round storage r = _round(cohortId);
        uint256 k = _nextMilestone(r);
        Milestone storage m = _milestones[cohortId][k];
        if (m.status != MilestoneStatus.OBJECTED) revert InvalidMilestoneStatus(m.status);
        if (block.timestamp > m.since + ARBITRATION_REQUEST_PERIOD) revert Errors.InvalidInput("Too late to request");
        uint256 cost = arbitrationCost(cohortId);
        if (msg.value < cost) revert Errors.InsufficientBalance(msg.sender, cost, msg.value);

        m.status = MilestoneStatus.DISPUTED;
        m.since = uint64(block.timestamp);
        address arb = r.arbitrator;
        uint256 disputeId = IArbitratorV2(arb).createDispute{value: cost}(2, r.arbitratorExtraData);
        m.disputeId = disputeId;
        _disputeCohort[arb][disputeId] = cohortId;
        emit DisputeRequest(IArbitratorV2(arb), disputeId, cohortId, 0, "");
        emit MilestoneDisputed(cohortId, k, disputeId);

        if (msg.value > cost) {
            (bool ok,) = msg.sender.call{value: msg.value - cost}("");
            if (!ok) revert Errors.InvalidInput("Refund failed");
        }
    }

    /// @inheritdoc IArbitrableV2
    function rule(uint256 disputeId, uint256 ruling) external override nonReentrant {
        uint256 cohortId = _disputeCohort[msg.sender][disputeId];
        if (cohortId == 0) revert NotArbitrator(msg.sender);
        Round storage r = _rounds[cohortId];
        uint256 k = r.released;
        Milestone storage m = _milestones[cohortId][k];
        if (m.status != MilestoneStatus.DISPUTED || m.disputeId != disputeId) revert InvalidMilestoneStatus(m.status);
        emit Ruling(IArbitratorV2(msg.sender), disputeId, ruling);
        // Past the arbitration timeout the milestone already counts as met: a late ruling cannot change that
        if (ruling == RULING_FOR_INVESTORS && block.timestamp <= m.since + ARBITRATION_TIMEOUT) _resolve(cohortId, r, k, MilestoneStatus.NOT_MET);
        else _resolve(cohortId, r, k, MilestoneStatus.MET);
    }

    /// @notice Anyone settles the next milestone once its time ran out
    function finalizeMilestone(uint256 cohortId) external nonReentrant whenNotPaused {
        Round storage r = _round(cohortId);
        uint256 k = _nextMilestone(r);
        Milestone storage m = _milestones[cohortId][k];
        MilestoneStatus s = m.status;
        if (s == MilestoneStatus.NONE && block.timestamp > _dueDate(cohortId, r, k)) {
            _resolve(cohortId, r, k, MilestoneStatus.LATE);
        } else if (
            (s == MilestoneStatus.SUBMITTED && block.timestamp > m.windowEnd)
                || (s == MilestoneStatus.OBJECTED && block.timestamp > m.since + ARBITRATION_REQUEST_PERIOD)
                || (s == MilestoneStatus.DISPUTED && block.timestamp > m.since + ARBITRATION_TIMEOUT)
        ) {
            _resolve(cohortId, r, k, MilestoneStatus.MET);
        } else {
            revert InvalidMilestoneStatus(s);
        }
    }

    function _resolve(uint256 cohortId, Round storage r, uint256 k, MilestoneStatus outcome) internal {
        Milestone storage m = _milestones[cohortId][k];
        m.status = outcome;
        emit MilestoneResolved(cohortId, k, outcome);
        if (outcome == MilestoneStatus.MET) {
            // The next milestone could not be submitted while this one was in review: give that time back
            uint64 submittedAt = m.windowEnd - r.terms.objectionWindow;
            uint64 shift = dueDateShift[cohortId] + (uint64(block.timestamp) - submittedAt);
            dueDateShift[cohortId] = shift;
            emit DueDatesShifted(cohortId, shift);
            _releaseNext(cohortId, r, cohortRegistry.getCohort(cohortId).raised);
        } else {
            r.refundOpen = true;
            cohortRegistry.stopReleases(cohortId);
            emit RefundOpened(cohortId);
        }
    }

    /// @dev Sends the next tranche to the treasury; the last one takes the exact rest
    function _releaseNext(uint256 cohortId, Round storage r, uint256 raised) internal {
        uint256 k = r.released;
        uint256 n = r.terms.trancheBps.length;
        uint256 amount = k == n - 1 ? raised - r.releasedTotal : (raised * r.terms.trancheBps[k]) / BPS;
        address treasury = communityRegistry.getCommunityModules(communityId).treasuryVault;
        if (treasury == address(0)) revert Errors.ZeroAddress();

        r.released = uint8(k + 1);
        r.releasedTotal += amount;
        cohortRegistry.release(cohortId, amount);
        investmentToken.safeTransfer(treasury, amount);
        emit TrancheReleased(cohortId, k, amount, treasury);
    }

    function _round(uint256 cohortId) internal view returns (Round storage r) {
        r = _rounds[cohortId];
        if (r.terms.trancheBps.length == 0) revert Errors.InvalidInput("Unknown round");
    }

    function _dueDate(uint256 cohortId, Round storage r, uint256 k) internal view returns (uint64) {
        return r.terms.dueDates[k - 1] + dueDateShift[cohortId];
    }

    /// @dev The milestone that releases the next tranche, while releases go on
    function _nextMilestone(Round storage r) internal view returns (uint256 k) {
        k = r.released;
        if (k == 0 || k >= r.terms.trancheBps.length || r.refundOpen) revert Errors.InvalidInput("No milestone pending");
    }

    /*//////////////////////////////////////////////////////////////
                                   VIEWS
    //////////////////////////////////////////////////////////////*/
    /// @notice Due date of milestone k (1-based), moved out by the time earlier milestones spent in review
    function dueDate(uint256 cohortId, uint256 k) external view returns (uint64) {
        Round storage r = _round(cohortId);
        if (k == 0 || k >= r.terms.trancheBps.length) revert Errors.InvalidInput("No such milestone");
        return _dueDate(cohortId, r, k);
    }

    function getRound(uint256 cohortId)
        external
        view
        returns (RoundTerms memory terms, address arb, uint8 released, bool refundOpen, uint256 releasedTotal, uint256 withdrawnTotal)
    {
        Round storage r = _rounds[cohortId];
        return (r.terms, r.arbitrator, r.released, r.refundOpen, r.releasedTotal, r.withdrawnTotal);
    }

    function getMilestone(uint256 cohortId, uint256 k) external view returns (Milestone memory) {
        return _milestones[cohortId][k];
    }

    function tokensOf(uint256 cohortId, address investor) external view returns (uint256[] memory) {
        return _tokensOf[cohortId][investor];
    }

    /// @notice Money still held in escrow for a round
    function escrowOf(uint256 cohortId) external view returns (uint256) {
        Round storage r = _rounds[cohortId];
        if (r.terms.trancheBps.length == 0) return 0;
        return cohortRegistry.getCohort(cohortId).raised - r.releasedTotal - r.withdrawnTotal;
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
