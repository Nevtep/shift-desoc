// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {IVerifierManager} from "contracts/core/interfaces/IVerifierManager.sol";
import {MembershipTokenERC20Votes} from "../tokens/MembershipTokenERC20Votes.sol";
import {ValuableActionRegistry} from "./ValuableActionRegistry.sol";
import {IJuryRandomness, IJuryAssigner} from "./interfaces/IJuryRandomness.sol";

/// @title Engagements
/// @notice Handles one-shot engagement submissions and M-of-N verification with juror panels
/// @dev Integrates with ValuableActionRegistry for verification parameters and VerifierManager for juror selection.
///      Submitting work or an appeal freezes everything that decides its jury and requests a random number, paid by
///      the sender in the network's native currency; the answer assigns the jury (SHI-348).
contract Engagements is IJuryAssigner, AccessManaged, ReentrancyGuard {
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
        uint32 approvalsRequired;   // Quorum of the jury, fixed on submission; later action updates do not change it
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
        uint32 verifyWindow;       // Time to vote, fixed on submission
        uint64 deadline;           // Appeal voting deadline (set when the panel is drawn)
        uint32 approvalsRequired;  // Quorum of the jury, fixed on submission; later action updates do not change it
    }

    /// @notice Core contracts
    ValuableActionRegistry public immutable actionRegistry;
    address public verifierManager;
    address public valuableActionSBT;
    address public membershipToken;
    IJuryRandomness public juryRandomness;
    uint256 public immutable communityId;

    /// @notice State variables
    uint256 public lastEngagementId;
    uint256 public lastAppealId;

    /// @notice Mappings
    mapping(uint256 => Engagement) public engagements;
    mapping(uint256 => Appeal) public appeals;
    mapping(address => mapping(uint256 => uint64)) public participantCooldowns; // participant => typeId => nextAllowedTime
    mapping(address => mapping(uint256 => uint256)) public activeEngagementCounts; // participant => typeId => active pending count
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
    /// @dev The registry sets rewards in whole tokens and the MembershipToken has 18 decimals (SHI-356)
    uint256 internal constant WHOLE_TOKEN = 1 ether;
    /// @notice Membership reward actually minted for an approved engagement, with 18 decimals (0 when skipped over cap)
    mapping(uint256 => uint256) public mintedMembershipReward;
    /// @notice Verification credits claimed per juror per epoch (SHI-297 S9)
    mapping(address => mapping(uint256 => uint256)) public verificationCreditsInEpoch;
    uint256 public constant VERIFICATION_EPOCH = 30 days;
    uint256 internal constant DEFAULT_CREDITS_PER_EPOCH = 10;
    /// @dev Offenders whose reportFraud call failed, keyed by VerifierManager selection id; retried by anyone
    struct PendingReport { uint256 engagementId; address[] offenders; }
    mapping(uint256 => PendingReport) internal pendingReports;

    /// @notice Window after a rejection during which the participant may appeal (SHI-131), and time an appeal
    ///         waits for its panel to be drawn before anyone can close it (SHI-346)
    uint64 public constant APPEAL_WINDOW = 7 days;
    /// @dev Appeal panels are tracked in VerifierManager under APPEAL_SELECTION_BASE + appealId so they never
    ///      collide with engagement ids
    uint256 internal constant APPEAL_SELECTION_BASE = 1 << 128;

    error InvalidCommunityId();
    error EmptyEvidence();
    error ActionNotActive();
    error ActionCommunityMismatch();
    error CooldownActive();
    error TooManyConcurrent();
    error VerifierManagerUnavailable();
    error JuryRandomnessUnavailable();
    error InsufficientPayment(uint256 required);
    error RefundFailed();
    error EngagementNotPending();
    error JurorsAlreadyAssigned();
    error InsufficientJurors();
    error EngagementAlreadyResolved();
    error VerificationDeadlinePassed();
    error JurorAlreadyVoted();
    error VerificationDeadlineNotReached();
    error NotRejected();
    error EmptyAppealReason();
    error AlreadyAppealed();
    error AppealWindowClosed();
    error AppealNotFound();
    error AppealAlreadyResolved();
    error AppealDeadlinePassed();
    error VerificationActionNotActive();
    error VerificationActionNotWork();
    error VerificationCreditsDisabled();
    error OutcomeNotFinal();
    error AlreadyClaimed();
    error NoMatchingVote();
    error CreditLimitReached();
    error AppealPanelNotDrawn();
    error AppealDeadlineNotReached();
    error AlreadyFinalized();
    error NoPendingReport();

    /// @notice The membership token reward could not be minted (holdings cap); the engagement still resolves
    /// @param amount What would have been minted, with 18 decimals
    event MembershipRewardSkipped(uint256 indexed engagementId, address indexed participant, uint256 amount);

    event VerificationFinalized(uint256 indexed engagementId, Types.EngagementStatus finalStatus);
    event VerificationActionSet(uint256 indexed oldActionId, uint256 indexed newActionId);
    event VerificationCreditClaimed(uint256 indexed engagementId, address indexed juror, uint256 indexed actionId, uint256 sbtTokenId);

    event EngagementSubmitted(uint256 indexed engagementId, uint256 indexed typeId, address indexed participant, string evidenceCID);
    /// @param appealId Appeal the jury is for (0 for the first jury of the engagement)
    /// @param requestId Id of the request in `randomness`
    /// @param price Paid by the sender, in the network's native currency
    event JuryRequested(
        uint256 indexed engagementId,
        uint256 indexed appealId,
        uint256 indexed requestId,
        address randomness,
        uint256 price
    );
    event JuryRandomnessSet(address indexed oldRandomness, address indexed newRandomness);
    event JurorsAssigned(uint256 indexed engagementId, address[] jurors);
    event JurorsNonParticipation(uint256 indexed engagementId, address[] jurors);
    event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
    event EngagementResolved(
        uint256 indexed engagementId,
        Types.EngagementStatus status,
        uint32 finalApprovals,
        uint32 finalRejections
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
        if (_communityId == 0) revert InvalidCommunityId();

        actionRegistry = ValuableActionRegistry(_actionRegistry);
        verifierManager = _verifierManager;
        valuableActionSBT = _valuableActionSBT;
        membershipToken = _membershipToken;
        communityId = _communityId;
    }

    /// @notice Submit a one-shot engagement for verification
    /// @dev Pays the random number of its jury: send at least `juryPrice` and the rest comes back in this transaction
    /// @param typeId Action type ID from registry
    /// @param evidenceCID IPFS hash of work evidence
    /// @return engagementId The created engagement ID
    function submit(uint256 typeId, string calldata evidenceCID)
        external
        payable
        nonReentrant
        returns (uint256 engagementId)
    {
        if (bytes(evidenceCID).length == 0) revert EmptyEvidence();
        
        // Check action type exists and is active
        Types.ValuableAction memory action = actionRegistry.getValuableAction(typeId);
        if (!actionRegistry.isValuableActionActive(typeId)) {
            revert ActionNotActive();
        }
        if (actionRegistry.communityByActionId(typeId) != communityId) {
            revert ActionCommunityMismatch();
        }
        
        // Check cooldown period
        uint64 nextAllowed = participantCooldowns[msg.sender][typeId];
        if (block.timestamp < nextAllowed) {
            revert CooldownActive();
        }

        // Check max concurrent engagements for this action type
        uint256 currentConcurrent = activeEngagementCounts[msg.sender][typeId];
        if (currentConcurrent >= action.maxConcurrent) {
            revert TooManyConcurrent();
        }

        // Create engagement
        engagementId = ++lastEngagementId;
        Engagement storage engagement = engagements[engagementId];
        engagement.typeId = typeId;
        engagement.participant = msg.sender;
        engagement.evidenceCID = evidenceCID;
        engagement.status = Types.EngagementStatus.Pending;
        engagement.createdAt = uint64(block.timestamp);
        
        // Until the jury is assigned, the window bounds the wait for it
        engagement.verifyDeadline = uint64(block.timestamp + action.verifyWindow);
        engagement.approvalsRequired = action.jurorsMin;

        // Track pending engagements
        activeEngagementCounts[msg.sender][typeId] = currentConcurrent + 1;

        emit EngagementSubmitted(engagementId, typeId, msg.sender, evidenceCID);

        address[] memory excluded = new address[](1);
        excluded[0] = msg.sender; // The participant can never sit on their own panel
        _requestJury(engagementId, 0, action.panelSize, excluded);
    }

    /// @dev Freezes the draw, requests its number at the exact price and returns the rest. It goes last: every effect
    ///      of the submission is already written when the sender receives the change.
    function _requestJury(uint256 engagementId, uint256 appealId, uint256 panelSize, address[] memory excluded)
        internal
    {
        if (verifierManager == address(0) || verifierManager.code.length == 0) {
            revert VerifierManagerUnavailable();
        }
        IJuryRandomness randomness = _juryRandomness();
        uint256 selectionId = appealId == 0 ? engagementId : APPEAL_SELECTION_BASE + appealId;
        uint256 candidates = IVerifierManager(verifierManager).freezeJury(selectionId, panelSize, excluded);

        uint256 callbackGas = juryCallbackGas(candidates, panelSize);
        uint256 price = randomness.price(callbackGas);
        if (msg.value < price) revert InsufficientPayment(price);
        uint256 requestId = randomness.request{value: price}(selectionId, callbackGas);
        emit JuryRequested(engagementId, appealId, requestId, address(randomness), price);

        if (msg.value > price) {
            (bool ok,) = msg.sender.call{value: msg.value - price}("");
            if (!ok) revert RefundFailed();
        }
    }

    function _juryRandomness() internal view returns (IJuryRandomness randomness) {
        randomness = juryRandomness;
        if (address(randomness) == address(0)) revert JuryRandomnessUnavailable();
    }

    /// @notice Gas the answer needs to assign a jury of `panelSize` drawn from `candidates` verifiers
    /// @dev The worst case measured with every slot cold, plus 10% (test/JuryCallbackGas.t.sol). With the 2,400,000
    ///      JuryRandomness accepts, panels of up to 7 can be drawn from the 767 verifiers VerifierManager stores;
    ///      panels of 9 from 664, of 15 from 319 and of 20 from 164. No panel above 27 fits.
    function juryCallbackGas(uint256 candidates, uint256 panelSize) public pure returns (uint256) {
        return 230_000 + 690 * candidates + 74_000 * panelSize + 175 * candidates * panelSize;
    }

    /// @notice What submitting work of this type, or appealing it, costs now at a given gas price
    /// @dev In the network's native currency. A transaction sent later can cost more: send a margin, it comes back
    function juryPrice(uint256 typeId, uint256 gasPrice) external view returns (uint256) {
        uint256 candidates = IVerifierManager(verifierManager).getEligibleVerifierCount();
        uint256 panelSize = actionRegistry.getValuableAction(typeId).panelSize;
        return _juryRandomness().quote(juryCallbackGas(candidates, panelSize), gasPrice);
    }

    /// @notice Assign the jury of an engagement or an appeal with its random number (JuryRandomness only)
    /// @dev Does nothing when the work or the appeal was closed before the answer
    /// @param selectionId Engagement id, or APPEAL_SELECTION_BASE + appealId
    function assignJury(uint256 selectionId, uint256 number) external restricted {
        if (selectionId > APPEAL_SELECTION_BASE) {
            _assignAppealJury(selectionId, number);
            return;
        }
        Engagement storage engagement = engagements[selectionId];
        if (engagement.resolved) return;
        if (engagement.jurors.length != 0) revert JurorsAlreadyAssigned();

        address[] memory selected = _drawJury(selectionId, number, engagement.approvalsRequired);
        engagement.jurors = selected;
        // The verification window starts when the jury exists, not while it was waiting for its number
        uint64 window = engagement.verifyDeadline - engagement.createdAt;
        engagement.verifyDeadline = uint64(block.timestamp) + window;
        emit JurorsAssigned(selectionId, selected);
    }

    function _assignAppealJury(uint256 selectionId, uint256 number) internal {
        uint256 appealId = selectionId - APPEAL_SELECTION_BASE;
        Appeal storage appeal = appeals[appealId];
        if (appeal.resolved) return;
        if (appeal.jurors.length != 0) revert JurorsAlreadyAssigned();

        address[] memory selected = _drawJury(selectionId, number, appeal.approvalsRequired);
        appeal.jurors = selected;
        appeal.deadline = uint64(block.timestamp) + appeal.verifyWindow;
        emit AppealJurorsAssigned(appealId, appeal.engagementId, selected);
    }

    function _drawJury(uint256 selectionId, uint256 number, uint256 approvalsRequired)
        internal
        returns (address[] memory selected)
    {
        selected = IVerifierManager(verifierManager).drawJury(selectionId, number);
        if (selected.length < approvalsRequired) revert InsufficientJurors();
    }

    /// @notice Submit verification vote as assigned juror
    /// @param engagementId Engagement ID to vote on
    /// @param approve True to approve, false to reject
    function verify(uint256 engagementId, bool approve) external onlyAssignedJuror(engagementId) {
        Engagement storage engagement = engagements[engagementId];
        
        if (msg.sender == engagement.participant) revert Errors.NotAuthorized(msg.sender);
        if (engagement.resolved) revert EngagementAlreadyResolved();
        if (block.timestamp > engagement.verifyDeadline) revert VerificationDeadlinePassed();
        if (engagement.hasVoted[msg.sender]) revert JurorAlreadyVoted();

        // Record vote
        engagement.hasVoted[msg.sender] = true;
        engagement.votes[msg.sender] = approve;
        
        if (approve) {
            engagement.approvalsCount++;
        } else {
            engagement.rejectionsCount++;
        }

        emit EngagementVerified(engagementId, msg.sender, approve);

        // Check if we have enough votes to resolve with the quorum of this panel
        uint32 requiredApprovals = engagement.approvalsRequired;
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
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.EngagementNotFound(engagementId);

        Engagement storage engagement = engagements[engagementId];
        if (engagement.resolved) revert EngagementAlreadyResolved();
        if (engagement.status != Types.EngagementStatus.Pending) revert EngagementNotPending();
        if (block.timestamp <= engagement.verifyDeadline) revert VerificationDeadlineNotReached();

        _recordNonParticipation(engagementId);
        _resolveEngagement(engagementId, Types.EngagementStatus.Rejected);
    }

    /// @notice Submit appeal for a rejected engagement (participant only, once, within APPEAL_WINDOW)
    /// @dev Pays the random number of its jury, like `submit`. The panel excludes the participant and every original
    ///      juror. Panel size, quorum and time to vote come from the action type now.
    /// @param engagementId Original engagement ID
    /// @param reason Reason for appeal
    /// @return appealId Created appeal ID
    function submitAppeal(uint256 engagementId, string calldata reason)
        external
        payable
        nonReentrant
        returns (uint256 appealId)
    {
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.EngagementNotFound(engagementId);
        
        Engagement storage engagement = engagements[engagementId];
        if (engagement.participant != msg.sender) revert Errors.NotAuthorized(msg.sender);
        if (engagement.status != Types.EngagementStatus.Rejected) revert NotRejected();
        if (bytes(reason).length == 0) revert EmptyAppealReason();
        if (appealOf[engagementId] != 0) revert AlreadyAppealed();
        if (block.timestamp > resolvedAt[engagementId] + APPEAL_WINDOW) revert AppealWindowClosed();

        appealId = ++lastAppealId;
        appealOf[engagementId] = appealId;
        Appeal storage appeal = appeals[appealId];
        appeal.engagementId = engagementId;
        appeal.appellant = msg.sender;
        appeal.appealReason = reason;
        appeal.createdAt = uint64(block.timestamp);
        appeal.status = Types.EngagementStatus.Pending;
        Types.ValuableAction memory action = actionRegistry.getValuableAction(engagement.typeId);
        appeal.verifyWindow = action.verifyWindow;
        appeal.approvalsRequired = action.jurorsMin;

        emit AppealSubmitted(appealId, engagementId, msg.sender, reason);

        uint256 jurorCount = engagement.jurors.length;
        address[] memory excluded = new address[](jurorCount + 1);
        for (uint256 i = 0; i < jurorCount; i++) excluded[i] = engagement.jurors[i];
        excluded[jurorCount] = msg.sender;
        _requestJury(engagementId, appealId, action.panelSize, excluded);
    }

    /// @notice Vote on an appeal as an assigned appeal juror
    function voteAppeal(uint256 appealId, bool approve) external {
        if (appealId == 0 || appealId > lastAppealId) revert AppealNotFound();
        Appeal storage appeal = appeals[appealId];
        if (appeal.resolved) revert AppealAlreadyResolved();

        bool isAssigned = false;
        for (uint256 i = 0; i < appeal.jurors.length; i++) {
            if (appeal.jurors[i] == msg.sender) {
                isAssigned = true;
                break;
            }
        }
        if (!isAssigned) revert Errors.NotAuthorized(msg.sender);
        if (block.timestamp > appeal.deadline) revert AppealDeadlinePassed();
        if (appeal.hasVoted[msg.sender]) revert JurorAlreadyVoted();

        appeal.hasVoted[msg.sender] = true;
        appeal.votes[msg.sender] = approve;
        if (approve) appeal.approvalsCount++;
        else appeal.rejectionsCount++;
        emit AppealVoted(appealId, msg.sender, approve);

        uint32 required = appeal.approvalsRequired;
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
                revert VerificationActionNotActive();
            }
            Types.ActionCategory category = actionRegistry.getValuableAction(actionId).category;
            if (_mapCategoryToSubtype(category) != Types.EngagementSubtype.WORK) {
                revert VerificationActionNotWork();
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
        if (actionId == 0) revert VerificationCreditsDisabled();
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.EngagementNotFound(engagementId);
        if (!isFinal(engagementId)) revert OutcomeNotFinal();
        if (verificationClaimed[engagementId][msg.sender]) revert AlreadyClaimed();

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
        if (!matched) revert NoMatchingVote();

        verificationClaimed[engagementId][msg.sender] = true;

        // Per-epoch cap on credits per juror, from the community's MAX_PANELS_PER_EPOCH (fail-safe default when unset)
        uint256 limit = MembershipTokenERC20Votes(membershipToken).paramController().getUint256(communityId, keccak256("MAX_PANELS_PER_EPOCH"));
        if (limit == 0) limit = DEFAULT_CREDITS_PER_EPOCH;
        if (++verificationCreditsInEpoch[msg.sender][block.timestamp / VERIFICATION_EPOCH] > limit) {
            revert CreditLimitReached();
        }

        Types.ValuableAction memory action = actionRegistry.getValuableAction(actionId);
        _mintReward(
            engagementId,
            msg.sender,
            action.membershipTokenReward,
            string(abi.encodePacked("Verification credit - Engagement #", _uint2str(engagementId)))
        );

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
    /// @dev Permissionless. An appeal whose panel was never drawn can be closed once APPEAL_WINDOW has passed since
    ///      it was submitted, so a community without enough verifiers does not keep the outcome open forever.
    function resolveExpiredAppeal(uint256 appealId) external {
        if (appealId == 0 || appealId > lastAppealId) revert AppealNotFound();
        Appeal storage appeal = appeals[appealId];
        if (appeal.resolved) revert AppealAlreadyResolved();
        if (appeal.jurors.length == 0) {
            if (block.timestamp <= uint256(appeal.createdAt) + APPEAL_WINDOW) revert AppealPanelNotDrawn();
        } else if (block.timestamp <= appeal.deadline) {
            revert AppealDeadlineNotReached();
        }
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
        if (appealId == 0 || appealId > lastAppealId) revert AppealNotFound();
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
        mintedMembershipReward[engagementId] = _mintReward(
            engagementId,
            engagement.participant,
            valuableAction.membershipTokenReward,
            string(abi.encodePacked(
                "ValuableAction #", 
                _uint2str(engagement.typeId), 
                " completion - Engagement #", 
                _uint2str(engagementId)
            ))
        );
        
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

    /// @dev Mints the reward of an action. The holdings cap or the maximum supply can refuse it; that never blocks
    ///      the approval or the credit (SHI-285 S15)
    /// @param reward Whole tokens, as the action sets it
    /// @return amount Minted, with 18 decimals (0 when refused)
    function _mintReward(uint256 engagementId, address to, uint32 reward, string memory reason)
        internal
        returns (uint256 amount)
    {
        if (membershipToken == address(0) || reward == 0) return 0;
        amount = reward * WHOLE_TOKEN;
        try MembershipTokenERC20Votes(membershipToken).mint(to, amount, reason) {} catch {
            emit MembershipRewardSkipped(engagementId, to, amount);
            return 0;
        }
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
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.EngagementNotFound(engagementId);
        if (!isFinal(engagementId)) revert OutcomeNotFinal();
        if (verificationFinalized[engagementId]) revert AlreadyFinalized();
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
    ///      A panel never drawn has no jurors, so it never counts as a rejection.
    function _rejectedByQuorum(uint256 engagementId) internal view returns (bool) {
        Engagement storage engagement = engagements[engagementId];
        if (_hasRejectionQuorum(engagement.jurors.length, engagement.approvalsRequired, engagement.rejectionsCount)) {
            return true;
        }
        // Without an appeal this reads the empty appeal 0
        Appeal storage appeal = appeals[appealOf[engagementId]];
        return _hasRejectionQuorum(appeal.jurors.length, appeal.approvalsRequired, appeal.rejectionsCount);
    }

    function _hasRejectionQuorum(uint256 jurorCount, uint256 approvalsRequired, uint256 rejections)
        internal
        pure
        returns (bool)
    {
        return jurorCount != 0 && rejections >= jurorCount - approvalsRequired + 1;
    }

    /// @notice Retry a reportFraud call that failed during finalizeVerification (permissionless, no recount)
    /// @param selectionId Engagement id (first panel) or APPEAL_SELECTION_BASE + appealId (appeal panel)
    function retryFraudReport(uint256 selectionId) external {
        PendingReport memory pending = pendingReports[selectionId];
        if (pending.offenders.length == 0) revert NoPendingReport();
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
        if (engagementId == 0 || engagementId > lastEngagementId) revert Errors.EngagementNotFound(engagementId);
        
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
    /// @dev actionRegistry and communityId are immutable and cannot be updated. Each jury is frozen in the
    ///      VerifierManager of its request: after a replacement, the juries still waiting for their number cannot be
    ///      drawn until the previous one is set again (then JuryRandomness.finishAssignment assigns them)
    /// @param _verifierManager New VerifierManager address
    /// @param _valuableActionSBT New ValuableActionSBT address
    function updateContracts(
        address _verifierManager, 
        address _valuableActionSBT
    ) external restricted {
        if (_verifierManager != address(0)) verifierManager = _verifierManager;
        if (_valuableActionSBT != address(0)) valuableActionSBT = _valuableActionSBT;
    }

    /// @notice Choose who provides the random numbers from now on (governance only)
    /// @dev Requests already made finish in the one they used, while it holds its role to assign juries
    function setJuryRandomness(address newRandomness) external restricted {
        if (newRandomness == address(0)) revert Errors.ZeroAddress();
        emit JuryRandomnessSet(address(juryRandomness), newRandomness);
        juryRandomness = IJuryRandomness(newRandomness);
    }

    /// @dev Count active engagements for a participant for a specific action type
    /// @param participant Participant address
    /// @param typeId Action type ID
    /// @return count Number of active engagements
    function _countActiveEngagements(address participant, uint256 typeId) internal view returns (uint256 count) {
        return activeEngagementCounts[participant][typeId];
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
