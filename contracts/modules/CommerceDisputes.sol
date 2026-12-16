// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IDisputeReceiver} from "./interfaces/IDisputeReceiver.sol";
import {IArbitratorV2} from "./interfaces/IArbitratorV2.sol";
import {IArbitrableV2} from "./interfaces/IArbitrableV2.sol";
import {IEvidence} from "./interfaces/IEvidence.sol";
import {IParamController} from "./interfaces/IParamController.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {SBTPermissioned} from "./SBTPermissioned.sol";
import {Errors} from "../libs/Errors.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title CommerceDisputes
 * @notice Claims and disputes of commerce transactions (store orders)
 * @dev The buyer claims an amount with evidence. The community (a holder of the position governance chose in
 *      SBTPermissions, or the authority) accepts, offers less or sends it to the jury; the buyer accepts the offer or
 *      sends it to the jury. A silent community pays the claim, a silent buyer takes the offer. The store
 *      (`disputeReceiver`) keeps the money: it holds a claimed order and pays what this contract tells it.
 *
 *      Commerce disputes are NOT judged by community jurors: the community is the seller (judge and party).
 *      Instead an optional external arbitrator (ERC-792 / ERC-1497, `IArbitrableV2` shape) is plugged in by
 *      governance with `setArbitrator`; no provider is hardcoded. Without an arbitrator no order can be claimed and
 *      the per-offer refund policy of the store is the only remedy.
 *
 * Rulings: 1 = buyer (the claimed amount), 2 = community (its offer, 0 without one), 0 or anything else = refused,
 * which leaves what silence would have: the side that went to the jury did not get its way.
 *
 * Governance escape hatch: `finalizeDispute` only after `ARBITRATION_TIMEOUT`; `cancelDispute` reopens the claim.
 */
contract CommerceDisputes is SBTPermissioned, ReentrancyGuard, IArbitrableV2, IEvidence, Pausable {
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

    enum ClaimStatus {
        NONE,
        OPEN, // Awaiting an answer: the community's, or the buyer's once there is an offer
        AT_JURY,
        CLOSED
    }

    /// @notice How a claim was closed
    enum ClaimEnd {
        ACCEPTED, // by the community
        OFFER_ACCEPTED, // by the buyer
        COMMUNITY_SILENT,
        BUYER_SILENT,
        JURY
    }

    struct Claim {
        ClaimStatus status;
        address buyer;
        address seller; // whoever marked the order delivered, or the community treasury
        address representative; // Who answered for the community with an offer or by going to the jury
        uint256 amount; // USDC the buyer asks back
        uint256 offer; // Community counteroffer (0 = none)
        uint64 deadline; // For whoever has to answer
        uint32 answerPeriod;
        uint256 disputeId; // Dispute at the jury (0 if none)
        string evidenceURI;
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

    /// @dev ParamController key: seconds each side has to answer a claim or an offer (0 = default)
    bytes32 internal constant STORE_CLAIM_ANSWER_PERIOD = keccak256("STORE_CLAIM_ANSWER_PERIOD");
    uint256 internal constant DEFAULT_ANSWER_PERIOD = 3 days;

    IParamController public immutable paramController;

    /// @dev One claim per order
    mapping(uint256 => Claim) internal _claims;
    /// @dev Answer period captured when the store created the order: store => orderId => seconds
    mapping(address => mapping(uint256 => uint32)) internal _answerPeriods;
    /// @notice Claims not closed yet; the store cannot be replaced under them
    uint256 public openClaims;

    mapping(uint256 => DisputeRecord) public disputes;
    uint256 public nextDisputeId = 1;

    // Access control
    address public disputeReceiver; // The store (Marketplace) that holds the claimed orders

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

    event OrderClaimed(
        uint256 indexed orderId, address indexed buyer, uint256 amount, string evidenceURI, uint64 answerBy
    );
    event OrderClaimOffered(uint256 indexed orderId, address indexed responder, uint256 offer, uint64 answerBy);
    /// @notice `by` is who sent the closing transaction (this contract for a jury ruling)
    event OrderClaimClosed(uint256 indexed orderId, ClaimEnd how, uint256 refundAmount, address by);
    /// @notice Governance cancelled the dispute of a claim: it is open again with a fresh deadline
    event OrderDisputeCancelled(uint256 indexed orderId, uint256 indexed disputeId, uint64 answerBy);

    event DisputeReceiverUpdated(address indexed oldReceiver, address indexed newReceiver);
    event ArbitratorUpdated(address indexed oldArbitrator, address indexed newArbitrator, bytes extraData);
    event DisputeTemplateUpdated(uint256 templateId, string templateUri);
    event ArbitrationFunded(address indexed from, uint256 amount);
    event NativeWithdrawn(address indexed to, uint256 amount);

    // ============ Errors ============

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
    error OnlyBuyer();
    error OwnClaim();
    error ClaimNotOpen(uint256 orderId);
    error ClaimAlreadyAnswered();
    error ClaimDeadlinePassed();
    error ClaimWindowActive();
    error NoClaimOffer();
    error InvalidAmount(uint256 amount, uint256 limit);
    error FeeUnderpaid(uint256 required, uint256 sent);
    error OpenClaims(uint256 count);

    // ============ Constructor ============

    constructor(address manager, uint256 _communityId, address _permissions, address _paramController)
        AccessManaged(manager)
        SBTPermissioned(_permissions)
    {
        if (manager == address(0) || _paramController == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        if (ISBTPermissions(_permissions).communityId() != _communityId) {
            revert Errors.InvalidInput("Permissions of another community");
        }
        communityId = _communityId;
        paramController = IParamController(_paramController);
    }

    // ============ Admin Functions ============

    /**
     * @notice Set the store whose orders are claimed here
     * @dev Receiver must implement IDisputeReceiver. Refused while claims are open: their escrow is in the current one
     */
    function setDisputeReceiver(address receiver) external restricted {
        if (openClaims != 0) revert OpenClaims(openClaims);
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

    // ============ Order claims ============

    /**
     * @notice The store records the answer period in force when it created a paid order
     * @dev Restricted to the store. An order the module never heard of takes the period in force when claimed
     */
    function registerOrder(uint256 orderId) external restricted {
        _answerPeriods[msg.sender][orderId] = _currentAnswerPeriod();
    }

    /**
     * @notice The buyer claims part or all of what the order paid, with evidence
     * @dev One claim per order. Not paused: it moves no funds and the window keeps running. Needs a jury to appeal to.
     *      The store refuses an order that cannot be claimed
     */
    function claimOrder(uint256 orderId, uint256 amount, string calldata evidenceURI) external nonReentrant {
        address store = disputeReceiver;
        if (store == address(0)) revert NoReceiver();
        (address buyer, address seller, uint256 paid) = IDisputeReceiver(store).holdOrder(orderId);
        if (msg.sender != buyer) revert OnlyBuyer();
        if (amount == 0 || amount > paid) revert InvalidAmount(amount, paid);
        if (arbitrator == address(0)) revert NoArbitrator();

        uint32 answerPeriod = _answerPeriods[store][orderId];
        if (answerPeriod == 0) answerPeriod = _currentAnswerPeriod();
        uint64 answerBy = uint64(block.timestamp) + answerPeriod;
        _claims[orderId] =
            Claim(ClaimStatus.OPEN, buyer, seller, address(0), amount, 0, answerBy, answerPeriod, 0, evidenceURI);
        ++openClaims;
        emit OrderClaimed(orderId, buyer, amount, evidenceURI, answerBy);
    }

    /// @notice The community pays the claim. `positionTokenId` as in the other answers: 0 to act as authority
    function acceptClaim(uint256 orderId, uint256 positionTokenId)
        external
        nonReentrant
        sbtPermitted(positionTokenId)
    {
        Claim storage claim = _awaitingCommunity(orderId);
        _closeClaim(orderId, claim, claim.amount, ClaimEnd.ACCEPTED);
    }

    /// @notice The community offers less than claimed. A refusal without an offer goes to the jury instead
    function offerClaim(uint256 orderId, uint256 offer, uint256 positionTokenId)
        external
        nonReentrant
        sbtPermitted(positionTokenId)
    {
        Claim storage claim = _awaitingCommunity(orderId);
        if (offer == 0 || offer >= claim.amount) revert InvalidAmount(offer, claim.amount);

        uint64 answerBy = uint64(block.timestamp) + claim.answerPeriod;
        claim.offer = offer;
        claim.representative = msg.sender;
        claim.deadline = answerBy;
        emit OrderClaimOffered(orderId, msg.sender, offer, answerBy);
    }

    /**
     * @notice The community sends the claim to the jury with evidence, and pays the arbitration
     * @dev `msg.value` pays first; the community balance of this contract covers the rest
     */
    function sendClaimToJury(uint256 orderId, string calldata evidenceURI, uint256 positionTokenId)
        external
        payable
        nonReentrant
        sbtPermitted(positionTokenId)
    {
        Claim storage claim = _awaitingCommunity(orderId);
        claim.representative = msg.sender;
        _sendToJury(orderId, claim, evidenceURI, arbitrationCost());
    }

    /// @notice The buyer takes the community's offer
    function acceptClaimOffer(uint256 orderId) external nonReentrant {
        Claim storage claim = _offeredToBuyer(orderId);
        _closeClaim(orderId, claim, claim.offer, ClaimEnd.OFFER_ACCEPTED);
    }

    /// @notice The buyer refuses the offer: the jury decides and the buyer pays the whole arbitration
    function rejectClaimOffer(uint256 orderId, string calldata evidenceURI) external payable nonReentrant {
        Claim storage claim = _offeredToBuyer(orderId);
        if (block.timestamp > claim.deadline) revert ClaimDeadlinePassed();
        uint256 cost = arbitrationCost();
        if (msg.value < cost) revert FeeUnderpaid(cost, msg.value);
        _sendToJury(orderId, claim, evidenceURI, cost);
    }

    /**
     * @notice Close a claim whose answer deadline passed: a silent community pays the claim, a silent buyer takes
     *         the offer. Permissionless
     */
    function closeExpiredClaim(uint256 orderId) external nonReentrant {
        Claim storage claim = _openClaim(orderId);
        if (block.timestamp <= claim.deadline) revert ClaimWindowActive();

        if (claim.offer == 0) {
            _closeClaim(orderId, claim, claim.amount, ClaimEnd.COMMUNITY_SILENT);
        } else {
            _closeClaim(orderId, claim, claim.offer, ClaimEnd.BUYER_SILENT);
        }
    }

    function getClaim(uint256 orderId) external view returns (Claim memory) {
        return _claims[orderId];
    }

    function _currentAnswerPeriod() internal view returns (uint32) {
        // ParamController bounds it to 30 days
        uint256 period = paramController.getUint256(communityId, STORE_CLAIM_ANSWER_PERIOD);
        return uint32(period == 0 ? DEFAULT_ANSWER_PERIOD : period);
    }

    function _openClaim(uint256 orderId) internal view returns (Claim storage claim) {
        claim = _claims[orderId];
        if (claim.status != ClaimStatus.OPEN) revert ClaimNotOpen(orderId);
    }

    /// @dev A claim the community has not answered yet. Nobody answers their own claim
    function _awaitingCommunity(uint256 orderId) internal view returns (Claim storage claim) {
        claim = _openClaim(orderId);
        if (claim.offer != 0) revert ClaimAlreadyAnswered();
        if (block.timestamp > claim.deadline) revert ClaimDeadlinePassed();
        if (msg.sender == claim.buyer) revert OwnClaim();
    }

    function _offeredToBuyer(uint256 orderId) internal view returns (Claim storage claim) {
        claim = _claims[orderId];
        if (msg.sender != claim.buyer) revert OnlyBuyer();
        if (claim.status != ClaimStatus.OPEN) revert ClaimNotOpen(orderId);
        if (claim.offer == 0) revert NoClaimOffer();
    }

    /// @dev The store pays `refund` to the buyer and the rest to the community
    function _closeClaim(uint256 orderId, Claim storage claim, uint256 refund, ClaimEnd how) internal {
        claim.status = ClaimStatus.CLOSED;
        --openClaims;
        emit OrderClaimClosed(orderId, how, refund, how == ClaimEnd.JURY ? address(this) : msg.sender);
        IDisputeReceiver(disputeReceiver).onDisputeResolved(orderId, refund);
    }

    // ============ Jury ============

    /// @notice Native cost of one dispute at the current arbitrator
    function arbitrationCost() public view returns (uint256) {
        if (arbitrator == address(0)) revert NoArbitrator();
        return IArbitratorV2(arbitrator).arbitrationCost(arbitratorExtraData);
    }

    /**
     * @dev Creates the dispute of a claim at the arbitrator. `msg.value` pays the fee first; a shortfall is covered
     *      from this contract's balance; any excess goes back to the sender
     */
    function _sendToJury(uint256 orderId, Claim storage claim, string calldata responseURI, uint256 cost) internal {
        address arb = arbitrator;
        if (address(this).balance < cost) revert InsufficientArbitrationFunds(cost, address(this).balance);

        uint256 disputeId = nextDisputeId++;
        DisputeType disputeType = DisputeType.MARKETPLACE_ORDER;

        disputes[disputeId] = DisputeRecord({
            disputeId: disputeId,
            disputeType: disputeType,
            relatedId: orderId,
            buyer: claim.buyer,
            seller: claim.seller,
            amount: claim.amount,
            evidenceURI: claim.evidenceURI,
            outcome: DisputeOutcome.NONE,
            status: DisputeStatus.OPEN,
            createdAt: uint64(block.timestamp),
            resolvedAt: 0,
            arbitrator: arb,
            arbitratorDisputeId: 0
        });

        activeDisputeFor[disputeType][orderId] = disputeId;
        claim.status = ClaimStatus.AT_JURY;
        claim.disputeId = disputeId;

        emit DisputeOpened(disputeId, disputeType, orderId, communityId, claim.buyer, claim.seller, claim.amount);

        // Interaction: create the dispute at the arbitrator (state above is already written)
        uint256 arbitratorDisputeId = IArbitratorV2(arb).createDispute{value: cost}(2, arbitratorExtraData);
        disputes[disputeId].arbitratorDisputeId = arbitratorDisputeId;
        _localDisputeId[arb][arbitratorDisputeId] = disputeId;

        emit DisputeRequest(IArbitratorV2(arb), arbitratorDisputeId, disputeId, disputeTemplateId, disputeTemplateUri);
        emit Dispute(IArbitratorV2(arb), arbitratorDisputeId, disputeTemplateId, disputeId);
        emit Evidence(IArbitratorV2(arb), disputeId, claim.buyer, claim.evidenceURI);
        if (bytes(responseURI).length != 0) emit Evidence(IArbitratorV2(arb), disputeId, msg.sender, responseURI);

        // Refund any fee sent above the cost
        if (msg.value > cost) {
            (bool ok,) = payable(msg.sender).call{value: msg.value - cost}("");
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

        // The jury picks one of two amounts: the claim, or the offer (0 without one)
        Claim storage claim = _claims[dispute.relatedId];
        uint256 refund;
        if (outcome == DisputeOutcome.REFUND_BUYER) {
            refund = claim.amount;
        } else if (outcome == DisputeOutcome.PAY_SELLER) {
            refund = claim.offer;
        } else {
            // Without an offer the community sent it; with one, the buyer did
            refund = claim.offer == 0 ? claim.amount : claim.offer;
        }
        _closeClaim(dispute.relatedId, claim, refund, ClaimEnd.JURY);
    }

    // ============ Evidence (ERC-1497) ============

    /// @notice Buyer, community respondent or community representative submits evidence while the dispute is open
    function submitEvidence(uint256 disputeId, string calldata evidenceURI) external nonReentrant {
        DisputeRecord storage dispute = disputes[disputeId];
        if (dispute.disputeId == 0) revert DisputeNotFound(disputeId);
        if (dispute.status != DisputeStatus.OPEN) revert DisputeNotOpen(disputeId);
        if (msg.sender != dispute.buyer && msg.sender != dispute.seller && msg.sender != _claims[dispute.relatedId].representative)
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
     * @dev Rare case, requires owner intervention; the claim reopens with a fresh deadline for whoever had to answer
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

        Claim storage claim = _claims[dispute.relatedId];
        uint64 answerBy = uint64(block.timestamp) + claim.answerPeriod;
        claim.status = ClaimStatus.OPEN;
        claim.disputeId = 0;
        claim.deadline = answerBy;
        emit OrderDisputeCancelled(dispute.relatedId, disputeId, answerBy);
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
