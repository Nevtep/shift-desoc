// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IDisputeReceiver} from "./interfaces/IDisputeReceiver.sol";
import {IArbitratorV2} from "./interfaces/IArbitratorV2.sol";
import {IArbitrableV2} from "./interfaces/IArbitrableV2.sol";
import {IEvidence} from "./interfaces/IEvidence.sol";
import {Errors} from "../libs/Errors.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title CommerceDisputes
 * @notice Disputes for commerce transactions (Marketplace orders, housing reservations)
 * @dev Commerce disputes are NOT judged by community jurors: the community is the seller (judge and party).
 *      Instead an optional external arbitrator (ERC-792 / ERC-1497, `IArbitrableV2` shape) is plugged in by
 *      governance with `setArbitrator`; no provider is hardcoded. Without an arbitrator no dispute can be
 *      opened, no order can be claimed and the per-offer refund policy of the Marketplace is the only remedy.
 *
 * Rulings: 1 = buyer (the claimed amount), 2 = community (its offer, 0 without one), 0 or anything else = refused.
 * Receiver outcomes: 1 = REFUND_BUYER, 2 = PAY_SELLER (community), 3 = REFUSED.
 *
 * Governance escape hatch: `finalizeDispute` only after `ARBITRATION_TIMEOUT`; `cancelDispute` restores a
 * settleable state through `IDisputeReceiver.onDisputeCancelled`.
 */
contract CommerceDisputes is AccessManaged, ReentrancyGuard, IArbitrableV2, IEvidence, Pausable {
    // ============ Types ============

    enum DisputeType {
        MARKETPLACE_ORDER,
        HOUSING_RESERVATION
        // FUTURE: Add more commerce dispute types as needed
    }

    enum DisputeOutcome {
        NONE, // Not yet decided
        REFUND_BUYER, // The buyer's claim wins
        PAY_SELLER, // The community's amount wins
        REFUSED // Arbitrator refused to rule
    }

    enum DisputeStatus {
        OPEN, // Dispute created, awaiting resolution
        RESOLVED, // Arbitrator (or governance after timeout) decided
        CANCELLED // Dispute cancelled (rare)
    }

    struct DisputeRecord {
        uint256 disputeId;
        DisputeType disputeType;
        uint256 relatedId; // orderId for MARKETPLACE_ORDER, reservationId for HOUSING
        address buyer;
        address seller; // whoever marked the order delivered (the community treasury if the provider did)
        uint256 amount; // Claimed amount in dispute
        string evidenceURI; // IPFS or similar reference
        DisputeOutcome outcome;
        DisputeStatus status;
        uint64 createdAt;
        uint64 resolvedAt;
        address arbitrator; // arbitrator used FOR THIS dispute
        uint256 arbitratorDisputeId; // id at that arbitrator
    }

    // ============ State ============

    uint256 public immutable communityId;

    /// @notice Governance may only finalize a dispute after the arbitrator had this long to rule
    uint64 public constant ARBITRATION_TIMEOUT = 30 days;

    mapping(uint256 => DisputeRecord) public disputes;
    uint256 public nextDisputeId = 1;

    /// @notice Who answered for the community and may add evidence besides the parties (0 = nobody)
    mapping(uint256 => address) public communityRepresentative;

    // Access control
    address public disputeReceiver; // Marketplace or other receiver

    // Optional external arbitrator (address(0) disables the hook)
    address public arbitrator;
    bytes public arbitratorExtraData;

    // Dispute template used in DisputeRequest / MetaEvidence
    uint256 public disputeTemplateId;
    string public disputeTemplateUri;

    /// @dev (arbitrator, arbitrator-side dispute id) => local dispute id
    mapping(address => mapping(uint256 => uint256)) internal _localDisputeId;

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

    event DisputeReceiverUpdated(address indexed oldReceiver, address indexed newReceiver);
    event ArbitratorUpdated(address indexed oldArbitrator, address indexed newArbitrator, bytes extraData);
    event DisputeTemplateUpdated(uint256 templateId, string templateUri);
    event ArbitrationFunded(address indexed from, uint256 amount);
    event NativeWithdrawn(address indexed to, uint256 amount);

    // ============ Errors ============

    error DisputeAlreadyExists(uint256 existingDisputeId);
    error DisputeNotFound(uint256 disputeId);
    error DisputeNotOpen(uint256 disputeId);
    error InvalidOutcome();
    error NoReceiver();
    error NoArbitrator();
    error NotArbitrator(address account);
    error NotParty(address account);
    error ArbitrationInProgress(uint256 disputeId);
    error InsufficientArbitrationFunds(uint256 required, uint256 available);
    error RefundFailed();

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
     * @notice Plug an ERC-792 / `IArbitratorV2` compatible arbitrator (address(0) disables the hook)
     * @dev Disputes already open keep the arbitrator they were created with
     * @param newArbitrator Arbitrator contract (on Base a gateway or proxy implementing the interface)
     * @param extraData Arbitrator specific data, e.g. abi.encodePacked(uint96 courtID, uint256 minJurors)
     */
    function setArbitrator(address newArbitrator, bytes calldata extraData) external restricted {
        address old = arbitrator;
        arbitrator = newArbitrator;
        arbitratorExtraData = extraData;
        emit ArbitratorUpdated(old, newArbitrator, extraData);
    }

    /// @notice Template used for `DisputeRequest` and ERC-1497 `MetaEvidence`
    function setDisputeTemplate(uint256 templateId, string calldata templateUri) external restricted {
        disputeTemplateId = templateId;
        disputeTemplateUri = templateUri;
        emit DisputeTemplateUpdated(templateId, templateUri);
        emit MetaEvidence(templateId, templateUri);
    }

    /// @notice Top up the native balance that pays when the community sends a claim to the jury
    function fundArbitration() external payable {
        emit ArbitrationFunded(msg.sender, msg.value);
    }

    receive() external payable {
        emit ArbitrationFunded(msg.sender, msg.value);
    }

    /// @notice Governance withdraws native balance that is not needed for arbitration fees
    function withdrawNative(address to, uint256 amount) external restricted nonReentrant {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (amount > address(this).balance) {
            revert InsufficientArbitrationFunds(amount, address(this).balance);
        }
        (bool ok,) = to.call{value: amount}("");
        if (!ok) revert RefundFailed();
        emit NativeWithdrawn(to, amount);
    }

    // ============ Core Dispute Functions ============

    /// @notice Native cost of one dispute at the current arbitrator
    function arbitrationCost() public view returns (uint256) {
        if (arbitrator == address(0)) revert NoArbitrator();
        return IArbitratorV2(arbitrator).arbitrationCost(arbitratorExtraData);
    }

    /**
     * @notice Open a new dispute scoped to this contract's immutable community and create it at the arbitrator
     * @dev Only callable by authorized modules (e.g. Marketplace). `msg.value` pays the arbitration fee first;
     *      a shortfall is covered from this contract's native balance; any excess is refunded to `buyer`.
     * @param disputeType Type of dispute (order, reservation, etc)
     * @param relatedId ID of the disputed resource (orderId, reservationId)
     * @param buyer Buyer/guest address (receives refunds of excess fee)
     * @param seller Community-side respondent
     * @param amount Claimed amount in dispute
     * @param evidenceURI Buyer's evidence
     * @param responder Who sends the claim to the arbitrator
     * @param responseURI The responder's evidence (empty = none)
     * @param representative Community answerer who may submit more evidence
     * @return disputeId The created dispute ID
     */
    function openDispute(
        DisputeType disputeType,
        uint256 relatedId,
        address buyer,
        address seller,
        uint256 amount,
        string calldata evidenceURI,
        address responder,
        string calldata responseURI,
        address representative
    ) external payable restricted nonReentrant returns (uint256 disputeId) {
        address arb = arbitrator;
        if (arb == address(0)) revert NoArbitrator();

        // Prevent duplicate disputes for same resource
        uint256 existing = activeDisputeFor[disputeType][relatedId];
        if (existing != 0 && disputes[existing].status == DisputeStatus.OPEN) {
            revert DisputeAlreadyExists(existing);
        }

        uint256 cost = IArbitratorV2(arb).arbitrationCost(arbitratorExtraData);
        if (address(this).balance < cost) revert InsufficientArbitrationFunds(cost, address(this).balance);

        disputeId = nextDisputeId++;

        disputes[disputeId] = DisputeRecord({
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
            resolvedAt: 0,
            arbitrator: arb,
            arbitratorDisputeId: 0
        });

        activeDisputeFor[disputeType][relatedId] = disputeId;
        communityRepresentative[disputeId] = representative;

        emit DisputeOpened(disputeId, disputeType, relatedId, communityId, buyer, seller, amount);

        // Interaction: create the dispute at the arbitrator (state above is already written)
        uint256 arbitratorDisputeId = IArbitratorV2(arb).createDispute{value: cost}(2, arbitratorExtraData);
        disputes[disputeId].arbitratorDisputeId = arbitratorDisputeId;
        _localDisputeId[arb][arbitratorDisputeId] = disputeId;

        emit DisputeRequest(IArbitratorV2(arb), arbitratorDisputeId, disputeId, disputeTemplateId, disputeTemplateUri);
        emit Dispute(IArbitratorV2(arb), arbitratorDisputeId, disputeTemplateId, disputeId);
        emit Evidence(IArbitratorV2(arb), disputeId, buyer, evidenceURI);
        if (bytes(responseURI).length != 0) emit Evidence(IArbitratorV2(arb), disputeId, responder, responseURI);

        // Refund any fee the caller sent above the cost
        if (msg.value > cost) {
            (bool ok,) = payable(buyer).call{value: msg.value - cost}("");
            if (!ok) revert RefundFailed();
        }
    }

    /**
     * @notice ERC-792/V2 callback: the arbitrator of a dispute gives the ruling
     * @dev Never reverts for an out-of-range ruling so a cross-chain relay cannot be bricked
     */
    function rule(uint256 arbitratorDisputeId, uint256 ruling) external override nonReentrant whenNotPaused {
        uint256 disputeId = _localDisputeId[msg.sender][arbitratorDisputeId];
        if (disputeId == 0) {
            if (arbitrator != address(0) && _localDisputeId[arbitrator][arbitratorDisputeId] != 0) {
                revert NotArbitrator(msg.sender);
            }
            revert DisputeNotFound(arbitratorDisputeId);
        }

        emit Ruling(IArbitratorV2(msg.sender), arbitratorDisputeId, ruling);

        DisputeOutcome outcome = ruling == 1
            ? DisputeOutcome.REFUND_BUYER
            : ruling == 2 ? DisputeOutcome.PAY_SELLER : DisputeOutcome.REFUSED;
        _finalize(disputeId, outcome);
    }

    /**
     * @notice Finalize a dispute with an outcome
     * @dev Governance fallback, only after `ARBITRATION_TIMEOUT` so it cannot pre-empt the arbitrator
     */
    function finalizeDispute(uint256 disputeId, DisputeOutcome outcome) external restricted nonReentrant whenNotPaused {
        DisputeRecord storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status == DisputeStatus.OPEN && block.timestamp < dispute.createdAt + ARBITRATION_TIMEOUT) {
            revert ArbitrationInProgress(disputeId);
        }
        _finalize(disputeId, outcome);
    }

    function _finalize(uint256 disputeId, DisputeOutcome outcome) internal {
        DisputeRecord storage dispute = disputes[disputeId];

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

        // 1 = REFUND_BUYER, 2 = PAY_SELLER (community), 3 = REFUSED
        uint8 outcomeValue = outcome == DisputeOutcome.REFUND_BUYER ? 1 : outcome == DisputeOutcome.PAY_SELLER ? 2 : 3;

        IDisputeReceiver(disputeReceiver).onDisputeResolved(disputeId, outcomeValue);
    }

    // ============ Evidence (ERC-1497) ============

    /// @notice Buyer, community respondent or community representative submits evidence while the dispute is open
    function submitEvidence(uint256 disputeId, string calldata evidenceURI) external nonReentrant {
        DisputeRecord storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);
        if (msg.sender != dispute.buyer && msg.sender != dispute.seller && msg.sender != communityRepresentative[disputeId])
        {
            revert NotParty(msg.sender);
        }
        emit Evidence(IArbitratorV2(dispute.arbitrator), disputeId, msg.sender, evidenceURI);
    }

    /// @notice Governance/admin submits evidence on behalf of the community
    function submitCommunityEvidence(uint256 disputeId, string calldata evidenceURI) external restricted {
        DisputeRecord storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);
        emit Evidence(IArbitratorV2(dispute.arbitrator), disputeId, msg.sender, evidenceURI);
    }

    /**
     * @notice Cancel an open dispute (governance decision)
     * @dev Rare case, requires owner intervention; the receiver restores a settleable state
     */
    function cancelDispute(uint256 disputeId) external restricted nonReentrant whenNotPaused {
        DisputeRecord storage dispute = disputes[disputeId];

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
    function getDispute(uint256 disputeId) external view returns (DisputeRecord memory) {
        return disputes[disputeId];
    }

    /**
     * @notice Check if a resource has an active dispute
     */
    function hasActiveDispute(DisputeType disputeType, uint256 relatedId) external view returns (bool) {
        uint256 disputeId = activeDisputeFor[disputeType][relatedId];
        return disputeId != 0 && disputes[disputeId].status == DisputeStatus.OPEN;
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
