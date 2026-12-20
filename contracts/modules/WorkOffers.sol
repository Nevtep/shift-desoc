// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IArbitrableV2} from "./interfaces/IArbitrableV2.sol";
import {IArbitratorV2} from "./interfaces/IArbitratorV2.sol";
import {ICommunityRegistry} from "./interfaces/ICommunityRegistry.sol";
import {IEvidence} from "./interfaces/IEvidence.sol";
import {IParamController} from "./interfaces/IParamController.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {CredentialManager} from "./CredentialManager.sol";
import {Engagements} from "./Engagements.sol";
import {SBTPermissioned} from "./SBTPermissioned.sol";
import {TreasuryAdapter} from "./TreasuryAdapter.sol";
import {ValuableActionRegistry} from "./ValuableActionRegistry.sol";
import {Errors} from "../libs/Errors.sol";
import {Types} from "../libs/Types.sol";

/**
 * @title WorkOffers
 * @notice One-off work paid from escrow: the community treasury or a member publishes a task with its payment, one
 *         worker takes it and delivers a normal engagement, the usual jury verifies it and the worker is paid.
 * @dev After the jury's final approval the funder has a review period to object. Silence pays the worker; an
 *      objection goes to an external ERC-792 arbitrator. Ruling 2 returns the money; any other ruling, or none within
 *      ARBITRATION_TIMEOUT, pays the worker, whose work the jury already approved. The funder alone can never keep
 *      both the work and the money.
 *
 *      What is fixed and what is read live, so that replacing a module never traps money:
 *      - The registry is immutable, and the current treasury is read from it for every treasury refund.
 *      - Membership, currencies and the review period are read live, only to publish or take. No exit needs them.
 *      - The Engagements and the arbitrator are fixed into each offer: replacing them cannot change the outcome of
 *        work already taken or of an open dispute.
 *      - The permissions are immutable; without them the authority still manages the treasury's offers.
 */
contract WorkOffers is SBTPermissioned, ReentrancyGuard, Pausable, IArbitrableV2, IEvidence {
    using SafeERC20 for IERC20;

    enum Status {
        NONE,
        OPEN,
        TAKEN,
        DELIVERED, // The jury of its engagement decides
        REVIEW, // Approved: the funder may object until `reviewEnds`
        DISPUTED,
        RULED_WORKER, // Ruled, not paid yet
        RULED_FUNDER,
        PAID,
        REFUNDED
    }

    /// @notice How an offer was closed
    enum Closing {
        ACCEPTED, // by the funder
        SILENCE, // of the funder
        RULING,
        ARBITRATOR_SILENT,
        CANCELLED
    }

    /// @notice Fixed when the offer is published
    struct Terms {
        address funder; // Who paid
        bool fromTreasury;
        uint256 actionTypeId;
        address currency;
        uint256 amount;
        uint32 deliveryPeriod; // Seconds to deliver, from when the task is taken
        uint32 reviewPeriod; // Seconds to object, from when the review starts
        address engagements;
        address arbitrator;
        bytes arbitratorExtraData;
        string descriptionURI;
    }

    struct Offer {
        Terms terms;
        Status status;
        address chosenWorker; // address(0) = any member
        address worker;
        uint64 deadline; // To deliver
        uint256 engagementsBefore; // Last engagement id when the task was taken
        uint256 engagementId;
        uint64 reviewEnds;
        uint64 disputedAt;
        uint256 disputeId; // At the arbitrator
    }

    /// @notice How long the arbitrator has to rule
    uint64 public constant ARBITRATION_TIMEOUT = 30 days;
    uint256 internal constant RULING_FOR_FUNDER = 2;
    /// @dev ParamController key (0 = default); it bounds the value to 30 days
    bytes32 internal constant WORK_OFFER_REVIEW_PERIOD = keccak256("WORK_OFFER_REVIEW_PERIOD");
    uint256 internal constant DEFAULT_REVIEW_PERIOD = 7 days;

    uint256 public immutable communityId;
    ICommunityRegistry public immutable communityRegistry;

    /// @notice Arbitrator of offers published from now on (address(0) = nothing can be published)
    address public arbitrator;
    bytes public arbitratorExtraData;

    uint256 public lastOfferId;
    mapping(uint256 => Offer) internal _offers;
    /// @notice The offer each worker holds (0 = none): one at a time, until it is delivered, given back or reopened
    mapping(address => uint256) public taskOf;
    /// @notice offerId => who gave it back, missed its deadline or was rejected; choosing them again clears it
    mapping(uint256 => mapping(address => bool)) public cannotTakeAgain;
    mapping(address => mapping(uint256 => uint256)) internal _disputeOffer; // arbitrator => disputeId => offerId

    event ArbitratorUpdated(address indexed arbitrator, bytes extraData);
    event OfferPublished(
        uint256 indexed offerId, address indexed funder, uint256 indexed actionTypeId, Terms terms, address chosenWorker
    );
    event WorkerChosen(uint256 indexed offerId, address indexed worker, address indexed by);
    event OfferTaken(uint256 indexed offerId, address indexed worker, uint64 deadline);
    event OfferGivenBack(uint256 indexed offerId, address indexed worker);
    event OfferDelivered(uint256 indexed offerId, address indexed worker, uint256 indexed engagementId);
    event OfferReopened(uint256 indexed offerId, address indexed worker, address indexed by);
    event ReviewStarted(uint256 indexed offerId, address indexed by, uint64 reviewEnds);
    event OfferDisputed(uint256 indexed offerId, uint256 indexed disputeId, address indexed by);
    event OfferRuled(uint256 indexed offerId, uint256 indexed disputeId, bool forWorker);
    event OfferClosed(uint256 indexed offerId, Closing how, address indexed to, uint256 amount, address indexed by);

    error NoArbitrator();
    error NotArbitrator(address caller);
    error NotMember(address caller);
    error NotFunder(address caller);
    error NotWorker(address caller);
    error NotChosen(address caller);
    error OwnOffer();
    error OwnTask();
    error InvalidAmount();
    error InvalidDeliveryPeriod();
    error MissingURI();
    error ActionNotAvailable(uint256 actionTypeId);
    error CurrencyNotAllowed(address currency);
    error UnexpectedTransfer(uint256 expected, uint256 received);
    error InvalidStatus(Status status);
    error EngagementsReplaced();
    error CannotTakeAgain(address worker);
    error HoldsTask(uint256 offerId);
    error EngagementMismatch(uint256 engagementId);
    error NotFinallyApproved(uint256 engagementId);
    error NotFinallyRejected(uint256 engagementId);
    error DeadlinePassed();
    error TooEarly(uint256 until);
    error FeeUnderpaid(uint256 required, uint256 sent);
    error RefundFailed();

    constructor(address manager, uint256 _communityId, address _permissions, address _communityRegistry)
        AccessManaged(manager)
        SBTPermissioned(_permissions)
    {
        if (manager == address(0) || _communityRegistry == address(0)) revert Errors.ZeroAddress();
        // The permissions never have community zero
        if (ISBTPermissions(_permissions).communityId() != _communityId) {
            revert Errors.InvalidInput("Permissions of another community");
        }
        communityId = _communityId;
        communityRegistry = ICommunityRegistry(_communityRegistry);
    }

    /// @notice Arbitrator of offers published from now on; published offers and open disputes keep theirs
    function setArbitrator(address newArbitrator, bytes calldata extraData) external restricted {
        arbitrator = newArbitrator;
        arbitratorExtraData = extraData;
        emit ArbitratorUpdated(newArbitrator, extraData);
    }

    /*//////////////////////////////////////////////////////////////
                             PUBLISH AND TAKE
    //////////////////////////////////////////////////////////////*/
    /// @notice Publish a task and put its payment in escrow. The caller pays: the community treasury or a member
    /// @param chosenWorker The only one who can take it, member or not (address(0) = any member)
    function publish(
        uint256 actionTypeId,
        address currency,
        uint256 amount,
        uint32 deliveryPeriod,
        address chosenWorker,
        string calldata descriptionURI
    ) external nonReentrant whenNotPaused returns (uint256 offerId) {
        ICommunityRegistry.ModuleAddresses memory m = communityRegistry.getCommunityModules(communityId);
        bool fromTreasury = msg.sender == m.treasuryVault;
        if (!fromTreasury && !CredentialManager(m.credentialManager).isMember(msg.sender)) revert NotMember(msg.sender);
        if (arbitrator == address(0)) revert NoArbitrator();
        if (amount == 0) revert InvalidAmount();
        if (deliveryPeriod < 1 days || deliveryPeriod > 365 days) revert InvalidDeliveryPeriod();
        if (bytes(descriptionURI).length == 0) revert MissingURI();
        if (chosenWorker == msg.sender) revert OwnOffer();
        // The registry the engagements will be submitted against
        ValuableActionRegistry actions = Engagements(m.engagementsManager).actionRegistry();
        if (!actions.isValuableActionActive(actionTypeId) || actions.communityByActionId(actionTypeId) != communityId) {
            revert ActionNotAvailable(actionTypeId);
        }
        if (!TreasuryAdapter(m.treasuryAdapter).tokenAllowed(currency)) revert CurrencyNotAllowed(currency);

        uint256 reviewPeriod = IParamController(m.paramController).getUint256(communityId, WORK_OFFER_REVIEW_PERIOD);
        offerId = ++lastOfferId;
        Offer storage o = _offers[offerId];
        o.terms = Terms({
            funder: msg.sender,
            fromTreasury: fromTreasury,
            actionTypeId: actionTypeId,
            currency: currency,
            amount: amount,
            deliveryPeriod: deliveryPeriod,
            reviewPeriod: uint32(reviewPeriod == 0 ? DEFAULT_REVIEW_PERIOD : reviewPeriod),
            engagements: m.engagementsManager,
            arbitrator: arbitrator,
            arbitratorExtraData: arbitratorExtraData,
            descriptionURI: descriptionURI
        });
        o.status = Status.OPEN;
        o.chosenWorker = chosenWorker;
        emit OfferPublished(offerId, msg.sender, actionTypeId, o.terms, chosenWorker);

        uint256 balanceBefore = IERC20(currency).balanceOf(address(this));
        IERC20(currency).safeTransferFrom(msg.sender, address(this), amount);
        uint256 received = IERC20(currency).balanceOf(address(this)) - balanceBefore;
        if (received != amount) revert UnexpectedTransfer(amount, received);
    }

    /// @notice Choose who can take an open offer (address(0) = any member). They still have to take it
    /// @dev Also how someone who gave it back, missed the deadline or was rejected can take it again. Without that
    ///      step a chosen worker could give back and take in one transaction and keep the money here forever
    /// @param positionTokenId For treasury offers: the caller's position, 0 to act as the authority. As in the others
    function chooseWorker(uint256 offerId, address worker, uint256 positionTokenId) external {
        Offer storage o = _offers[offerId];
        _checkManager(o, positionTokenId);
        _requireStatus(o, Status.OPEN);
        if (worker == o.terms.funder) revert OwnOffer();
        o.chosenWorker = worker;
        delete cannotTakeAgain[offerId][worker];
        emit WorkerChosen(offerId, worker, msg.sender);
    }

    /// @notice Take an open offer. The time to deliver starts now
    function take(uint256 offerId) external whenNotPaused {
        Offer storage o = _offers[offerId];
        _requireStatus(o, Status.OPEN);
        ICommunityRegistry.ModuleAddresses memory m = communityRegistry.getCommunityModules(communityId);
        address engagements = o.terms.engagements;
        if (engagements != m.engagementsManager) revert EngagementsReplaced();
        address chosen = o.chosenWorker;
        if (chosen != address(0)) {
            if (msg.sender != chosen) revert NotChosen(msg.sender);
        } else if (!CredentialManager(m.credentialManager).isMember(msg.sender)) {
            revert NotMember(msg.sender);
        }
        if (msg.sender == o.terms.funder) revert OwnOffer();
        if (cannotTakeAgain[offerId][msg.sender]) revert CannotTakeAgain(msg.sender);
        if (taskOf[msg.sender] != 0) revert HoldsTask(taskOf[msg.sender]);

        uint64 deadline = uint64(block.timestamp) + o.terms.deliveryPeriod;
        o.status = Status.TAKEN;
        o.worker = msg.sender;
        o.deadline = deadline;
        o.engagementsBefore = Engagements(engagements).lastEngagementId();
        taskOf[msg.sender] = offerId;
        emit OfferTaken(offerId, msg.sender, deadline);
    }

    /// @notice The worker gives the task back, also after the deadline
    function giveBack(uint256 offerId) external {
        Offer storage o = _offers[offerId];
        _requireStatus(o, Status.TAKEN);
        if (msg.sender != o.worker) revert NotWorker(msg.sender);
        delete taskOf[msg.sender];
        _reopen(offerId, o);
        emit OfferGivenBack(offerId, msg.sender);
    }

    /*//////////////////////////////////////////////////////////////
                            DELIVER AND REVIEW
    //////////////////////////////////////////////////////////////*/
    /// @notice The worker links the engagement they submitted for this task
    /// @dev An engagement serves one offer only: it must be newer than the taking, and the worker cannot take another
    ///      task before delivering this one, so every later taking leaves this engagement behind
    function deliver(uint256 offerId, uint256 engagementId) external {
        Offer storage o = _offers[offerId];
        _requireStatus(o, Status.TAKEN);
        if (msg.sender != o.worker) revert NotWorker(msg.sender);
        if (block.timestamp > o.deadline) revert DeadlinePassed();
        (uint256 typeId, address participant,,,,,,,,) = Engagements(o.terms.engagements).getEngagement(engagementId);
        if (participant != msg.sender || typeId != o.terms.actionTypeId || engagementId <= o.engagementsBefore) {
            revert EngagementMismatch(engagementId);
        }
        o.status = Status.DELIVERED;
        o.engagementId = engagementId;
        delete taskOf[msg.sender]; // Free to take another task while the jury decides
        emit OfferDelivered(offerId, msg.sender, engagementId);
    }

    /// @notice Anyone opens the offer again when the worker missed the deadline or was finally rejected
    function reopen(uint256 offerId) external {
        Offer storage o = _offers[offerId];
        address worker = o.worker;
        _endFailedTask(o);
        _reopen(offerId, o);
        emit OfferReopened(offerId, worker, msg.sender);
    }

    /// @notice Anyone starts the review once the jury's approval is final
    function startReview(uint256 offerId) external {
        Offer storage o = _offers[offerId];
        _requireStatus(o, Status.DELIVERED);
        (bool isFinal, bool approved) = _outcome(o);
        if (!isFinal || !approved) revert NotFinallyApproved(o.engagementId);
        uint64 reviewEnds = uint64(block.timestamp) + o.terms.reviewPeriod;
        o.status = Status.REVIEW;
        o.reviewEnds = reviewEnds;
        emit ReviewStarted(offerId, msg.sender, reviewEnds);
    }

    /// @notice The funder accepts the work: the worker is paid now
    function accept(uint256 offerId, uint256 positionTokenId) external nonReentrant {
        Offer storage o = _offers[offerId];
        _checkManager(o, positionTokenId);
        _requireStatus(o, Status.REVIEW);
        _close(offerId, o, Closing.ACCEPTED, true);
    }

    /// @notice The funder objects with evidence and takes the work to the arbitrator. The caller pays the fee; any
    ///         excess is returned
    function object(uint256 offerId, string calldata evidenceURI, uint256 positionTokenId)
        external
        payable
        nonReentrant
    {
        Offer storage o = _offers[offerId];
        _checkManager(o, positionTokenId);
        _requireStatus(o, Status.REVIEW);
        if (block.timestamp > o.reviewEnds) revert DeadlinePassed();
        if (bytes(evidenceURI).length == 0) revert MissingURI();
        uint256 cost = arbitrationCost(offerId);
        if (msg.value < cost) revert FeeUnderpaid(cost, msg.value);

        o.status = Status.DISPUTED;
        o.disputedAt = uint64(block.timestamp);
        IArbitratorV2 arb = IArbitratorV2(o.terms.arbitrator);
        uint256 disputeId = arb.createDispute{value: cost}(2, o.terms.arbitratorExtraData);
        o.disputeId = disputeId;
        _disputeOffer[address(arb)][disputeId] = offerId;
        emit OfferDisputed(offerId, disputeId, msg.sender);
        emit DisputeRequest(arb, disputeId, offerId, 0, o.terms.descriptionURI);
        emit Evidence(arb, offerId, msg.sender, evidenceURI);

        if (msg.value > cost) {
            (bool ok,) = msg.sender.call{value: msg.value - cost}("");
            if (!ok) revert RefundFailed();
        }
    }

    /// @notice The worker, or whoever can object, adds evidence while the dispute is open
    function submitEvidence(uint256 offerId, string calldata evidenceURI, uint256 positionTokenId) external {
        Offer storage o = _offers[offerId];
        if (msg.sender != o.worker) _checkManager(o, positionTokenId);
        _requireStatus(o, Status.DISPUTED);
        if (bytes(evidenceURI).length == 0) revert MissingURI();
        emit Evidence(IArbitratorV2(o.terms.arbitrator), offerId, msg.sender, evidenceURI);
    }

    /// @inheritdoc IArbitrableV2
    /// @dev Only records the outcome: a token that refuses the transfer cannot block the arbitrator
    function rule(uint256 disputeId, uint256 ruling) external override nonReentrant {
        uint256 offerId = _disputeOffer[msg.sender][disputeId];
        if (offerId == 0) revert NotArbitrator(msg.sender);
        Offer storage o = _offers[offerId];
        _requireStatus(o, Status.DISPUTED);
        // Past the timeout the worker is already owed the payment: a late ruling cannot change that
        bool forWorker = ruling != RULING_FOR_FUNDER || block.timestamp > o.disputedAt + ARBITRATION_TIMEOUT;
        o.status = forWorker ? Status.RULED_WORKER : Status.RULED_FUNDER;
        emit Ruling(IArbitratorV2(msg.sender), disputeId, ruling);
        emit OfferRuled(offerId, disputeId, forWorker);
    }

    /*//////////////////////////////////////////////////////////////
                             SETTLE AND CANCEL
    //////////////////////////////////////////////////////////////*/
    /// @notice Anyone sends the money where it belongs: after a ruling, an unanswered review or a silent arbitrator
    function settle(uint256 offerId) external nonReentrant {
        Offer storage o = _offers[offerId];
        Status s = o.status;
        if (s == Status.REVIEW) {
            _requireAfter(o.reviewEnds);
            _close(offerId, o, Closing.SILENCE, true);
        } else if (s == Status.DISPUTED) {
            _requireAfter(o.disputedAt + ARBITRATION_TIMEOUT);
            _close(offerId, o, Closing.ARBITRATOR_SILENT, true);
        } else if (s == Status.RULED_WORKER || s == Status.RULED_FUNDER) {
            _close(offerId, o, Closing.RULING, s == Status.RULED_WORKER);
        } else {
            revert InvalidStatus(s);
        }
    }

    /// @notice The funder takes the whole payment back: while nobody holds the task, after a missed deadline or after
    ///         the work was finally rejected
    function cancel(uint256 offerId, uint256 positionTokenId) external nonReentrant {
        Offer storage o = _offers[offerId];
        _checkManager(o, positionTokenId);
        if (o.status != Status.OPEN) _endFailedTask(o);
        _close(offerId, o, Closing.CANCELLED, false);
    }

    /*//////////////////////////////////////////////////////////////
                                   VIEWS
    //////////////////////////////////////////////////////////////*/
    /// @notice The whole offer (status NONE if it does not exist)
    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return _offers[offerId];
    }

    /// @notice Native cost of objecting to an offer
    function arbitrationCost(uint256 offerId) public view returns (uint256) {
        Terms storage t = _offers[offerId].terms;
        return IArbitratorV2(t.arbitrator).arbitrationCost(t.arbitratorExtraData);
    }

    /*//////////////////////////////////////////////////////////////
                                 INTERNAL
    //////////////////////////////////////////////////////////////*/
    /// @dev Treasury offers: a permitted position or the authority. Members' offers: only that member.
    ///      Nobody decides about work they did
    function _checkManager(Offer storage o, uint256 positionTokenId) internal {
        if (o.terms.fromTreasury) {
            _checkPermitted(positionTokenId);
            if (msg.sender == o.worker) revert OwnTask();
        } else if (msg.sender != o.terms.funder) {
            revert NotFunder(msg.sender);
        }
    }

    function _requireStatus(Offer storage o, Status expected) internal view {
        if (o.status != expected) revert InvalidStatus(o.status);
    }

    function _requireAfter(uint256 time) internal view {
        if (block.timestamp <= time) revert TooEarly(time);
    }

    /// @dev A rejection is not final while the worker can appeal it
    function _outcome(Offer storage o) internal view returns (bool isFinal, bool approved) {
        Engagements engagements = Engagements(o.terms.engagements);
        isFinal = engagements.isFinal(o.engagementId);
        (,,, Types.EngagementStatus s,,,,,,) = engagements.getEngagement(o.engagementId);
        approved = s == Types.EngagementStatus.Approved;
    }

    /// @dev Passes when the worker missed the deadline, which frees their place, or was finally rejected
    function _endFailedTask(Offer storage o) internal {
        if (o.status == Status.TAKEN) {
            _requireAfter(o.deadline);
            delete taskOf[o.worker];
        } else {
            _requireStatus(o, Status.DELIVERED); // Their place was freed on delivery: they may hold another task
            (bool isFinal, bool approved) = _outcome(o);
            if (!isFinal || approved) revert NotFinallyRejected(o.engagementId);
        }
    }

    function _reopen(uint256 offerId, Offer storage o) internal {
        cannotTakeAgain[offerId][o.worker] = true;
        o.status = Status.OPEN;
        delete o.worker;
        delete o.deadline;
        delete o.engagementsBefore;
        delete o.engagementId;
    }

    /// @dev The only way money leaves. A closed offer has no way back to another status
    function _close(uint256 offerId, Offer storage o, Closing how, bool toWorker) internal {
        address to = toWorker ? o.worker : o.terms.funder;
        if (!toWorker && o.terms.fromTreasury) {
            to = communityRegistry.getCommunityModules(communityId).treasuryVault;
            if (to == address(0)) revert Errors.ZeroAddress();
        }
        uint256 amount = o.terms.amount;
        o.status = toWorker ? Status.PAID : Status.REFUNDED;
        emit OfferClosed(offerId, how, to, amount, msg.sender);
        IERC20(o.terms.currency).safeTransfer(to, amount);
    }

    /// @notice Stop publishing and taking. Everything that closes an offer keeps working
    function pause() external restricted {
        _pause();
    }

    function unpause() external restricted {
        _unpause();
    }
}
