// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IDisputeReceiver} from "./interfaces/IDisputeReceiver.sol";
import {Errors} from "../libs/Errors.sol";
import {IVerifierManager} from "../core/interfaces/IVerifierManager.sol";

/**
 * @title CommerceDisputes
 * @notice Handles disputes for commerce transactions (Marketplace orders, housing reservations)
 * @dev Dedicated to commerce disputes; ValuableAction verification lives in Engagements
 *
 * Implementation Notes:
 * - Supports two outcomes: REFUND_BUYER, PAY_SELLER (deterministic, no splits)
 * - Jury path (SHI-51): when a VerifierManager is configured, anyone can request a jury for an open dispute.
 *   The panel is drawn from a future block hash (like Engagements, SHI-190), excludes buyer and seller, and
 *   a strict majority of the panel finalizes the dispute on-chain. Engagements semantics are NOT reused.
 * - Admin `finalizeDispute` stays as the fallback: it is the only path when no jury was drawn, and after a
 *   drawn jury's deadline passes without a majority. While a jury is voting it reverts (`JuryInProgress`).
 * - Single receiver model (Marketplace only for now)
 */
contract CommerceDisputes is AccessManaged {
    // ============ Types ============

    enum DisputeType {
        MARKETPLACE_ORDER,
        HOUSING_RESERVATION
        // FUTURE: Add more commerce dispute types as needed
    }

    enum DisputeOutcome {
        NONE, // Not yet decided
        REFUND_BUYER, // Full refund to buyer
        PAY_SELLER // Full payment to seller via RevenueRouter
        // FUTURE: SPLIT, CUSTOM for partial outcomes
    }

    enum DisputeStatus {
        OPEN, // Dispute created, awaiting resolution
        RESOLVED, // Verifiers decided outcome
        CANCELLED // Dispute cancelled (rare)
    }

    struct Dispute {
        uint256 disputeId;
        DisputeType disputeType;
        uint256 relatedId; // orderId for MARKETPLACE_ORDER, reservationId for HOUSING
        address buyer;
        address seller;
        uint256 amount; // Escrowed amount in dispute
        string evidenceURI; // IPFS or similar reference
        DisputeOutcome outcome;
        DisputeStatus status;
        uint64 createdAt;
        uint64 resolvedAt;
    }

    // ============ State ============

    uint256 public immutable communityId;

    mapping(uint256 => Dispute) public disputes;
    uint256 public nextDisputeId = 1;

    // Access control
    address public disputeReceiver; // Marketplace or other receiver

    // Jury path (SHI-51)
    /// @dev Panels are stored in VerifierManager under JURY_SELECTION_BASE + disputeId (never collides with engagement ids)
    uint256 internal constant JURY_SELECTION_BASE = 2 << 128;
    uint64 public constant JURY_SEED_DELAY = 2;
    uint64 public constant BLOCKHASH_WINDOW = 256;

    address public verifierManager; // address(0) disables the jury path
    uint8 public juryPanelSize = 3; // odd, so a strict majority always exists
    uint64 public juryWindow = 3 days;

    mapping(uint256 => uint64) public jurySeedBlock; // disputeId => block whose hash seeds the draw
    mapping(uint256 => address[]) internal _jurors;
    mapping(uint256 => uint64) public juryDeadline;
    mapping(uint256 => mapping(address => bool)) public hasJurorVoted;
    mapping(uint256 => uint32) public refundVotes;
    mapping(uint256 => uint32) public payoutVotes;

    // Prevent duplicate disputes for same resource
    mapping(DisputeType => mapping(uint256 => uint256)) public activeDisputeFor; // [type][relatedId] => disputeId

    // ============ Events ============

    event DisputeOpened(
        uint256 indexed disputeId,
        DisputeType indexed disputeType,
        uint256 indexed relatedId,
        uint256 communityId,
        address buyer,
        address seller,
        uint256 amount
    );

    event DisputeResolved(
        uint256 indexed disputeId, DisputeType disputeType, uint256 relatedId, DisputeOutcome outcome
    );

    event DisputeCancelled(uint256 indexed disputeId);

    event JuryConfigUpdated(address verifierManager, uint8 panelSize, uint64 window);
    event JurySeedCommitted(uint256 indexed disputeId, uint64 seedBlock);
    event DisputeJurorsAssigned(uint256 indexed disputeId, address[] jurors, uint64 deadline);
    event DisputeVoteCast(uint256 indexed disputeId, address indexed juror, DisputeOutcome outcome);

    event DisputeReceiverUpdated(address indexed oldReceiver, address indexed newReceiver);

    // ============ Errors ============

    error DisputeAlreadyExists(uint256 existingDisputeId);
    error DisputeNotFound(uint256 disputeId);
    error DisputeNotOpen(uint256 disputeId);
    error InvalidOutcome();
    error NoReceiver();
    error JuryDisabled();
    error JuryAlreadyRequested(uint256 disputeId);
    error JuryNotRequested(uint256 disputeId);
    error JuryInProgress(uint256 disputeId);
    error JuryNotAssigned(uint256 disputeId);
    error SeedBlockNotReached(uint256 disputeId);
    error NotJuror(address account);
    error AlreadyVoted(address account);
    error JuryDeadlinePassed(uint256 disputeId);

    // ============ Constructor ============

    constructor(address manager, uint256 _communityId) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        communityId = _communityId;
    }

    // ============ Admin Functions ============

    /**
     * @notice Set the dispute receiver contract (e.g. Marketplace)
     * @dev Receiver must implement IDisputeReceiver
     */
    function setDisputeReceiver(address receiver) external restricted {
        address oldReceiver = disputeReceiver;
        disputeReceiver = receiver;
        emit DisputeReceiverUpdated(oldReceiver, receiver);
    }

    /**
     * @notice Configure the jury path (address(0) verifierManager disables it)
     * @param manager VerifierManager that draws the panel (must grant this contract VERIFIER_MANAGER_CALLER_ROLE)
     * @param panelSize Odd number of jurors
     * @param window Seconds jurors have to vote once drawn
     */
    function setJuryConfig(address manager, uint8 panelSize, uint64 window) external restricted {
        if (panelSize == 0 || panelSize % 2 == 0) revert Errors.InvalidInput("Panel size must be odd");
        if (window == 0) revert Errors.InvalidInput("Window cannot be zero");
        verifierManager = manager;
        juryPanelSize = panelSize;
        juryWindow = window;
        emit JuryConfigUpdated(manager, panelSize, window);
    }

    // ============ Core Dispute Functions ============

    /**
     * @notice Open a new dispute scoped to this contract's immutable community
     * @dev Only callable by authorized modules (e.g. Marketplace)
     * @param disputeType Type of dispute (order, reservation, etc)
     * @param relatedId ID of the disputed resource (orderId, reservationId)
     * @param buyer Buyer/guest address
     * @param seller Seller/host address
     * @param amount Escrowed amount in dispute
     * @param evidenceURI IPFS or other reference to dispute evidence
     * @return disputeId The created dispute ID     */
    function openDispute(
        DisputeType disputeType,
        uint256 relatedId,
        address buyer,
        address seller,
        uint256 amount,
        string calldata evidenceURI
    ) external restricted returns (uint256 disputeId) {
        return _openDispute(disputeType, relatedId, buyer, seller, amount, evidenceURI);
    }

    function _openDispute(
        DisputeType disputeType,
        uint256 relatedId,
        address buyer,
        address seller,
        uint256 amount,
        string calldata evidenceURI
    ) internal returns (uint256 disputeId) {
        // Prevent duplicate disputes for same resource
        uint256 existing = activeDisputeFor[disputeType][relatedId];
        if (existing != 0 && disputes[existing].status == DisputeStatus.OPEN) {
            revert DisputeAlreadyExists(existing);
        }

        disputeId = nextDisputeId++;

        disputes[disputeId] = Dispute({
            disputeId: disputeId,
            disputeType: disputeType,
            relatedId: relatedId,
            buyer: buyer,
            seller: seller,
            amount: amount,
            evidenceURI: evidenceURI,
            outcome: DisputeOutcome.NONE,
            status: DisputeStatus.OPEN,
            createdAt: uint64(block.timestamp),
            resolvedAt: 0
        });

        activeDisputeFor[disputeType][relatedId] = disputeId;

        emit DisputeOpened(disputeId, disputeType, relatedId, communityId, buyer, seller, amount);
    }

    /**
     * @notice Finalize a dispute with an outcome
     * @dev Admin fallback: unavailable while a drawn jury is still within its voting window
     * @param disputeId The dispute to finalize
     * @param outcome The resolution (REFUND_BUYER or PAY_SELLER)
     */
    function finalizeDispute(uint256 disputeId, DisputeOutcome outcome) external restricted {
        Dispute storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        // A jury that is still voting decides; admin is only the fallback after its deadline
        if (_jurors[disputeId].length != 0 && dispute.status == DisputeStatus.OPEN && block.timestamp <= juryDeadline[disputeId]) {
            revert JuryInProgress(disputeId);
        }
        _finalize(disputeId, outcome);
    }

    function _finalize(uint256 disputeId, DisputeOutcome outcome) internal {
        Dispute storage dispute = disputes[disputeId];

        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);
        if (outcome == DisputeOutcome.NONE) revert InvalidOutcome();

        dispute.outcome = outcome;
        dispute.status = DisputeStatus.RESOLVED;
        dispute.resolvedAt = uint64(block.timestamp);

        // Clear active dispute mapping
        delete activeDisputeFor[dispute.disputeType][dispute.relatedId];

        emit DisputeResolved(disputeId, dispute.disputeType, dispute.relatedId, outcome);

        // Callback to receiver (Marketplace) to execute economic outcome
        if (disputeReceiver == address(0)) revert NoReceiver();

        // Convert outcome enum to uint8 for interface
        uint8 outcomeValue = outcome == DisputeOutcome.REFUND_BUYER ? 1 : 2;

        IDisputeReceiver(disputeReceiver).onDisputeResolved(disputeId, outcomeValue);
    }

    // ============ Jury Path (SHI-51) ============

    /// @notice Commit to a future block whose hash will seed the panel draw (permissionless, open disputes only)
    function requestJury(uint256 disputeId) external {
        if (verifierManager == address(0)) revert JuryDisabled();
        Dispute storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);
        if (jurySeedBlock[disputeId] != 0) revert JuryAlreadyRequested(disputeId);

        uint64 seedBlock = uint64(block.number) + JURY_SEED_DELAY;
        jurySeedBlock[disputeId] = seedBlock;
        emit JurySeedCommitted(disputeId, seedBlock);
    }

    /// @notice Draw the panel once the seed block is mined (permissionless); buyer and seller are excluded
    function drawJury(uint256 disputeId) external {
        Dispute storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);
        uint64 seedBlock = jurySeedBlock[disputeId];
        if (seedBlock == 0) revert JuryNotRequested(disputeId);
        if (_jurors[disputeId].length != 0) revert JuryAlreadyRequested(disputeId);
        if (block.number <= seedBlock) revert SeedBlockNotReached(disputeId);

        if (block.number - seedBlock > BLOCKHASH_WINDOW) {
            uint64 newSeed = uint64(block.number) + JURY_SEED_DELAY;
            jurySeedBlock[disputeId] = newSeed;
            emit JurySeedCommitted(disputeId, newSeed);
            return;
        }

        address[] memory excluded = new address[](2);
        excluded[0] = dispute.buyer;
        excluded[1] = dispute.seller;
        address[] memory selected = IVerifierManager(verifierManager).selectJurorsExcluding(
            JURY_SELECTION_BASE + disputeId,
            juryPanelSize,
            uint256(keccak256(abi.encode(blockhash(seedBlock), disputeId, communityId))),
            false,
            excluded
        );

        _jurors[disputeId] = selected;
        uint64 deadline = uint64(block.timestamp) + juryWindow;
        juryDeadline[disputeId] = deadline;
        emit DisputeJurorsAssigned(disputeId, selected, deadline);
    }

    /// @notice Cast a vote as an assigned juror; a strict majority finalizes the dispute deterministically
    function castVote(uint256 disputeId, DisputeOutcome outcome) external {
        Dispute storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);
        if (_jurors[disputeId].length == 0) revert JuryNotAssigned(disputeId);
        if (outcome != DisputeOutcome.REFUND_BUYER && outcome != DisputeOutcome.PAY_SELLER) revert InvalidOutcome();
        if (block.timestamp > juryDeadline[disputeId]) revert JuryDeadlinePassed(disputeId);

        bool isJuror = false;
        address[] storage panel = _jurors[disputeId];
        for (uint256 i = 0; i < panel.length; i++) {
            if (panel[i] == msg.sender) {
                isJuror = true;
                break;
            }
        }
        if (!isJuror) revert NotJuror(msg.sender);
        if (hasJurorVoted[disputeId][msg.sender]) revert AlreadyVoted(msg.sender);

        hasJurorVoted[disputeId][msg.sender] = true;
        if (outcome == DisputeOutcome.REFUND_BUYER) refundVotes[disputeId]++;
        else payoutVotes[disputeId]++;
        emit DisputeVoteCast(disputeId, msg.sender, outcome);

        uint32 majority = uint32(panel.length / 2 + 1);
        if (refundVotes[disputeId] >= majority) {
            _finalize(disputeId, DisputeOutcome.REFUND_BUYER);
        } else if (payoutVotes[disputeId] >= majority) {
            _finalize(disputeId, DisputeOutcome.PAY_SELLER);
        }
    }

    /// @notice Jurors assigned to a dispute
    function getJurors(uint256 disputeId) external view returns (address[] memory) {
        return _jurors[disputeId];
    }

    /**
     * @notice Cancel an open dispute (governance decision)
     * @dev Rare case, requires owner intervention
     */
    function cancelDispute(uint256 disputeId) external restricted {
        Dispute storage dispute = disputes[disputeId];

        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);

        dispute.status = DisputeStatus.CANCELLED;
        dispute.resolvedAt = uint64(block.timestamp);

        // Clear active dispute mapping
        delete activeDisputeFor[dispute.disputeType][dispute.relatedId];

        emit DisputeCancelled(disputeId);

        // Restore a settleable state on the receiver (e.g. Marketplace order back to FULFILLED)
        if (disputeReceiver == address(0)) revert NoReceiver();
        IDisputeReceiver(disputeReceiver).onDisputeCancelled(disputeId);
    }

    // ============ View Functions ============

    /**
     * @notice Get full dispute details
     */
    function getDispute(uint256 disputeId) external view returns (Dispute memory) {
        return disputes[disputeId];
    }

    /**
     * @notice Check if a resource has an active dispute
     */
    function hasActiveDispute(DisputeType disputeType, uint256 relatedId) external view returns (bool) {
        uint256 disputeId = activeDisputeFor[disputeType][relatedId];
        return disputeId != 0 && disputes[disputeId].status == DisputeStatus.OPEN;
    }

}
