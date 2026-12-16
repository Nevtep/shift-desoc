// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {IVerifierManager} from "contracts/core/interfaces/IVerifierManager.sol";
import {IValuableActionSBT} from "contracts/core/interfaces/IValuableActionSBT.sol";
import {MembershipTokenERC20Votes} from "../tokens/MembershipTokenERC20Votes.sol";
import {ValuableActionRegistry} from "./ValuableActionRegistry.sol";

/// @title Engagements
/// @notice Handles one-shot engagement submissions and M-of-N verification with juror panels
/// @dev Integrates with ValuableActionRegistry for verification parameters and VerifierManager for juror selection
contract Engagements is AccessManaged {
    /// @notice Extended engagement structure with verification tracking
    struct Engagement {
        uint256 typeId;              // Action type ID
        address participant;         // Engagement submitter
        string evidenceCID;          // IPFS evidence hash
        Types.EngagementStatus status;    // Current engagement status
        uint64 createdAt;            // Submission timestamp
        uint64 verifyDeadline;       // Verification window deadline
        address[] jurors;           // Assigned juror panel
        mapping(address => bool) hasVoted; // Whether juror has voted
        mapping(address => bool) votes;    // Juror vote decisions (true = approve, false = reject)
        uint32 approvalsCount;      // Number of approvals received
        uint32 rejectionsCount;     // Number of rejections received
        bool resolved;              // Whether engagement has been resolved
    }

    /// @notice Appeal tracking for rejected engagements
    struct Appeal {
        uint256 engagementId;       // Original engagement ID
        address appellant;          // Who submitted appeal
        string appealReason;        // Reason for appeal
        uint64 createdAt;           // Appeal timestamp
        Types.EngagementStatus status;   // Appeal status
        address[] jurors;          // Appeal juror panel
        mapping(address => bool) votes; // Appeal juror votes
        uint32 approvalsCount;     // Appeal approvals
        uint32 rejectionsCount;    // Appeal rejections
        bool resolved;             // Appeal resolved
        mapping(address => bool) hasVoted; // Whether an appeal juror has voted
        uint64 seedBlock;          // Block whose hash seeds the appeal panel draw
        uint64 deadline;           // Appeal voting deadline (set when the panel is drawn)
    }

    /// @notice Core contracts
    ValuableActionRegistry public immutable actionRegistry;
    address public verifierManager;
    address public valuableActionSBT;
    address public membershipToken;
    uint256 public immutable communityId;

    /// @notice State variables
    uint256 public lastEngagementId;
    uint256 public lastAppealId;

    /// @notice Mappings
    mapping(uint256 => Engagement) public engagements;
    mapping(uint256 => Appeal) public appeals;
    mapping(address => mapping(uint256 => uint64)) public participantCooldowns; // participant => typeId => nextAllowedTime
    mapping(address => mapping(uint256 => uint256)) public activeEngagementCounts; // participant => typeId => active pending count
    mapping(uint256 => uint256[]) public engagementsByParticipant; // participant address hash => engagement IDs
    mapping(uint256 => uint256[]) public pendingEngagements; // typeId => pending engagement IDs
    mapping(uint256 => uint64) public jurySeedBlock; // engagementId => block whose hash seeds the jury draw
    mapping(uint256 => uint256) public engagementSbtId; // engagementId => minted engagement SBT (0 when none)
    mapping(address => uint32) public nonParticipationCount; // juror => expired engagements where they never voted
    mapping(uint256 => uint64) public resolvedAt; // engagementId => timestamp of the first resolution
    mapping(uint256 => uint256) public appealOf; // engagementId => appealId (one appeal per engagement)

    /// @notice ValuableAction governance designated as "verify engagements" (0 = feature off) (SHI-297)
    uint256 public verificationAction;
    /// @notice engagementId => juror => verification credit already claimed
    mapping(uint256 => mapping(address => bool)) public verificationClaimed;
    /// @notice engagementId => the final-outcome fraud report already ran
    mapping(uint256 => bool) public verificationFinalized;
    /// @notice juror => engagements where they voted against the final outcome (signal for governance, no automatic sanction)
    mapping(address => uint32) public incorrectVoteCount;
    /// @notice Membership reward actually minted for an approved engagement (0 when skipped over cap)
    mapping(uint256 => uint256) public mintedMembershipReward;
    /// @notice Verification credits claimed per juror per epoch (SHI-297 S9)
    mapping(address => mapping(uint256 => uint256)) public verificationCreditsInEpoch;
    uint256 public constant VERIFICATION_EPOCH = 30 days;
    uint256 internal constant DEFAULT_CREDITS_PER_EPOCH = 10;
    /// @dev Offenders whose reportFraud call failed, keyed by VerifierManager selection id; retried by anyone
    struct PendingReport { uint256 engagementId; address[] offenders; }
    mapping(uint256 => PendingReport) internal pendingReports;

    /// @notice Window after a rejection during which the participant may appeal (SHI-131)
    uint64 public constant APPEAL_WINDOW = 7 days;
    /// @dev Appeal panels are tracked in VerifierManager under APPEAL_SELECTION_BASE + appealId so they never
    ///      collide with engagement ids
    uint256 internal constant APPEAL_SELECTION_BASE = 1 << 128;

    /// @notice Blocks between submission and the block whose hash seeds the jury draw
    uint64 public constant JUROR_SEED_DELAY = 2;
    /// @notice Number of recent blocks for which blockhash() is available
    uint64 public constant BLOCKHASH_WINDOW = 256;

    /// @notice Events for engagement lifecycle
    /// @notice The membership token reward could not be minted (holdings cap); the engagement still resolves
    event MembershipRewardSkipped(uint256 indexed engagementId, address indexed participant, uint256 amount);

    event VerificationFinalized(uint256 indexed engagementId, Types.EngagementStatus finalStatus);
    event VerificationActionSet(uint256 indexed oldActionId, uint256 indexed newActionId);
    event VerificationCreditClaimed(uint256 indexed engagementId, address indexed juror, uint256 indexed actionId, uint256 sbtTokenId);

    event EngagementSubmitted(uint256 indexed engagementId, uint256 indexed typeId, address indexed participant, string evidenceCID);
    event JurySeedCommitted(uint256 indexed engagementId, uint64 seedBlock);
    event JurorsAssigned(uint256 indexed engagementId, address[] jurors);
    event JurorsNonParticipation(uint256 indexed engagementId, address[] jurors);
    event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
    event EngagementResolved(
        uint256 indexed engagementId,
        Types.EngagementStatus status,
        uint32 finalApprovals,
        uint32 finalRejections
    );
    event EngagementRevoked(uint256 indexed engagementId, address indexed revoker);
    event EngagementRevocationEffects(
        uint256 indexed engagementId,
        address indexed participant,
        uint256 sbtTokenId,
        bool sbtClosed,
        uint256 membershipRewardIssued
    );
    event AppealSubmitted(uint256 indexed appealId, uint256 indexed engagementId, address indexed appellant, string reason);
    event AppealResolved(uint256 indexed appealId, Types.EngagementStatus status);
    event AppealJurorsAssigned(uint256 indexed appealId, uint256 indexed engagementId, address[] jurors);
    event AppealVoted(uint256 indexed appealId, address indexed juror, bool approve);
    event CooldownUpdated(address indexed participant, uint256 indexed typeId, uint64 nextAllowed);
    event FraudReportOutcome(
        uint256 indexed engagementId,
        uint256 indexed communityId,
        address[] offenders,
        bool success,
        string evidenceCID
    );

    modifier onlyAssignedJuror(uint256 engagementId) {
        bool isAssigned = false;
        for (uint i = 0; i < engagements[engagementId].jurors.length; i++) {
            if (engagements[engagementId].jurors[i] == msg.sender) {
                isAssigned = true;
                break;
            }
        }
        if (!isAssigned) revert Errors.NotAuthorized(msg.sender);
        _;
    }

    /// @notice Constructor
    /// @param manager AccessManager authority contract
    /// @param _actionRegistry ValuableActionRegistry contract address  
    /// @param _verifierManager VerifierManager contract address
    /// @param _valuableActionSBT ValuableActionSBT contract address
    /// @param _membershipToken MembershipToken contract address for minting rewards
    /// @param _communityId Community identifier for this engagements contract instance
    constructor(
        address manager,
        address _actionRegistry,
        address _verifierManager,
        address _valuableActionSBT,
        address _membershipToken,
        uint256 _communityId
    ) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_actionRegistry == address(0)) revert Errors.ZeroAddress();
        if (_verifierManager == address(0)) revert Errors.ZeroAddress();
        if (_valuableActionSBT == address(0)) revert Errors.ZeroAddress();
        if (_membershipToken == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");

        actionRegistry = ValuableActionRegistry(_actionRegistry);
        verifierManager = _verifierManager;
        valuableActionSBT = _valuableActionSBT;
        membershipToken = _membershipToken;
        communityId = _communityId;
    }

    /// @notice Submit a one-shot engagement for verification
    /// @param typeId Action type ID from registry
    /// @param evidenceCID IPFS hash of work evidence
    /// @return engagementId The created engagement ID
    function submit(uint256 typeId, string calldata evidenceCID) external returns (uint256 engagementId) {
        if (bytes(evidenceCID).length == 0) revert Errors.InvalidInput("Evidence CID cannot be empty");
        
        // Check action type exists and is active
        Types.ValuableAction memory action = actionRegistry.getValuableAction(typeId);
        if (!actionRegistry.isValuableActionActive(typeId)) {
            revert Errors.InvalidInput("Action type is not active");
        }
        if (actionRegistry.communityByActionId(typeId) != communityId) {
            revert Errors.InvalidInput("Action type community mismatch");
        }
        
        // Check cooldown period
        uint64 nextAllowed = participantCooldowns[msg.sender][typeId];
        if (block.timestamp < nextAllowed) {
            revert Errors.InvalidInput("Participant is in cooldown period");
        }

        // Check max concurrent engagements for this action type
        uint256 currentConcurrent = activeEngagementCounts[msg.sender][typeId];
        if (currentConcurrent >= action.maxConcurrent) {
            revert Errors.InvalidInput("Too many concurrent engagements for this action type");
        }

        // Create engagement
        engagementId = ++lastEngagementId;
        Engagement storage engagement = engagements[engagementId];
        engagement.typeId = typeId;
        engagement.participant = msg.sender;
        engagement.evidenceCID = evidenceCID;
        engagement.status = Types.EngagementStatus.Pending;
        engagement.createdAt = uint64(block.timestamp);
        
        // Set verification deadline from ValuableActionRegistry
        engagement.verifyDeadline = uint64(block.timestamp + action.verifyWindow);

        // Juror selection is deferred (SHI-190): commit to a future block whose hash seeds the draw.
        if (verifierManager == address(0) || verifierManager.code.length == 0) {
            revert Errors.InvalidInput("VerifierManager unavailable");
        }
        uint64 seedBlock = uint64(block.number) + JUROR_SEED_DELAY;
        jurySeedBlock[engagementId] = seedBlock;
        emit JurySeedCommitted(engagementId, seedBlock);

        // Track pending engagements
        pendingEngagements[typeId].push(engagementId);
        engagementsByParticipant[uint256(uint160(msg.sender))].push(engagementId);
        activeEngagementCounts[msg.sender][typeId] = currentConcurrent + 1;

        emit EngagementSubmitted(engagementId, typeId, msg.sender, evidenceCID);
    }

    /// @notice Draw the jury for a pending engagement once its committed seed block has been mined
    /// @dev Permissionless. The seed is `blockhash(jurySeedBlock)`, a block that did not exist when the
    ///      participant submitted, so neither the participant nor the caller can steer or retry the draw.
    ///      If the seed block's hash is no longer available (> 256 blocks old) the commitment is re-armed.
    /// @param engagementId Engagement waiting for jurors
    function selectJurors(uint256 engagementId) external {
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.InvalidInput("Invalid engagement ID");

        Engagement storage engagement = engagements[engagementId];
        if (engagement.status != Types.EngagementStatus.Pending) revert Errors.InvalidInput("Engagement not pending");
        if (engagement.jurors.length != 0) revert Errors.InvalidInput("Jurors already assigned");

        uint64 seedBlock = jurySeedBlock[engagementId];
        if (block.number <= seedBlock) revert Errors.InvalidInput("Seed block not reached");

        if (block.number - seedBlock > BLOCKHASH_WINDOW) {
            uint64 newSeedBlock = uint64(block.number) + JUROR_SEED_DELAY;
            jurySeedBlock[engagementId] = newSeedBlock;
            emit JurySeedCommitted(engagementId, newSeedBlock);
            return;
        }

        Types.ValuableAction memory action = actionRegistry.getValuableAction(engagement.typeId);
        address[] memory selectedJurors = IVerifierManager(verifierManager).selectJurors(
            engagementId,
            action.panelSize,
            uint256(keccak256(abi.encode(blockhash(seedBlock), engagementId, communityId))),
            false, // Use community configuration for weighting
            engagement.participant // The participant can never sit on their own panel
        );

        if (selectedJurors.length < action.jurorsMin) {
            revert Errors.InvalidInput("Insufficient jurors selected");
        }

        engagement.jurors = selectedJurors;
        // The verification window starts when the jury exists, not while it was waiting for its seed.
        engagement.verifyDeadline = uint64(block.timestamp + action.verifyWindow);
        emit JurorsAssigned(engagementId, selectedJurors);
    }

    /// @notice Submit verification vote as assigned juror
    /// @param engagementId Engagement ID to vote on
    /// @param approve True to approve, false to reject
    function verify(uint256 engagementId, bool approve) external onlyAssignedJuror(engagementId) {
        Engagement storage engagement = engagements[engagementId];
        
        if (msg.sender == engagement.participant) revert Errors.NotAuthorized(msg.sender);
        if (engagement.resolved) revert Errors.InvalidInput("Engagement already resolved");
        if (block.timestamp > engagement.verifyDeadline) revert Errors.InvalidInput("Verification deadline passed");
        if (engagement.hasVoted[msg.sender]) revert Errors.InvalidInput("Juror already voted");

        // Record vote
        engagement.hasVoted[msg.sender] = true;
        engagement.votes[msg.sender] = approve;
        
        if (approve) {
            engagement.approvalsCount++;
        } else {
            engagement.rejectionsCount++;
        }

        emit EngagementVerified(engagementId, msg.sender, approve);

        // Check if we have enough votes to resolve using action-configured jurorsMin
        Types.ValuableAction memory action = actionRegistry.getValuableAction(engagement.typeId);
        uint32 requiredApprovals = action.jurorsMin;
        uint32 requiredRejections = uint32(engagement.jurors.length) - requiredApprovals + 1;

        if (engagement.approvalsCount >= requiredApprovals) {
            _resolveEngagement(engagementId, Types.EngagementStatus.Approved);
        } else if (engagement.rejectionsCount >= requiredRejections) {
            _resolveEngagement(engagementId, Types.EngagementStatus.Rejected);
        }
    }

    /// @notice Resolve a pending engagement that exceeded verification deadline
    /// @param engagementId Engagement ID to resolve
    function resolveExpired(uint256 engagementId) external {
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.InvalidInput("Invalid engagement ID");

        Engagement storage engagement = engagements[engagementId];
        if (engagement.resolved) revert Errors.InvalidInput("Engagement already resolved");
        if (engagement.status != Types.EngagementStatus.Pending) revert Errors.InvalidInput("Engagement not pending");
        if (block.timestamp <= engagement.verifyDeadline) revert Errors.InvalidInput("Verification deadline not reached");

        _recordNonParticipation(engagementId);
        _resolveEngagement(engagementId, Types.EngagementStatus.Rejected);
    }

    /// @notice Submit appeal for a rejected engagement (participant only, once, within APPEAL_WINDOW)
    /// @dev The appeal panel is drawn later by `selectAppealJurors`, seeded by a future block hash like the
    ///      original jury (SHI-190). The panel excludes the participant and every original juror.
    /// @param engagementId Original engagement ID
    /// @param reason Reason for appeal
    /// @return appealId Created appeal ID
    function submitAppeal(uint256 engagementId, string calldata reason) external returns (uint256 appealId) {
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.InvalidInput("Invalid engagement ID");
        
        Engagement storage engagement = engagements[engagementId];
        if (engagement.participant != msg.sender) revert Errors.NotAuthorized(msg.sender);
        if (engagement.status != Types.EngagementStatus.Rejected) revert Errors.InvalidInput("Can only appeal rejected engagements");
        if (bytes(reason).length == 0) revert Errors.InvalidInput("Appeal reason cannot be empty");
        if (appealOf[engagementId] != 0) revert Errors.InvalidInput("Engagement already appealed");
        if (block.timestamp > resolvedAt[engagementId] + APPEAL_WINDOW) revert Errors.InvalidInput("Appeal window closed");

        appealId = ++lastAppealId;
        appealOf[engagementId] = appealId;
        Appeal storage appeal = appeals[appealId];
        appeal.engagementId = engagementId;
        appeal.appellant = msg.sender;
        appeal.appealReason = reason;
        appeal.createdAt = uint64(block.timestamp);
        appeal.status = Types.EngagementStatus.Pending;
        appeal.seedBlock = uint64(block.number) + JUROR_SEED_DELAY;

        emit AppealSubmitted(appealId, engagementId, msg.sender, reason);
    }

    /// @notice Draw the appeal panel once the committed seed block has been mined (permissionless)
    /// @dev Same re-arm behaviour as `selectJurors`. Panel size and quorum come from the action type.
    function selectAppealJurors(uint256 appealId) external {
        if (appealId == 0 || appealId > lastAppealId) revert Errors.InvalidInput("Invalid appeal ID");
        Appeal storage appeal = appeals[appealId];
        if (appeal.resolved) revert Errors.InvalidInput("Appeal already resolved");
        if (appeal.jurors.length != 0) revert Errors.InvalidInput("Jurors already assigned");
        if (block.number <= appeal.seedBlock) revert Errors.InvalidInput("Seed block not reached");

        if (block.number - appeal.seedBlock > BLOCKHASH_WINDOW) {
            appeal.seedBlock = uint64(block.number) + JUROR_SEED_DELAY;
            return;
        }

        Engagement storage engagement = engagements[appeal.engagementId];
        Types.ValuableAction memory action = actionRegistry.getValuableAction(engagement.typeId);

        address[] memory excluded = new address[](engagement.jurors.length + 1);
        for (uint256 i = 0; i < engagement.jurors.length; i++) excluded[i] = engagement.jurors[i];
        excluded[engagement.jurors.length] = engagement.participant;

        address[] memory selected = IVerifierManager(verifierManager).selectJurorsExcluding(
            APPEAL_SELECTION_BASE + appealId,
            action.panelSize,
            uint256(keccak256(abi.encode(blockhash(appeal.seedBlock), appealId, communityId))),
            false,
            excluded
        );
        if (selected.length < action.jurorsMin) revert Errors.InvalidInput("Insufficient jurors selected");

        appeal.jurors = selected;
        appeal.deadline = uint64(block.timestamp + action.verifyWindow);
        emit AppealJurorsAssigned(appealId, appeal.engagementId, selected);
    }

    /// @notice Vote on an appeal as an assigned appeal juror
    function voteAppeal(uint256 appealId, bool approve) external {
        if (appealId == 0 || appealId > lastAppealId) revert Errors.InvalidInput("Invalid appeal ID");
        Appeal storage appeal = appeals[appealId];
        if (appeal.resolved) revert Errors.InvalidInput("Appeal already resolved");

        bool isAssigned = false;
        for (uint256 i = 0; i < appeal.jurors.length; i++) {
            if (appeal.jurors[i] == msg.sender) {
                isAssigned = true;
                break;
            }
        }
        if (!isAssigned) revert Errors.NotAuthorized(msg.sender);
        if (block.timestamp > appeal.deadline) revert Errors.InvalidInput("Appeal deadline passed");
        if (appeal.hasVoted[msg.sender]) revert Errors.InvalidInput("Juror already voted");

        appeal.hasVoted[msg.sender] = true;
        appeal.votes[msg.sender] = approve;
        if (approve) appeal.approvalsCount++;
        else appeal.rejectionsCount++;
        emit AppealVoted(appealId, msg.sender, approve);

        uint32 required = actionRegistry.getValuableAction(engagements[appeal.engagementId].typeId).jurorsMin;
        uint32 requiredRejections = uint32(appeal.jurors.length) - required + 1;
        if (appeal.approvalsCount >= required) {
            _resolveAppeal(appealId, Types.EngagementStatus.Approved);
        } else if (appeal.rejectionsCount >= requiredRejections) {
            _resolveAppeal(appealId, Types.EngagementStatus.Rejected);
        }
    }

    /// @notice Designate the ValuableAction that credits jurors for verifying engagements (0 disables).
    function setVerificationAction(uint256 actionId) external restricted {
        if (actionId != 0) {
            if (!actionRegistry.isValuableActionActive(actionId)) {
                revert Errors.InvalidInput("Verification action not active");
            }
            Types.ActionCategory category = actionRegistry.getValuableAction(actionId).category;
            if (_mapCategoryToSubtype(category) != Types.EngagementSubtype.WORK) {
                revert Errors.InvalidInput("Verification action must be work");
            }
        }
        uint256 old = verificationAction;
        verificationAction = actionId;
        emit VerificationActionSet(old, actionId);
    }

    /// @notice True once the engagement outcome can no longer change (appeal window over or appeal resolved).
    function isFinal(uint256 engagementId) public view returns (bool) {
        Engagement storage engagement = engagements[engagementId];
        if (!engagement.resolved) return false;
        if (engagement.status != Types.EngagementStatus.Rejected) return true;
        uint256 appealId = appealOf[engagementId];
        if (appealId != 0) return appeals[appealId].resolved;
        return block.timestamp > uint256(resolvedAt[engagementId]) + APPEAL_WINDOW;
    }

    /// @notice A juror whose vote matches the FINAL outcome claims one verification credit (WORK SBT plus the
    ///         action's membership reward). Credits are recognition; paying verifiers is done with a position.
    function claimVerificationCredit(uint256 engagementId) external {
        uint256 actionId = verificationAction;
        if (actionId == 0) revert Errors.InvalidInput("Verification credits disabled");
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.InvalidInput("Invalid engagement ID");
        if (!isFinal(engagementId)) revert Errors.InvalidInput("Outcome not final");
        if (verificationClaimed[engagementId][msg.sender]) revert Errors.InvalidInput("Already claimed");

        Engagement storage engagement = engagements[engagementId];
        bool finalApprove = engagement.status != Types.EngagementStatus.Rejected;

        bool listed;
        bool matched;
        for (uint256 i = 0; i < engagement.jurors.length; i++) {
            if (engagement.jurors[i] == msg.sender) {
                listed = true;
                matched = engagement.hasVoted[msg.sender] && engagement.votes[msg.sender] == finalApprove;
                break;
            }
        }
        uint256 appealId = appealOf[engagementId];
        if (!listed && appealId != 0) {
            Appeal storage appeal = appeals[appealId];
            for (uint256 i = 0; i < appeal.jurors.length; i++) {
                if (appeal.jurors[i] == msg.sender) {
                    listed = true;
                    matched = appeal.hasVoted[msg.sender] && appeal.votes[msg.sender] == finalApprove;
                    break;
                }
            }
        }
        if (!listed) revert Errors.NotAuthorized(msg.sender);
        if (!matched) revert Errors.InvalidInput("No matching vote");

        verificationClaimed[engagementId][msg.sender] = true;

        // Per-epoch cap on credits per juror, from the community's MAX_PANELS_PER_EPOCH (fail-safe default when unset)
        uint256 limit = MembershipTokenERC20Votes(membershipToken).paramController().getUint256(communityId, keccak256("MAX_PANELS_PER_EPOCH"));
        if (limit == 0) limit = DEFAULT_CREDITS_PER_EPOCH;
        if (++verificationCreditsInEpoch[msg.sender][block.timestamp / VERIFICATION_EPOCH] > limit) {
            revert Errors.InvalidInput("Verification credit limit reached");
        }

        Types.ValuableAction memory action = actionRegistry.getValuableAction(actionId);
        if (membershipToken != address(0) && action.membershipTokenReward > 0) {
            try MembershipTokenERC20Votes(membershipToken).mint(
                msg.sender,
                action.membershipTokenReward,
                string(abi.encodePacked("Verification credit - Engagement #", _uint2str(engagementId)))
            ) {} catch {
                emit MembershipRewardSkipped(engagementId, msg.sender, action.membershipTokenReward);
            }
        }

        uint256 sbtTokenId;
        if (valuableActionSBT != address(0)) {
            bytes memory metadata = abi.encodePacked(
                "{\"type\":\"verification\",\"engagement\":", _uint2str(engagementId), ",\"valuableAction\":", _uint2str(actionId), "}"
            );
            sbtTokenId = actionRegistry.issueVerifiedEngagement(
                msg.sender, Types.EngagementSubtype.WORK, bytes32(actionId), metadata
            );
        }
        emit VerificationCreditClaimed(engagementId, msg.sender, actionId, sbtTokenId);
    }

    /// @notice Close an appeal whose voting deadline passed without quorum; the rejection stands (final)
    function resolveExpiredAppeal(uint256 appealId) external {
        if (appealId == 0 || appealId > lastAppealId) revert Errors.InvalidInput("Invalid appeal ID");
        Appeal storage appeal = appeals[appealId];
        if (appeal.resolved) revert Errors.InvalidInput("Appeal already resolved");
        if (appeal.jurors.length == 0) revert Errors.InvalidInput("Appeal panel not drawn");
        if (block.timestamp <= appeal.deadline) revert Errors.InvalidInput("Appeal deadline not reached");
        _resolveAppeal(appealId, Types.EngagementStatus.Rejected);
    }

    /// @notice Get appeal details
    function getAppeal(uint256 appealId) external view returns (
        uint256 engagementId,
        address appellant,
        string memory appealReason,
        Types.EngagementStatus status,
        uint64 createdAt,
        uint64 deadline,
        address[] memory jurors,
        uint32 approvalsCount,
        uint32 rejectionsCount,
        bool resolved
    ) {
        if (appealId == 0 || appealId > lastAppealId) revert Errors.InvalidInput("Invalid appeal ID");
        Appeal storage a = appeals[appealId];
        return (a.engagementId, a.appellant, a.appealReason, a.status, a.createdAt, a.deadline, a.jurors,
            a.approvalsCount, a.rejectionsCount, a.resolved);
    }

    function _resolveAppeal(uint256 appealId, Types.EngagementStatus outcome) internal {
        Appeal storage appeal = appeals[appealId];
        appeal.resolved = true;
        appeal.status = outcome;

        if (outcome == Types.EngagementStatus.Approved) {
            Engagement storage engagement = engagements[appeal.engagementId];
            engagement.status = Types.EngagementStatus.Approved;
            _applyApprovalEffects(appeal.engagementId);
            emit EngagementResolved(appeal.engagementId, Types.EngagementStatus.Approved, engagement.approvalsCount, engagement.rejectionsCount);
        }
        emit AppealResolved(appealId, outcome);
    }

    /// @notice Revoke an approved engagement (governance only, for revocable action types)
    /// @dev Defined side effects (SHI-54):
    ///      - status becomes Revoked (terminal; the engagement stays resolved);
    ///      - the typed engagement SBT stays soulbound but is closed (`endedAt` stamped) so consumers can
    ///        tell it no longer counts; if closing fails the revocation still succeeds and `sbtClosed` is false;
    ///      - the cooldown set at approval is kept, so a revoked engagement cannot be farmed again immediately;
    ///      - membership tokens already minted are NOT clawed back automatically (they may be delegated or
    ///        spent); `EngagementRevocationEffects` reports the amount so governance can decide a separate
    ///        `emergencyBurn`;
    ///      - active-engagement counters were released at approval and are untouched.
    /// @param engagementId Engagement to revoke
    function revoke(uint256 engagementId) external restricted {
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.InvalidInput("Invalid engagement ID");

        Engagement storage engagement = engagements[engagementId];
        if (!engagement.resolved || engagement.status != Types.EngagementStatus.Approved) {
            revert Errors.InvalidInput("Only approved engagements can be revoked");
        }
        Types.ValuableAction memory action = actionRegistry.getValuableAction(engagement.typeId);
        if (!action.revocable) revert Errors.InvalidInput("Action type is not revocable");

        engagement.status = Types.EngagementStatus.Revoked;

        uint256 tokenId = engagementSbtId[engagementId];
        bool sbtClosed = false;
        // The SBT that issuance used (the registry's) is the one that holds this token
        address sbt = address(actionRegistry.valuableActionSBT());
        if (tokenId != 0 && sbt != address(0)) {
            try IValuableActionSBT(sbt).setEndedAt(tokenId, uint64(block.timestamp)) {
                sbtClosed = true;
            } catch {
                sbtClosed = false;
            }
        }

        emit EngagementRevoked(engagementId, msg.sender);
        emit EngagementRevocationEffects(engagementId, engagement.participant, tokenId, sbtClosed, mintedMembershipReward[engagementId]);
    }

    /// @notice Internal function to resolve engagement
    /// @param engagementId Engagement to resolve
    /// @param status Final status
    function _resolveEngagement(uint256 engagementId, Types.EngagementStatus status) internal {
        Engagement storage engagement = engagements[engagementId];
        engagement.status = status;
        engagement.resolved = true;

        resolvedAt[engagementId] = uint64(block.timestamp);
        if (status == Types.EngagementStatus.Approved) {
            _applyApprovalEffects(engagementId);
        }

        // Remove from pending engagements
        _removePendingEngagement(engagement.typeId, engagementId);
        uint256 currentActiveCount = activeEngagementCounts[engagement.participant][engagement.typeId];
        if (currentActiveCount > 0) {
            activeEngagementCounts[engagement.participant][engagement.typeId] = currentActiveCount - 1;
        }

        emit EngagementResolved(engagementId, status, engagement.approvalsCount, engagement.rejectionsCount);
    }

    /// @dev Cooldown, membership reward and typed SBT for an approved engagement; shared by the normal
    ///      approval path and by a successful appeal
    function _applyApprovalEffects(uint256 engagementId) internal {
        Engagement storage engagement = engagements[engagementId];
        // Get ValuableAction data for rewards and cooldown
        Types.ValuableAction memory valuableAction = actionRegistry.getValuableAction(engagement.typeId);
        
        // Set cooldown for participant based on action configuration
        if (valuableAction.cooldownPeriod > 0) {
            participantCooldowns[engagement.participant][engagement.typeId] = uint64(block.timestamp + valuableAction.cooldownPeriod);
        }
        
        // Mint MembershipTokens for governance participation
        if (membershipToken != address(0) && valuableAction.membershipTokenReward > 0) {
            string memory reason = string(abi.encodePacked(
                "ValuableAction #", 
                _uint2str(engagement.typeId), 
                " completion - Engagement #", 
                _uint2str(engagementId)
            ));
            
            // The holdings cap can reject the mint; never brick resolution because of it (SHI-285 S15).
            try MembershipTokenERC20Votes(membershipToken).mint(
                engagement.participant,
                valuableAction.membershipTokenReward,
                reason
            ) {
                mintedMembershipReward[engagementId] = valuableAction.membershipTokenReward;
            } catch {
                emit MembershipRewardSkipped(engagementId, engagement.participant, valuableAction.membershipTokenReward);
            }
        }
        
        // Mint typed engagement SBT
        if (valuableActionSBT != address(0)) {
            uint256 participantPoints = valuableAction.membershipTokenReward > 0 
                ? valuableAction.membershipTokenReward 
                : 10; // Default 10 points

            bytes memory metadata = abi.encodePacked(
                "{\"type\":\"engagement\",\"id\":", 
                _uint2str(engagementId),
                ",\"valuableAction\":", 
                _uint2str(engagement.typeId),
                ",\"points\":", 
                _uint2str(participantPoints),
                ",\"timestamp\":", 
                _uint2str(block.timestamp),
                "}"
            );

            engagementSbtId[engagementId] = actionRegistry.issueVerifiedEngagement(
                engagement.participant,
                _mapCategoryToSubtype(valuableAction.category),
                bytes32(engagement.typeId),
                metadata
            );
        }
        
        emit CooldownUpdated(engagement.participant, engagement.typeId, participantCooldowns[engagement.participant][engagement.typeId]);
    }

    /// @dev Jurors who never voted by the deadline are recorded (count + event) for governance review.
    ///      Partial approvals at expiry do not change the outcome: without quorum the engagement is Rejected
    ///      and the participant may appeal. Incorrect voting is handled separately by fraud reports.
    function _recordNonParticipation(uint256 engagementId) internal {
        Engagement storage engagement = engagements[engagementId];
        uint256 total = engagement.jurors.length;
        if (total == 0) return;

        address[] memory silent = new address[](total);
        uint256 count = 0;
        for (uint256 i = 0; i < total; i++) {
            address juror = engagement.jurors[i];
            if (engagement.hasVoted[juror]) continue;
            silent[count++] = juror;
            nonParticipationCount[juror]++;
        }
        if (count == 0) return;

        assembly ("memory-safe") {
            mstore(silent, count)
        }
        emit JurorsNonParticipation(engagementId, silent);
    }

    /// @notice Report jurors who voted against the FINAL outcome (first panel and appeal panel) once it is final.
    /// @dev Permissionless. Replaces the first-resolution report: an appeal can overturn that provisional
    ///      outcome and a juror who was right must not be reported. Informational only: governance decides any
    ///      sanction (no staking, no automatic slashing).
    function finalizeVerification(uint256 engagementId) external {
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.InvalidInput("Invalid engagement ID");
        if (!isFinal(engagementId)) revert Errors.InvalidInput("Outcome not final");
        if (verificationFinalized[engagementId]) revert Errors.InvalidInput("Already finalized");
        verificationFinalized[engagementId] = true;

        Engagement storage engagement = engagements[engagementId];
        bool finalApprove = engagement.status != Types.EngagementStatus.Rejected;

        // A rejection that no panel reached by quorum (deadline expiry) proves nobody wrong: partial approvals
        // at expiry are not offences. Report only against a quorum-backed outcome.
        if (!finalApprove && !_rejectedByQuorum(engagementId)) {
            emit VerificationFinalized(engagementId, engagement.status);
            return;
        }

        address[] memory offenders = new address[](engagement.jurors.length);
        uint256 count;
        for (uint256 i = 0; i < engagement.jurors.length; i++) {
            address juror = engagement.jurors[i];
            if (engagement.hasVoted[juror] && engagement.votes[juror] != finalApprove) {
                offenders[count++] = juror;
            }
        }
        _reportOffenders(engagementId, engagementId, offenders, count);

        uint256 appealId = appealOf[engagementId];
        if (appealId != 0) {
            Appeal storage appeal = appeals[appealId];
            address[] memory appealOffenders = new address[](appeal.jurors.length);
            count = 0;
            for (uint256 i = 0; i < appeal.jurors.length; i++) {
                address juror = appeal.jurors[i];
                if (appeal.hasVoted[juror] && appeal.votes[juror] != finalApprove) {
                    appealOffenders[count++] = juror;
                }
            }
            // Appeal panels are tracked in VerifierManager under APPEAL_SELECTION_BASE + appealId
            _reportOffenders(APPEAL_SELECTION_BASE + appealId, engagementId, appealOffenders, count);
        }

        emit VerificationFinalized(engagementId, engagement.status);
    }

    /// @dev True when the first panel or the appeal panel rejected by reaching the rejection quorum.
    function _rejectedByQuorum(uint256 engagementId) internal view returns (bool) {
        Engagement storage engagement = engagements[engagementId];
        uint32 required = actionRegistry.getValuableAction(engagement.typeId).jurorsMin;
        if (engagement.rejectionsCount >= uint32(engagement.jurors.length) - required + 1) return true;
        uint256 appealId = appealOf[engagementId];
        if (appealId == 0) return false;
        Appeal storage appeal = appeals[appealId];
        return appeal.rejectionsCount >= uint32(appeal.jurors.length) - required + 1;
    }

    /// @notice Retry a reportFraud call that failed during finalizeVerification (permissionless, no recount)
    /// @param selectionId Engagement id (first panel) or APPEAL_SELECTION_BASE + appealId (appeal panel)
    function retryFraudReport(uint256 selectionId) external {
        PendingReport memory pending = pendingReports[selectionId];
        if (pending.offenders.length == 0) revert Errors.InvalidInput("No pending report");
        delete pendingReports[selectionId];
        string memory evidenceCID = string(abi.encodePacked("engagement-", _uint2str(pending.engagementId), "-incorrect-votes"));
        bool ok;
        try IVerifierManager(verifierManager).reportFraud(selectionId, pending.offenders, evidenceCID) {
            ok = true;
        } catch {
            pendingReports[selectionId] = pending;
        }
        emit FraudReportOutcome(pending.engagementId, communityId, pending.offenders, ok, evidenceCID);
    }

    function _reportOffenders(uint256 selectionId, uint256 engagementId, address[] memory all, uint256 count) internal {
        if (count == 0) return;
        address[] memory offenders = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            offenders[i] = all[i];
            incorrectVoteCount[all[i]]++;
        }

        string memory evidenceCID = string(abi.encodePacked("engagement-", _uint2str(engagementId), "-incorrect-votes"));
        bool reportSucceeded;
        if (verifierManager != address(0) && verifierManager.code.length > 0) {
            // A failing report never blocks finalization: governance can still act on the counter and events
            try IVerifierManager(verifierManager).reportFraud(selectionId, offenders, evidenceCID) {
                reportSucceeded = true;
            } catch {}
        }
        if (!reportSucceeded) pendingReports[selectionId] = PendingReport(engagementId, offenders);
        emit FraudReportOutcome(engagementId, communityId, offenders, reportSucceeded, evidenceCID);
    }

    /// @notice Remove engagement from pending list
    /// @param typeId Action type ID
    /// @param engagementId Engagement ID to remove
    function _removePendingEngagement(uint256 typeId, uint256 engagementId) internal {
        uint256[] storage pending = pendingEngagements[typeId];
        for (uint256 i = 0; i < pending.length; i++) {
            if (pending[i] == engagementId) {
                pending[i] = pending[pending.length - 1];
                pending.pop();
                break;
            }
        }
    }

    /// @notice Get engagement details
    /// @param engagementId Engagement ID
    /// @return typeId Action type ID
    /// @return participant Participant address
    /// @return evidenceCID Evidence IPFS hash
    /// @return status Engagement status
    /// @return createdAt Creation timestamp
    /// @return verifyDeadline Verification deadline
    /// @return jurors Assigned jurors
    /// @return approvalsCount Number of approvals
    /// @return rejectionsCount Number of rejections
    /// @return resolved Whether resolved
    // solhint-disable-next-line ordering
    function getEngagement(uint256 engagementId) external view returns (
        uint256 typeId,
        address participant,
        string memory evidenceCID,
        Types.EngagementStatus status,
        uint64 createdAt,
        uint64 verifyDeadline,
        address[] memory jurors,
        uint32 approvalsCount,
        uint32 rejectionsCount,
        bool resolved
    ) {
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.InvalidInput("Invalid engagement ID");
        
        Engagement storage engagement = engagements[engagementId];
        return (
            engagement.typeId,
            engagement.participant,
            engagement.evidenceCID,
            engagement.status,
            engagement.createdAt,
            engagement.verifyDeadline,
            engagement.jurors,
            engagement.approvalsCount,
            engagement.rejectionsCount,
            engagement.resolved
        );
    }

    /// @notice Get pending engagements for action type
    /// @param typeId Action type ID
    /// @return Array of pending engagement IDs
    function getPendingEngagements(uint256 typeId) external view returns (uint256[] memory) {
        return pendingEngagements[typeId];
    }

    /// @notice Get engagements by participant
    /// @param participant Participant address
    /// @return Array of engagement IDs for participant
    function getEngagementsByParticipant(address participant) external view returns (uint256[] memory) {
        return engagementsByParticipant[uint256(uint160(participant))];
    }

    /// @notice Check if juror has voted on engagement
    /// @param engagementId Engagement ID
    /// @param juror Juror address
    /// @return Whether juror has voted
    function hasJurorVoted(uint256 engagementId, address juror) external view returns (bool) {
        return engagements[engagementId].hasVoted[juror];
    }

    /// @notice A juror's first-instance vote (both false when they have not voted)
    function getJurorVote(uint256 engagementId, address juror) external view returns (bool voted, bool approve) {
        Engagement storage engagement = engagements[engagementId];
        return (engagement.hasVoted[juror], engagement.votes[juror]);
    }

    /// @notice A juror's appeal vote (both false when they have not voted)
    function getAppealJurorVote(uint256 appealId, address juror) external view returns (bool voted, bool approve) {
        Appeal storage appeal = appeals[appealId];
        return (appeal.hasVoted[juror], appeal.votes[juror]);
    }

    /// @notice Get participant cooldown info
    /// @param participant Participant address
    /// @param typeId Action type ID
    /// @return nextAllowed Next allowed submission time
    function getParticipantCooldown(address participant, uint256 typeId) external view returns (uint64 nextAllowed) {
        return participantCooldowns[participant][typeId];
    }

    /// @notice Update contract addresses (governance only)
    /// @dev actionRegistry and communityId are immutable and cannot be updated
    /// @param _verifierManager New VerifierManager address
    /// @param _valuableActionSBT New ValuableActionSBT address
    function updateContracts(
        address _verifierManager, 
        address _valuableActionSBT
    ) external restricted {
        if (_verifierManager != address(0)) verifierManager = _verifierManager;
        if (_valuableActionSBT != address(0)) valuableActionSBT = _valuableActionSBT;
    }

    /// @notice Get the community ID for this engagements contract
    /// @return The immutable community identifier
    function getCommunityId() external view returns (uint256) {
        return communityId;
    }

    /// @dev Count active engagements for a participant for a specific action type
    /// @param participant Participant address
    /// @param typeId Action type ID
    /// @return count Number of active engagements
    function _countActiveEngagements(address participant, uint256 typeId) internal view returns (uint256 count) {
        return activeEngagementCounts[participant][typeId];
    }

    /// @notice Get basic engagement info (excludes mappings)
    /// @param engagementId Engagement ID to get info for
    /// @return typeId Action type ID
    /// @return participant Participant address
    /// @return evidenceCID Evidence IPFS hash
    /// @return status Engagement status
    /// @return createdAt Creation timestamp
    /// @return verifyDeadline Verification deadline
    /// @return approvalsCount Number of approvals
    /// @return rejectionsCount Number of rejections
    function getEngagementInfo(uint256 engagementId) external view returns (
        uint256 typeId,
        address participant,
        string memory evidenceCID,
        Types.EngagementStatus status,
        uint64 createdAt,
        uint64 verifyDeadline,
        uint32 approvalsCount,
        uint32 rejectionsCount
    ) {
        Engagement storage engagement = engagements[engagementId];
        return (
            engagement.typeId,
            engagement.participant,
            engagement.evidenceCID,
            engagement.status,
            engagement.createdAt,
            engagement.verifyDeadline,
            engagement.approvalsCount,
            engagement.rejectionsCount
        );
    }

    /// @notice Get jurors assigned to an engagement
    /// @param engagementId Engagement ID
    /// @return jurors Array of juror addresses
    function getEngagementJurors(uint256 engagementId) external view returns (address[] memory jurors) {
        return engagements[engagementId].jurors;
    }

    /// @dev Map action category to engagement subtype for SBT issuance
    function _mapCategoryToSubtype(Types.ActionCategory category) internal pure returns (Types.EngagementSubtype) {
        if (category == Types.ActionCategory.CREDENTIAL) return Types.EngagementSubtype.CREDENTIAL;
        return Types.EngagementSubtype.WORK;
    }

    /// @dev Convert uint to string for metadata generation
    function _uint2str(uint256 _i) internal pure returns (string memory) {
        if (_i == 0) {
            return "0";
        }
        uint256 j = _i;
        uint256 len;
        while (j != 0) {
            len++;
            j /= 10;
        }
        bytes memory bstr = new bytes(len);
        uint256 k = len;
        while (_i != 0) {
            k = k - 1;
            uint8 temp = (48 + uint8(_i - _i / 10 * 10));
            bytes1 b1 = bytes1(temp);
            bstr[k] = b1;
            _i /= 10;
        }
        return string(bstr);
    }
}
