// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IGovernorLike} from "contracts/core/interfaces/IGovernorLike.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {ICommunityRegistry} from "./interfaces/ICommunityRegistry.sol";
import {IRequestHub} from "./interfaces/IRequestHub.sol";

/**
 * @title DraftsManager
 * @notice Collaborative proposal development with versioning, review cycles, and escalation workflows
 * @dev Multi-contributor system enabling community collaboration on governance proposals
 */
contract DraftsManager is AccessManaged {

    /* ======== ENUMS ======== */
    
    enum DraftStatus { 
        DRAFTING,      // Active collaborative development
        REVIEW,        // Community review phase  
        FINALIZED,     // Ready for escalation
        ESCALATED,     // Submitted to governance
        WON,          // Proposal succeeded
        LOST          // Proposal failed
    }

    enum ReviewType {
        SUPPORT,       // Positive review
        OPPOSE,        // Negative review
        NEUTRAL,       // Neutral feedback
        REQUEST_CHANGES // Needs modification
    }

    /* ======== STRUCTS ======== */

    struct ActionBundle {
        address[] targets;
        uint256[] values;
        bytes[] calldatas;
        bytes32 actionsHash;
    }

    struct Review {
        address reviewer;
        ReviewType reviewType;
        string reasonCID;      // IPFS content with detailed feedback
        uint64 timestamp;
        bool isActive;         // Can be retracted
    }

    struct ReviewState {
        uint256 supportCount;
        uint256 opposeCount;
        uint256 neutralCount;
        uint256 requestChangesCount;
        uint256 totalReviews;
        mapping(address => Review) reviews;  // reviewer => Review
    }

    struct Draft {
        /// @notice Stored for compatibility with existing events/query consumers.
        uint256 communityId;           // Source community
        uint256 requestId;             // Source request (optional)
        address author;                // Original creator
        address[] contributors;        // All contributors
        ActionBundle actions;          // Governance actions
        string[] versionCIDs;         // Version history (IPFS)
        DraftStatus status;
        uint64 createdAt;
        uint64 reviewStartedAt;       // When review phase began
        uint64 finalizedAt;           // When finalized for escalation
        uint256 proposalId;           // Link to governance proposal
        ReviewState reviews;          // Community feedback
        mapping(address => bool) isContributor;  // Quick lookup
        ActionBundle[] options;        // Multi-choice drafts: one complete action bundle per option
        bytes32 optionsHash;           // keccak256(abi.encode(targets[][], values[][], calldatas[][])), 0 if binary
    }

    /* ======== STATE VARIABLES ======== */

    address public immutable communityRegistry;
    uint256 public immutable communityId;
    address public governor;
    uint256 public constant MAX_OPTIONS = 10;
    
    // Draft storage
    Draft[] internal _drafts;
    
    // Configuration parameters (can be updated via governance)
    uint256 public reviewPeriod = 3 days;        // Minimum review time
    uint256 public minReviewsForEscalation = 3;  // Minimum reviews needed
    uint256 public supportThresholdBps = 6000;   // 60% support needed (basis points)
    
    // Local draft index for the bound community
    uint256[] internal localDrafts;

    // Mappings for efficient queries
    mapping(uint256 => uint256[]) public requestDrafts;      // requestId => draftIds
    mapping(address => uint256[]) public authorDrafts;       // author => draftIds
    mapping(address => uint256[]) public contributorDrafts;  // contributor => draftIds

    /* ======== EVENTS ======== */

    event DraftCreated(
        uint256 indexed draftId,
        uint256 indexed communityId,
        uint256 indexed requestId,
        address author,
        bytes32 actionsHash,
        string versionCID
    );
    
    event ContributorAdded(
        uint256 indexed draftId,
        address indexed contributor,
        address indexed addedBy
    );
    
    event ContributorRemoved(
        uint256 indexed draftId,
        address indexed contributor,
        address indexed removedBy
    );
    
    event VersionSnapshot(
        uint256 indexed draftId,
        uint256 versionNumber,
        string versionCID,
        address indexed contributor
    );
    
    event ReviewSubmitted(
        uint256 indexed draftId,
        address indexed reviewer,
        ReviewType reviewType,
        string reasonCID
    );
    
    event ReviewRetracted(
        uint256 indexed draftId,
        address indexed reviewer
    );
    
    event DraftStatusChanged(
        uint256 indexed draftId,
        DraftStatus oldStatus,
        DraftStatus newStatus,
        address indexed changedBy
    );
    
    event ProposalEscalated(
        uint256 indexed draftId,
        uint256 indexed proposalId,
        bool isMultiChoice,
        uint8 numOptions
    );

    event ProposalOutcomeUpdated(
        uint256 indexed draftId,
        uint256 indexed proposalId,
        DraftStatus outcome
    );

    event GovernorUpdated(address indexed oldGovernor, address indexed newGovernor);

    event ConfigurationUpdated(uint256 reviewPeriod, uint256 minReviewsForEscalation, uint256 supportThresholdBps);

    /* ======== ERRORS ======== */

    error DraftNotFound(uint256 draftId);
    error NotAuthorized(address user);
    error InvalidStatus(DraftStatus current, DraftStatus required);
    error ContributorAlreadyExists(address contributor);
    error ContributorNotFound(address contributor);
    error ReviewPeriodNotMet(uint256 timeRemaining);
    error InsufficientReviews(uint256 current, uint256 required);
    error InsufficientSupport(uint256 supportBps, uint256 requiredBps);
    error AlreadyReviewed(address reviewer);

    /* ======== MODIFIERS ======== */

    modifier draftExists(uint256 draftId) {
        if (draftId >= _drafts.length) revert DraftNotFound(draftId);
        _;
    }

    modifier onlyAuthorOrContributor(uint256 draftId) {
        Draft storage draft = _drafts[draftId];
        if (msg.sender != draft.author && !draft.isContributor[msg.sender]) {
            revert NotAuthorized(msg.sender);
        }
        _;
    }
    /// @dev Outcome updates are limited to draft contributors or the community timelock.
    modifier onlyOutcomeUpdater(uint256 draftId) {
        Draft storage draft = _drafts[draftId];
        if (msg.sender == draft.author || draft.isContributor[msg.sender]) {
            _;
            return;
        }

        address communityTimelock = ICommunityRegistry(communityRegistry)
            .getCommunityModules(draft.communityId)
            .timelock;
        if (communityTimelock == address(0)) {
            revert Errors.InvalidInput("Timelock not set");
        }
        if (msg.sender != communityTimelock) {
            revert NotAuthorized(msg.sender);
        }
        _;
    }

    modifier onlyInStatus(uint256 draftId, DraftStatus requiredStatus) {
        DraftStatus currentStatus = _drafts[draftId].status;
        if (currentStatus != requiredStatus) {
            revert InvalidStatus(currentStatus, requiredStatus);
        }
        _;
    }

    function _validateAndHashActions(ActionBundle calldata actions) internal pure returns (bytes32) {
        if (
            actions.targets.length != actions.values.length ||
            actions.targets.length != actions.calldatas.length
        ) {
            revert Errors.InvalidInput("Actions length mismatch");
        }

        return keccak256(abi.encode(actions.targets, actions.values, actions.calldatas));
    }

    function _getRequestHub() internal view returns (address requestHub) {
        ICommunityRegistry.ModuleAddresses memory modules = ICommunityRegistry(communityRegistry)
            .getCommunityModules(communityId);
        requestHub = modules.requestHub;
        if (requestHub == address(0)) {
            revert Errors.InvalidInput("RequestHub not set");
        }
    }


    /* ======== CONSTRUCTOR ======== */
    constructor(address _communityRegistry, address _governor, address manager, uint256 _communityId) AccessManaged(manager) {
        if (_communityRegistry == address(0) || _governor == address(0) || manager == address(0)) {
            revert Errors.ZeroAddress();
        }
        if (_communityId == 0) {
            revert Errors.InvalidInput("Invalid communityId");
        }
        communityRegistry = _communityRegistry;
        governor = _governor;
        communityId = _communityId;
    }

    /* ======== CORE FUNCTIONS ======== */

    /**
     * @notice Create a new collaborative draft
     * @param requestId Optional source request (0 if none)
     * @param actions The governance actions bundle
     * @param versionCID Initial IPFS content
     * @return draftId The created draft ID
     */
    function createDraft(
        uint256 requestId,
        ActionBundle calldata actions,
        string calldata versionCID
    ) external returns (uint256 draftId) {
        bytes32 actionsHash = _validateAndHashActions(actions);

        Draft storage draft;
        (draftId, draft) = _openDraft(requestId, versionCID);
        draft.actions = actions;
        draft.actions.actionsHash = actionsHash;

        emit DraftCreated(draftId, communityId, requestId, msg.sender, actionsHash, versionCID);
    }

    /**
     * @notice Create a multi-choice draft: one complete action bundle per option.
     * @dev Options are immutable commitments; escalation forwards them as nested arrays to
     *      `ShiftGovernor.proposeMultiChoice`. The emitted `actionsHash` is the options commitment.
     * @param requestId Optional source request (0 if none)
     * @param options Ordered action bundles, 2 to 10 options
     * @param versionCID Initial IPFS content
     */
    function createMultiChoiceDraft(
        uint256 requestId,
        ActionBundle[] calldata options,
        string calldata versionCID
    ) external returns (uint256 draftId) {
        uint256 n = options.length;
        if (n < 2 || n > MAX_OPTIONS) {
            revert Errors.InvalidInput("Multi-choice requires 2 to 10 options");
        }
        address[][] memory targets = new address[][](n);
        uint256[][] memory values = new uint256[][](n);
        bytes[][] memory calldatas = new bytes[][](n);
        for (uint256 i = 0; i < n; i++) {
            uint256 len = options[i].targets.length;
            if (len == 0 || options[i].values.length != len || options[i].calldatas.length != len) {
                revert Errors.InvalidInput("Invalid option bundle");
            }
            targets[i] = options[i].targets;
            values[i] = options[i].values;
            calldatas[i] = options[i].calldatas;
        }
        bytes32 optionsHash = keccak256(abi.encode(targets, values, calldatas));

        Draft storage draft;
        (draftId, draft) = _openDraft(requestId, versionCID);
        for (uint256 i = 0; i < n; i++) {
            draft.options.push(options[i]);
            draft.options[i].actionsHash = keccak256(abi.encode(options[i].targets, options[i].values, options[i].calldatas));
        }
        draft.optionsHash = optionsHash;

        emit DraftCreated(draftId, communityId, requestId, msg.sender, optionsHash, versionCID);
    }

    /// @notice Number of options of a multi-choice draft (0 for a binary draft).
    function getOptionsCount(uint256 draftId) external view draftExists(draftId) returns (uint256) {
        return _drafts[draftId].options.length;
    }

    /// @notice One option bundle of a multi-choice draft.
    function getOption(uint256 draftId, uint256 option) external view draftExists(draftId) returns (ActionBundle memory) {
        return _drafts[draftId].options[option];
    }

    /// @notice Commitment to every option bundle of a multi-choice draft (0 for a binary draft).
    function getOptionsHash(uint256 draftId) external view draftExists(draftId) returns (bytes32) {
        return _drafts[draftId].optionsHash;
    }

    function _openDraft(uint256 requestId, string calldata versionCID)
        internal
        returns (uint256 draftId, Draft storage draft)
    {
        if (bytes(versionCID).length == 0) {
            revert Errors.InvalidInput("Version CID cannot be empty");
        }
        address requestHub = _getRequestHub();

        if (requestId > 0) {
            IRequestHub.Request memory request = IRequestHub(requestHub).getRequest(requestId);
            if (request.communityId != communityId) {
                revert Errors.InvalidInput("Community mismatch");
            }
        }

        draftId = _drafts.length;
        draft = _drafts.push();
        draft.communityId = communityId;
        draft.requestId = requestId;
        draft.author = msg.sender;
        draft.status = DraftStatus.DRAFTING;
        draft.createdAt = uint64(block.timestamp);
        draft.versionCIDs.push(versionCID);

        localDrafts.push(draftId);
        if (requestId > 0) {
            requestDrafts[requestId].push(draftId);
        }
        authorDrafts[msg.sender].push(draftId);
    }

    /**
     * @notice Add a contributor to the draft
     * @param draftId The draft to modify
     * @param contributor Address to add as contributor
     */
    function addContributor(
        uint256 draftId,
        address contributor
    ) external draftExists(draftId) onlyAuthorOrContributor(draftId) onlyInStatus(draftId, DraftStatus.DRAFTING) {
        if (contributor == address(0)) {
            revert Errors.ZeroAddress();
        }

        Draft storage draft = _drafts[draftId];
        
        if (contributor == draft.author || draft.isContributor[contributor]) {
            revert ContributorAlreadyExists(contributor);
        }

        draft.contributors.push(contributor);
        draft.isContributor[contributor] = true;
        contributorDrafts[contributor].push(draftId);

        emit ContributorAdded(draftId, contributor, msg.sender);
    }

    /**
     * @notice Remove a contributor from the draft
     * @param draftId The draft to modify
     * @param contributor Address to remove
     */
    function removeContributor(
        uint256 draftId,
        address contributor
    ) external draftExists(draftId) onlyAuthorOrContributor(draftId) onlyInStatus(draftId, DraftStatus.DRAFTING) {
        Draft storage draft = _drafts[draftId];
        
        if (!draft.isContributor[contributor]) {
            revert ContributorNotFound(contributor);
        }

        // Remove from contributors array
        address[] storage contributors = draft.contributors;
        for (uint256 i = 0; i < contributors.length; i++) {
            if (contributors[i] == contributor) {
                contributors[i] = contributors[contributors.length - 1];
                contributors.pop();
                break;
            }
        }
        
        draft.isContributor[contributor] = false;

        emit ContributorRemoved(draftId, contributor, msg.sender);
    }

    /**
     * @notice Create a new version snapshot
     * @param draftId The draft to snapshot
     * @param newVersionCID IPFS content for the new version
     */
    function snapshotVersion(
        uint256 draftId,
        string calldata newVersionCID
    ) external draftExists(draftId) onlyAuthorOrContributor(draftId) onlyInStatus(draftId, DraftStatus.DRAFTING) {
        if (bytes(newVersionCID).length == 0) {
            revert Errors.InvalidInput("Version CID cannot be empty");
        }

        Draft storage draft = _drafts[draftId];
        draft.versionCIDs.push(newVersionCID);

        emit VersionSnapshot(draftId, draft.versionCIDs.length - 1, newVersionCID, msg.sender);
    }

    /**
     * @notice Submit draft for community review
     * @param draftId The draft to submit for review
     */
    function submitForReview(
        uint256 draftId
    ) external draftExists(draftId) onlyAuthorOrContributor(draftId) onlyInStatus(draftId, DraftStatus.DRAFTING) {
        Draft storage draft = _drafts[draftId];
        
        if (draft.versionCIDs.length == 0) {
            revert Errors.InvalidInput("Draft must have at least one version");
        }

        draft.status = DraftStatus.REVIEW;
        draft.reviewStartedAt = uint64(block.timestamp);

        emit DraftStatusChanged(draftId, DraftStatus.DRAFTING, DraftStatus.REVIEW, msg.sender);
    }

    /**
     * @notice Submit a review for a draft
     * @param draftId The draft to review
     * @param reviewType Type of review
     * @param reasonCID IPFS content with detailed feedback
     */
    function submitReview(
        uint256 draftId,
        ReviewType reviewType,
        string calldata reasonCID
    ) external draftExists(draftId) onlyInStatus(draftId, DraftStatus.REVIEW) {
        Draft storage draft = _drafts[draftId];
        
        // Cannot review your own draft
        if (msg.sender == draft.author || draft.isContributor[msg.sender]) {
            revert Errors.InvalidInput("Contributors cannot review their own draft");
        }

        ReviewState storage reviewState = draft.reviews;
        
        // Check if already reviewed
        if (reviewState.reviews[msg.sender].reviewer != address(0)) {
            revert AlreadyReviewed(msg.sender);
        }

        // Add review
        reviewState.reviews[msg.sender] = Review({
            reviewer: msg.sender,
            reviewType: reviewType,
            reasonCID: reasonCID,
            timestamp: uint64(block.timestamp),
            isActive: true
        });

        // Update counters
        if (reviewType == ReviewType.SUPPORT) {
            reviewState.supportCount++;
        } else if (reviewType == ReviewType.OPPOSE) {
            reviewState.opposeCount++;
        } else if (reviewType == ReviewType.NEUTRAL) {
            reviewState.neutralCount++;
        } else if (reviewType == ReviewType.REQUEST_CHANGES) {
            reviewState.requestChangesCount++;
        }
        
        reviewState.totalReviews++;

        emit ReviewSubmitted(draftId, msg.sender, reviewType, reasonCID);
    }

    /**
     * @notice Retract a previously submitted review
     * @param draftId The draft to retract review from
     */
    function retractReview(
        uint256 draftId
    ) external draftExists(draftId) onlyInStatus(draftId, DraftStatus.REVIEW) {
        Draft storage draft = _drafts[draftId];
        ReviewState storage reviewState = draft.reviews;
        Review storage review = reviewState.reviews[msg.sender];
        
        if (review.reviewer == address(0) || !review.isActive) {
            revert Errors.InvalidInput("No active review to retract");
        }

        // Update counters
        if (review.reviewType == ReviewType.SUPPORT) {
            reviewState.supportCount--;
        } else if (review.reviewType == ReviewType.OPPOSE) {
            reviewState.opposeCount--;
        } else if (review.reviewType == ReviewType.NEUTRAL) {
            reviewState.neutralCount--;
        } else if (review.reviewType == ReviewType.REQUEST_CHANGES) {
            reviewState.requestChangesCount--;
        }
        
        reviewState.totalReviews--;
        review.isActive = false;

        emit ReviewRetracted(draftId, msg.sender);
    }

    /**
     * @notice Finalize draft for escalation to governance
     * @param draftId The draft to finalize
     */
    function finalizeForProposal(
        uint256 draftId
    ) external draftExists(draftId) onlyAuthorOrContributor(draftId) onlyInStatus(draftId, DraftStatus.REVIEW) {
        Draft storage draft = _drafts[draftId];
        
        // Check minimum review period
        uint256 timeElapsed = block.timestamp - draft.reviewStartedAt;
        if (timeElapsed < reviewPeriod) {
            revert ReviewPeriodNotMet(reviewPeriod - timeElapsed);
        }

        ReviewState storage reviewState = draft.reviews;
        
        // Check minimum reviews
        if (reviewState.totalReviews < minReviewsForEscalation) {
            revert InsufficientReviews(reviewState.totalReviews, minReviewsForEscalation);
        }

        // Check support threshold
        uint256 supportBps = (reviewState.supportCount * 10000) / reviewState.totalReviews;
        if (supportBps < supportThresholdBps) {
            revert InsufficientSupport(supportBps, supportThresholdBps);
        }

        draft.status = DraftStatus.FINALIZED;
        draft.finalizedAt = uint64(block.timestamp);

        emit DraftStatusChanged(draftId, DraftStatus.REVIEW, DraftStatus.FINALIZED, msg.sender);
    }

    /**
     * @notice Escalate finalized draft to governance proposal
     * @param draftId The draft to escalate
     * @param multiChoice True for a draft created with `createMultiChoiceDraft`
     * @param description Proposal description
     * @return proposalId The created proposal ID
     */
    function escalateToProposal(
        uint256 draftId,
        bool multiChoice,
        string calldata description
    ) 
        external 
        draftExists(draftId) 
        onlyAuthorOrContributor(draftId) 
        onlyInStatus(draftId, DraftStatus.FINALIZED) 
        returns (uint256 proposalId) 
    {
        Draft storage draft = _drafts[draftId];
        uint256 n = draft.options.length;
        // A draft is either binary or multi-choice; never reinterpret one as the other.
        if (multiChoice != (n > 0)) {
            revert Errors.InvalidInput("Draft kind does not match proposal type");
        }

        if (multiChoice) {
            address[][] memory targets = new address[][](n);
            uint256[][] memory values = new uint256[][](n);
            bytes[][] memory calldatas = new bytes[][](n);
            for (uint256 i = 0; i < n; i++) {
                targets[i] = draft.options[i].targets;
                values[i] = draft.options[i].values;
                calldatas[i] = draft.options[i].calldatas;
            }
            proposalId = IGovernorLike(governor).proposeMultiChoice(targets, values, calldatas, description);
        } else {
            proposalId = IGovernorLike(governor).propose(
                draft.actions.targets,
                draft.actions.values,
                draft.actions.calldatas,
                description
            );
        }

        draft.status = DraftStatus.ESCALATED;
        draft.proposalId = proposalId;

        emit ProposalEscalated(draftId, proposalId, multiChoice, uint8(n));
    }

    /**
     * @notice Update proposal outcome (called by governance or authorized updater)
     * @param draftId The draft to update
     * @param outcome The final outcome (WON/LOST)
     */
    function updateProposalOutcome(
        uint256 draftId,
        DraftStatus outcome
    ) external draftExists(draftId) onlyInStatus(draftId, DraftStatus.ESCALATED) onlyOutcomeUpdater(draftId) {
        if (outcome != DraftStatus.WON && outcome != DraftStatus.LOST) {
            revert Errors.InvalidInput("Outcome must be WON or LOST");
        }

        Draft storage draft = _drafts[draftId];
        draft.status = outcome;

        emit ProposalOutcomeUpdated(draftId, draft.proposalId, outcome);
    }

    /* ======== VIEW FUNCTIONS ======== */

    /**
     * @notice Get draft details
     * @param draftId The draft ID
     */
    function getDraft(uint256 draftId) external view draftExists(draftId) returns (
        uint256 draftCommunityId,
        uint256 requestId,
        address author,
        address[] memory contributors,
        ActionBundle memory actions,
        string[] memory versionCIDs,
        DraftStatus status,
        uint64 createdAt,
        uint64 reviewStartedAt,
        uint64 finalizedAt,
        uint256 proposalId
    ) {
        Draft storage draft = _drafts[draftId];
        return (
            draft.communityId,
            draft.requestId,
            draft.author,
            draft.contributors,
            draft.actions,
            draft.versionCIDs,
            draft.status,
            draft.createdAt,
            draft.reviewStartedAt,
            draft.finalizedAt,
            draft.proposalId
        );
    }

    /**
     * @notice Get review summary for a draft
     * @param draftId The draft ID
     */
    function getReviewSummary(uint256 draftId) external view draftExists(draftId) returns (
        uint256 supportCount,
        uint256 opposeCount,
        uint256 neutralCount,
        uint256 requestChangesCount,
        uint256 totalReviews
    ) {
        ReviewState storage reviewState = _drafts[draftId].reviews;
        return (
            reviewState.supportCount,
            reviewState.opposeCount,
            reviewState.neutralCount,
            reviewState.requestChangesCount,
            reviewState.totalReviews
        );
    }

    /**
     * @notice Get specific review details
     * @param draftId The draft ID
     * @param reviewer The reviewer address
     */
    function getReview(uint256 draftId, address reviewer) external view draftExists(draftId) returns (
        ReviewType reviewType,
        string memory reasonCID,
        uint64 timestamp,
        bool isActive
    ) {
        Review storage review = _drafts[draftId].reviews.reviews[reviewer];
        return (
            review.reviewType,
            review.reasonCID,
            review.timestamp,
            review.isActive
        );
    }

    /**
     * @notice Check if address is a contributor
     * @param draftId The draft ID
     * @param contributor Address to check
     * @return True if contributor
     */
    function isContributor(uint256 draftId, address contributor) external view draftExists(draftId) returns (bool) {
        Draft storage draft = _drafts[draftId];
        return draft.author == contributor || draft.isContributor[contributor];
    }

    /**
     * @notice Get total number of drafts
     * @return Total drafts count
     */
    function getDraftsCount() external view returns (uint256) {
        return _drafts.length;
    }

    /**
     * @notice Get drafts for this community-scoped manager
     * @return Array of draft IDs
     */
    function getDraftsByCommunity() external view returns (uint256[] memory) {
        return localDrafts;
    }

    /**
     * @notice Get drafts by request
     * @param requestId The request ID
     * @return Array of draft IDs
     */
    function getDraftsByRequest(uint256 requestId) external view returns (uint256[] memory) {
        return requestDrafts[requestId];
    }

    /**
     * @notice Get drafts by author
     * @param author The author address
     * @return Array of draft IDs
     */
    function getDraftsByAuthor(address author) external view returns (uint256[] memory) {
        return authorDrafts[author];
    }

    /**
     * @notice Get drafts by contributor
     * @param contributor The contributor address
     * @return Array of draft IDs
     */
    function getDraftsByContributor(address contributor) external view returns (uint256[] memory) {
        return contributorDrafts[contributor];
    }

    /* ======== ADMIN FUNCTIONS ======== */

    /**
     * @notice Update governor address (governance only)
     * @param newGovernor New governor address
     */
    function updateGovernor(address newGovernor) external restricted {
        if (newGovernor == address(0)) {
            revert Errors.ZeroAddress();
        }
        address oldGovernor = governor;
        governor = newGovernor;
        emit GovernorUpdated(oldGovernor, newGovernor);
    }

    /**
     * @notice Update configuration parameters (governance only)
     * @param newReviewPeriod New minimum review period
     * @param newMinReviews New minimum reviews required
     * @param newSupportThreshold New support threshold (basis points)
     */
    function updateConfiguration(
        uint256 newReviewPeriod,
        uint256 newMinReviews,
        uint256 newSupportThreshold
    ) external restricted {
        if (newSupportThreshold > 10000) {
            revert Errors.InvalidInput("Support threshold cannot exceed 100%");
        }
        
        reviewPeriod = newReviewPeriod;
        minReviewsForEscalation = newMinReviews;
        supportThresholdBps = newSupportThreshold;
        
        emit ConfigurationUpdated(newReviewPeriod, newMinReviews, newSupportThreshold);
    }
}
