// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IModuleProduct} from "./interfaces/IModuleProduct.sol";
import {IDisputeReceiver} from "./interfaces/IDisputeReceiver.sol";
import {IStoreAddon} from "./interfaces/IStoreAddon.sol";
import {IParamController} from "./interfaces/IParamController.sol";
import {IStoreCatalog} from "./interfaces/IStoreCatalog.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {SBTPermissioned} from "./SBTPermissioned.sol";
import {CommerceDisputes} from "./CommerceDisputes.sol";
import {RevenueRouter} from "./RevenueRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Errors} from "../libs/Errors.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title Marketplace
 * @notice Checkout of the community store: every offer belongs to the community and is paid in USDC
 * @dev Handles orders, escrow, delivery, settlement, claims and disputes. Offers and stock live in StoreCatalog.
 *
 * Key Features:
 * - Units are taken from and returned to the catalog; money is held only here
 * - Orders are delivered by holders of the offer's delivery position type, or whoever the AccessManager allows
 * - The buyer cancels if delivery does not happen in the community period
 * - Every paid order can be claimed: 3 days from delivery by default, or from the start of a provider resource until
 *   that long after its end. The community answers, the external jury decides what is not agreed, silence loses
 * - Add-ons approved in the catalog create orders without USDC from what they set aside
 * - Revenue routing through the cohort system via RevenueRouter
 */
contract Marketplace is IDisputeReceiver, ReentrancyGuard, SBTPermissioned, Pausable {
    using SafeERC20 for IERC20;

    // ============ Constants ============

    uint256 public constant BPS_DENOMINATOR = 10_000;

    // Settlement outcomes for stock provider callbacks
    uint8 public constant OUTCOME_PAID = 1;
    uint8 public constant OUTCOME_REFUNDED = 2;

    /// @dev ParamController key: seconds the community has to mark an order delivered (0 = default)
    bytes32 internal constant STORE_DELIVERY_PERIOD = keccak256("STORE_DELIVERY_PERIOD");
    uint256 internal constant DEFAULT_DELIVERY_PERIOD = 14 days;

    /// @dev ParamController keys: seconds to claim an order, and to answer a claim or an offer (0 = default)
    bytes32 internal constant STORE_CLAIM_WINDOW = keccak256("STORE_CLAIM_WINDOW");
    bytes32 internal constant STORE_CLAIM_ANSWER_PERIOD = keccak256("STORE_CLAIM_ANSWER_PERIOD");
    uint256 internal constant DEFAULT_CLAIM_PERIOD = 3 days;
    /// @dev The self-service refund policy has its own window from delivery, whatever the claim window is
    uint256 internal constant POLICY_REFUND_WINDOW = 3 days;

    /// @dev Gas forwarded to an add-on callback
    uint256 internal constant ADDON_CALLBACK_GAS = 200_000;
    /// @dev Gas that must remain besides the callback allowance so the closing transaction can always finish
    uint256 private constant CALLBACK_RESERVE_GAS = 50_000;

    // ============ Types ============

    enum OrderStatus {
        NONE,
        ESCROWED, // Payment held, awaiting delivery
        FULFILLED, // Delivered, claim window active
        DISPUTED, // Claim at the external jury
        SETTLED, // Funds released to the community via RevenueRouter
        REFUNDED, // Funds returned to buyer
        CANCELLED, // Cancelled, or partially refunded
        CLAIMED // Claimed by the buyer, awaiting an answer
    }

    struct Order {
        uint256 orderId;
        uint256 offerId;
        address buyer;
        uint64 createdAt;
        OrderStatus status;
        uint16 refundedBps; // Share returned to the buyer once closed
        address addon; // Add-on that created the order (0 = paid in USDC)
        uint64 fulfilledAt; // When marked delivered (0 if never)
        address deliveredBy; // Who marked it (0 when the stock provider did)
        uint64 deliverBy; // Buyer may cancel after this (0 = the stock provider owns cancellation)
        uint256 amount; // USDC in escrow (0 for add-on orders)
        uint256 resourceId; // Provider resource (e.g. reservationId for housing)
        uint256 disputeId; // CommerceDisputes ID (0 if none)
        uint32 claimWindow; // Deadlines captured when the order is created
        uint32 answerPeriod;
        uint64 startsAt; // Provider resource dates (0 for other offers)
        uint64 endsAt;
    }

    struct Claim {
        uint256 amount; // USDC the buyer asks back (0 = never claimed)
        uint256 offer; // Community counteroffer (0 = none)
        uint64 deadline; // For whoever has to answer: the community, or the buyer once there is an offer
        string evidenceURI;
        address representative; // Who answered for the community with an offer or by going to the jury
    }

    /// @notice How a claim was closed
    enum ClaimEnd {
        ACCEPTED, // by the community
        OFFER_ACCEPTED, // by the buyer
        COMMUNITY_SILENT,
        BUYER_SILENT,
        JURY
    }

    // ============ State ============

    uint256 public immutable communityId;
    /// @notice The only payment token of the store
    address public immutable usdc;
    /// @notice Offers and stock of this store
    IStoreCatalog public immutable catalog;
    IParamController public immutable paramController;

    mapping(uint256 => Order) internal _orders;
    mapping(uint256 => Claim) internal _claims;
    uint256 public nextOrderId = 1;

    /// @dev Policy captured when the order is created; later offer policy changes never alter paid orders
    mapping(uint256 => uint16) public orderPolicies;

    /// @dev Keyed by disputes module: a replacement module numbering its disputes from 1 cannot reach older ones
    mapping(address => mapping(uint256 => uint256)) public disputeToOrder; // module => disputeId => orderId

    // Provider resource lookup: provider => resourceId => orderId (used by provider-initiated calls)
    mapping(address => mapping(uint256 => uint256)) public productResourceOrder;

    // Module references
    CommerceDisputes public commerceDisputes;
    RevenueRouter public revenueRouter;

    // ============ Events ============

    event OrderCreated(
        uint256 indexed orderId,
        uint256 indexed offerId,
        address indexed buyer,
        uint256 amount,
        address addon,
        uint256 listPrice,
        uint64 deliverBy
    );

    /// @notice `deliveredBy` is 0 when the stock provider fulfilled the order
    event OrderFulfilled(uint256 indexed orderId, address indexed deliveredBy, uint64 fulfilledAt);

    event OrderClaimed(
        uint256 indexed orderId, address indexed buyer, uint256 amount, string evidenceURI, uint64 answerBy
    );

    event OrderClaimOffered(uint256 indexed orderId, address indexed responder, uint256 offer, uint64 answerBy);

    /// @notice `by` is who sent the closing transaction
    event OrderClaimClosed(uint256 indexed orderId, ClaimEnd how, uint256 refundAmount, address by);

    event OrderDisputeOpened(uint256 indexed orderId, uint256 indexed disputeId);

    event OrderDisputeCancelled(uint256 indexed orderId, uint256 indexed disputeId, uint64 answerBy);

    event OrderDisputeResolved(
        uint256 indexed orderId,
        uint256 indexed disputeId,
        uint8 outcome,
        address deliveredBy,
        address buyer,
        uint256 communityId
    );

    event OrderSettled(uint256 indexed orderId, uint256 amount);
    event OrderRefunded(uint256 indexed orderId, uint256 amount);
    event OrderCancelled(uint256 indexed orderId, uint256 refundAmount, uint256 routedAmount);

    event AddonNotificationFailed(uint256 indexed orderId, address indexed addon);

    // ============ Errors ============

    error OrderNotFound(uint256 orderId);
    error InvalidStatus(OrderStatus current, OrderStatus required);
    error RoutingUnavailable();
    error PriceAboveMax(uint256 price, uint256 maxPrice);
    error NoRefundPolicy();
    error NoArbitrator();
    error FeeUnderpaid(uint256 required, uint256 sent);
    error RefundFailed();
    error OnlyBuyer();
    error DeliveryPeriodActive();
    error DeliveryPeriodExpired();
    error NotCancellable();
    error InsufficientCallbackGas();
    error ClaimWindowClosed();
    error ClaimWindowActive();
    error ClaimDeadlinePassed();
    error ClaimAlreadyAnswered();
    error NoClaimOffer();
    error OwnClaim();
    error InvalidAmount(uint256 amount, uint256 limit);

    // ============ Modifiers ============

    modifier orderExists(uint256 orderId) {
        _requireOrder(orderId);
        _;
    }

    // ============ Constructor ============

    constructor(
        address manager,
        address _commerceDisputes,
        address _revenueRouter,
        uint256 _communityId,
        address _usdc,
        address _paramController,
        address _catalog
    )
        AccessManaged(manager)
        // a zero catalog is reported as ZeroAddress by the base
        SBTPermissioned(_catalog == address(0) ? address(0) : address(IStoreCatalog(_catalog).permissions()))
    {
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        if (_usdc == address(0) || _paramController == address(0) || _catalog == address(0)) {
            revert Errors.ZeroAddress();
        }
        if (IStoreCatalog(_catalog).communityId() != _communityId) {
            revert Errors.InvalidInput("Catalog of another community");
        }
        commerceDisputes = CommerceDisputes(payable(_commerceDisputes));
        revenueRouter = RevenueRouter(_revenueRouter);
        communityId = _communityId;
        usdc = _usdc;
        catalog = IStoreCatalog(_catalog);
        paramController = IParamController(_paramController);
    }

    // ============ Admin Functions ============

    function setCommerceDisputes(address _commerceDisputes) external restricted {
        commerceDisputes = CommerceDisputes(payable(_commerceDisputes));
    }

    function setRevenueRouter(address _revenueRouter) external restricted {
        revenueRouter = RevenueRouter(_revenueRouter);
    }

    // ============ Add-on orders ============

    /**
     * @notice An active add-on creates an order without USDC, from its set-aside units or through the offer's provider
     * @return orderId The created order
     * @return listPrice USDC price the order would have cost, for the add-on to account for
     */
    function createAddonOrder(uint256 offerId, address buyer, bytes calldata params)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 orderId, uint256 listPrice)
    {
        if (buyer == address(0)) revert Errors.ZeroAddress();
        // the catalog only takes from the caller's own set-aside, and only if it is an active add-on
        (IStoreCatalog.OfferTerms memory terms, uint16 refundBps) =
            catalog.takeUnit(offerId, msg.sender);
        listPrice = _calculatePrice(terms, params);

        orderId = _createOrder(offerId, terms, buyer, msg.sender, 0, listPrice, params);
        orderPolicies[orderId] = refundBps;
    }

    // ============ Purchase & Escrow ============

    /**
     * @notice Buy one unit of an offer, paid in USDC
     * @param offerId The offer to purchase
     * @param params Provider-specific parameters (e.g. dates for housing)
     * @param maxPrice Refuse to pay more than this
     * @return orderId The created order ID
     */
    function purchase(uint256 offerId, bytes calldata params, uint256 maxPrice)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 orderId)
    {
        (IStoreCatalog.OfferTerms memory terms, uint16 refundBps) =
            catalog.takeUnit(offerId, address(0));
        // Fail closed: never create escrow that cannot be routed to the waterfall later
        if (address(revenueRouter) == address(0) || !revenueRouter.supportedTokens(usdc)) {
            revert RoutingUnavailable();
        }
        uint256 price = _calculatePrice(terms, params);
        if (price > maxPrice) revert PriceAboveMax(price, maxPrice);

        // Pull payment into escrow
        IERC20(usdc).safeTransferFrom(msg.sender, address(this), price);

        orderId = _createOrder(offerId, terms, msg.sender, address(0), price, price, params);
        orderPolicies[orderId] = refundBps;
    }

    /// @dev Provider `consume` (if any) and order record; payment and stock are already taken
    function _createOrder(
        uint256 offerId,
        IStoreCatalog.OfferTerms memory offer,
        address buyer,
        address addon,
        uint256 amount,
        uint256 listPrice,
        bytes calldata params
    ) internal returns (uint256 orderId) {
        orderId = nextOrderId++;
        uint256 resourceId = 0;
        uint64 deliverBy = 0;
        uint64 startsAt = 0;
        uint64 endsAt = 0;
        if (offer.stockType == IStoreCatalog.StockType.PROVIDER) {
            address provider = offer.provider;
            resourceId = IModuleProduct(provider).consume(offer.productId, buyer, params, amount, orderId);
            if (resourceId != 0) productResourceOrder[provider][resourceId] = orderId;
            (startsAt, endsAt) = IModuleProduct(provider).resourcePeriod(resourceId);
            // Dates in the past still leave a whole window from the purchase
            if (endsAt < block.timestamp) endsAt = uint64(block.timestamp);
        } else {
            uint256 period = paramController.getUint256(communityId, STORE_DELIVERY_PERIOD);
            deliverBy = uint64(block.timestamp + (period == 0 ? DEFAULT_DELIVERY_PERIOD : period));
        }

        _orders[orderId] = Order({
            orderId: orderId,
            offerId: offerId,
            buyer: buyer,
            createdAt: uint64(block.timestamp),
            status: OrderStatus.ESCROWED,
            refundedBps: 0,
            addon: addon,
            fulfilledAt: 0,
            deliveredBy: address(0),
            deliverBy: deliverBy,
            amount: amount,
            resourceId: resourceId,
            disputeId: 0,
            claimWindow: _claimPeriod(STORE_CLAIM_WINDOW),
            answerPeriod: _claimPeriod(STORE_CLAIM_ANSWER_PERIOD),
            startsAt: startsAt,
            endsAt: endsAt
        });

        emit OrderCreated(orderId, offerId, buyer, amount, addon, listPrice, deliverBy);
    }

    /// @dev ParamController bounds these to 30 days
    function _claimPeriod(bytes32 key) internal view returns (uint32) {
        uint256 period = paramController.getUint256(communityId, key);
        return uint32(period == 0 ? DEFAULT_CLAIM_PERIOD : period);
    }

    /**
     * @notice Final price: provider quote for provider offers, else the offer base price
     */
    function _calculatePrice(IStoreCatalog.OfferTerms memory offer, bytes calldata params)
        internal
        view
        returns (uint256 finalPrice)
    {
        finalPrice = offer.basePrice;
        if (offer.stockType == IStoreCatalog.StockType.PROVIDER) {
            finalPrice = IModuleProduct(offer.provider).quote(offer.productId, params, finalPrice);
        }
        // A zero-amount order could never settle (the router rejects zero), so it is refused up front
        if (finalPrice == 0) revert Errors.InvalidInput("Zero price");
    }

    // ============ Order Fulfillment ============

    /**
     * @notice A holder of the offer's delivery position marks the order delivered
     * @dev Starts the claim window (provider orders keep the one their dates set). Refused once the buyer may
     *      already cancel for non-delivery
     */
    function markOrderDelivered(uint256 orderId, uint256 positionTokenId) external orderExists(orderId) {
        Order storage order = _orders[orderId];
        bytes32 role = catalog.offerTerms(order.offerId).deliveryRole;
        _checkPermittedBy(positionTokenId, ISBTPermissions.RequirementKind.POSITION, role);
        _requireStatus(order, OrderStatus.ESCROWED);
        if (order.deliverBy != 0 && block.timestamp > order.deliverBy) revert DeliveryPeriodExpired();

        order.deliveredBy = msg.sender;
        _markFulfilled(orderId, order);
    }

    /// @notice Buyer recovers the full payment of an order not marked delivered within the community period
    function cancelUndeliveredOrder(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        _requireBuyer(order);
        _requireStatus(order, OrderStatus.ESCROWED);
        if (order.deliverBy == 0) revert NotCancellable();
        if (block.timestamp <= order.deliverBy) revert DeliveryPeriodActive();

        _close(orderId, order, OrderStatus.CANCELLED, uint16(BPS_DENOMINATOR), order.amount, false);
    }

    /**
     * @notice Settle an order nobody claimed once its claim window, and any policy refund window, have passed
     * @dev Permissionless; funds go only through the RevenueRouter. Provider orders settle even if never delivered
     */
    function settleOrder(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        if (!_isClaimableStatus(order)) revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        if (!_windowsClosed(orderId, order)) revert ClaimWindowActive();

        _close(orderId, order, OrderStatus.SETTLED, 0, 0, true);
    }

    /**
     * @notice Buyer takes the offer's refund policy remedy without any claim
     * @dev Buyer only, FULFILLED order within 3 days of delivery. Refunds
     *      `amount * refundBps / 10000` and routes the remainder 100% to the RevenueRouter.
     */
    function claimPolicyRefund(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        _requireBuyer(order);
        _requireStatus(order, OrderStatus.FULFILLED);
        if (block.timestamp > order.fulfilledAt + POLICY_REFUND_WINDOW) revert ClaimWindowClosed();

        uint16 refundBps = orderPolicies[orderId];
        if (refundBps == 0) revert NoRefundPolicy();

        OrderStatus status = refundBps == BPS_DENOMINATOR ? OrderStatus.REFUNDED : OrderStatus.CANCELLED;
        _close(orderId, order, status, refundBps, (order.amount * refundBps) / BPS_DENOMINATOR, true);
    }

    /**
     * @notice Provider-initiated fulfilment (e.g. housing check-out) of an escrowed order
     * @dev Only the offer's own stock provider can call, for its own resource. Records the delivery.
     */
    function fulfillFromProduct(uint256 resourceId) external {
        uint256 orderId = productResourceOrder[msg.sender][resourceId];
        if (orderId == 0) revert OrderNotFound(orderId);

        Order storage order = _orders[orderId];
        _requireStatus(order, OrderStatus.ESCROWED);

        _markFulfilled(orderId, order);
    }

    /**
     * @notice Provider-initiated cancellation of an escrowed order (e.g. guest cancels a housing reservation)
     * @dev Only the offer's stock provider can call, for its own resource. Refunds `refundBps` of the escrow
     *      to the buyer and routes the remainder to the community.
     */
    function cancelFromProduct(uint256 resourceId, uint256 refundBps)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 refundAmount)
    {
        uint256 orderId = productResourceOrder[msg.sender][resourceId];
        if (orderId == 0) revert OrderNotFound(orderId);
        if (refundBps > BPS_DENOMINATOR) revert Errors.InvalidInput("refundBps above 100%");

        Order storage order = _orders[orderId];
        _requireStatus(order, OrderStatus.ESCROWED);

        // The provider started this, so it is not called back
        refundAmount = (order.amount * refundBps) / BPS_DENOMINATOR;
        _close(orderId, order, OrderStatus.CANCELLED, uint16(refundBps), refundAmount, false);
    }

    function _markFulfilled(uint256 orderId, Order storage order) internal {
        order.status = OrderStatus.FULFILLED;
        order.fulfilledAt = uint64(block.timestamp);
        emit OrderFulfilled(orderId, order.deliveredBy, order.fulfilledAt);
    }

    /**
     * @dev The only way an order reaches a final state. Conservation: refund + routed == amount. 100% of what the
     *      buyer does not get back goes to the RevenueRouter waterfall. Every status but SETTLED restores the unit,
     *      except a partly refunded claim.
     *      The add-on is notified last, after all state and transfers.
     */
    function _close(
        uint256 orderId,
        Order storage order,
        OrderStatus status,
        uint16 refundBps,
        uint256 refundAmount,
        bool tellProvider
    ) internal {
        IStoreCatalog.OfferTerms memory offer = catalog.offerTerms(order.offerId);
        uint256 amount = order.amount;
        uint256 routedAmount = amount - refundAmount;
        address addon = order.addon;

        order.status = status;
        order.refundedBps = refundBps;
        if (status == OrderStatus.REFUNDED || (status == OrderStatus.CANCELLED && _claims[orderId].amount == 0)) {
            catalog.restoreUnit(order.offerId, addon);
        }

        if (refundAmount > 0) {
            IERC20(usdc).safeTransfer(order.buyer, refundAmount);
        }
        if (routedAmount > 0) {
            IERC20(usdc).forceApprove(address(revenueRouter), routedAmount);
            // The offer's cohortTag gives that cohort first claim on the investor pool (0 = all cohorts)
            revenueRouter.routeRevenue(usdc, routedAmount, offer.cohortTag);
        }
        if (tellProvider && offer.stockType == IStoreCatalog.StockType.PROVIDER) {
            IModuleProduct(offer.provider).onOrderSettled(
                offer.productId,
                order.resourceId,
                status == OrderStatus.REFUNDED ? OUTCOME_REFUNDED : OUTCOME_PAID
            );
        }

        if (status == OrderStatus.SETTLED) {
            emit OrderSettled(orderId, amount);
        } else if (status == OrderStatus.REFUNDED) {
            emit OrderRefunded(orderId, refundAmount);
        } else {
            emit OrderCancelled(orderId, refundAmount, routedAmount);
        }

        if (addon != address(0)) _notifyAddon(orderId, addon, status, refundBps);
    }

    /// @dev A reverting or gas-hungry add-on never blocks a closing order. The gas floor stops a caller from
    ///      skipping the notification of a healthy add-on by starving it.
    function _notifyAddon(uint256 orderId, address addon, OrderStatus status, uint16 refundBps) internal {
        if (gasleft() < ADDON_CALLBACK_GAS + ADDON_CALLBACK_GAS / 63 + CALLBACK_RESERVE_GAS) {
            revert InsufficientCallbackGas();
        }
        try IStoreAddon(addon).onOrderClosed{gas: ADDON_CALLBACK_GAS}(orderId, uint8(status), refundBps) {}
        catch {
            emit AddonNotificationFailed(orderId, addon);
        }
    }

    // ============ Internal checks ============

    function _requireOrder(uint256 orderId) internal view {
        if (_orders[orderId].orderId == 0) revert OrderNotFound(orderId);
    }

    function _requireBuyer(Order storage order) internal view {
        if (msg.sender != order.buyer) revert OnlyBuyer();
    }

    /// @dev Order under an open dispute of the calling disputes module
    function _disputedOrder(uint256 disputeId) internal view returns (uint256 orderId, Order storage order) {
        orderId = disputeToOrder[msg.sender][disputeId];
        if (orderId == 0) revert OrderNotFound(orderId);
        order = _orders[orderId];
        _requireStatus(order, OrderStatus.DISPUTED);
    }

    function _requireStatus(Order storage order, OrderStatus required) internal view {
        if (order.status != required) revert InvalidStatus(order.status, required);
    }

    // ============ Dispute Handling ============

    /**
     * @notice The buyer claims part or all of what the order paid, with evidence
     * @dev One claim per order. Not paused: it moves no funds and the window keeps running. Needs a jury to appeal to
     */
    function claimOrder(uint256 orderId, uint256 amount, string calldata evidenceURI)
        external
        nonReentrant
        orderExists(orderId)
    {
        Order storage order = _orders[orderId];
        _requireBuyer(order);
        if (!_isClaimableStatus(order)) revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        if (!_inClaimWindow(order)) revert ClaimWindowClosed();
        if (amount == 0 || amount > order.amount) revert InvalidAmount(amount, order.amount);
        if (commerceDisputes.arbitrator() == address(0)) revert NoArbitrator();

        uint64 answerBy = _answerBy(order);
        order.status = OrderStatus.CLAIMED;
        _claims[orderId] = Claim(amount, 0, answerBy, evidenceURI, address(0));
        emit OrderClaimed(orderId, order.buyer, amount, evidenceURI, answerBy);
    }

    /// @notice The community pays the claim. `positionTokenId` as in the other answers: 0 to act as authority
    function acceptClaim(uint256 orderId, uint256 positionTokenId)
        external
        nonReentrant
        orderExists(orderId)
        whenNotPaused
        sbtPermitted(positionTokenId)
    {
        (Order storage order, Claim storage claim) = _awaitingCommunity(orderId);
        _closeClaim(orderId, order, claim.amount, ClaimEnd.ACCEPTED);
    }

    /// @notice The community offers less than claimed. A refusal without an offer goes to the jury instead
    function offerClaim(uint256 orderId, uint256 offer, uint256 positionTokenId)
        external
        nonReentrant
        orderExists(orderId)
        sbtPermitted(positionTokenId)
    {
        (Order storage order, Claim storage claim) = _awaitingCommunity(orderId);
        if (offer == 0 || offer >= claim.amount) revert InvalidAmount(offer, claim.amount);

        uint64 answerBy = _answerBy(order);
        claim.offer = offer;
        claim.representative = msg.sender;
        claim.deadline = answerBy;
        emit OrderClaimOffered(orderId, msg.sender, offer, answerBy);
    }

    /**
     * @notice The community sends the claim to the jury with evidence, and pays the arbitration
     * @dev `msg.value` pays first; CommerceDisputes' community balance covers the rest
     */
    function sendClaimToJury(uint256 orderId, string calldata evidenceURI, uint256 positionTokenId)
        external
        payable
        nonReentrant
        orderExists(orderId)
        sbtPermitted(positionTokenId)
    {
        (Order storage order, Claim storage claim) = _awaitingCommunity(orderId);
        claim.representative = msg.sender;
        uint256 cost = commerceDisputes.arbitrationCost();
        _sendToJury(orderId, order, claim, evidenceURI, msg.value < cost ? msg.value : cost);
    }

    /// @notice The buyer takes the community's offer
    function acceptClaimOffer(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        (Order storage order, Claim storage claim) = _offeredToBuyer(orderId);
        _closeClaim(orderId, order, claim.offer, ClaimEnd.OFFER_ACCEPTED);
    }

    /// @notice The buyer refuses the offer: the jury decides and the buyer pays the whole arbitration
    function rejectClaimOffer(uint256 orderId, string calldata evidenceURI)
        external
        payable
        nonReentrant
        orderExists(orderId)
    {
        (Order storage order, Claim storage claim) = _offeredToBuyer(orderId);
        if (block.timestamp > claim.deadline) revert ClaimDeadlinePassed();
        uint256 cost = commerceDisputes.arbitrationCost();
        if (msg.value < cost) revert FeeUnderpaid(cost, msg.value);
        _sendToJury(orderId, order, claim, evidenceURI, cost);
    }

    /**
     * @notice Close a claim whose answer deadline passed: a silent community pays the claim, a silent buyer takes
     *         the offer. Permissionless
     */
    function closeExpiredClaim(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        _requireStatus(order, OrderStatus.CLAIMED);
        Claim storage claim = _claims[orderId];
        if (block.timestamp <= claim.deadline) revert ClaimWindowActive();

        if (claim.offer == 0) {
            _closeClaim(orderId, order, claim.amount, ClaimEnd.COMMUNITY_SILENT);
        } else {
            _closeClaim(orderId, order, claim.offer, ClaimEnd.BUYER_SILENT);
        }
    }

    function _sendToJury(
        uint256 orderId,
        Order storage order,
        Claim storage claim,
        string calldata evidenceURI,
        uint256 forwardValue
    ) internal {
        order.status = OrderStatus.DISPUTED;
        uint256 disputeId = commerceDisputes.openDispute{value: forwardValue}(
            CommerceDisputes.DisputeType.MARKETPLACE_ORDER,
            orderId,
            order.buyer,
            // The community answers for orders nobody marked delivered
            order.deliveredBy == address(0) ? revenueRouter.communityTreasuries() : order.deliveredBy,
            claim.amount,
            claim.evidenceURI,
            msg.sender,
            evidenceURI,
            claim.representative
        );
        order.disputeId = disputeId;
        disputeToOrder[address(commerceDisputes)][disputeId] = orderId;

        emit OrderDisputeOpened(orderId, disputeId);

        if (msg.value > forwardValue) {
            (bool ok,) = payable(msg.sender).call{value: msg.value - forwardValue}("");
            if (!ok) revert RefundFailed();
        }
    }

    /// @dev Pays `refund` to the buyer and the rest to the community. Only a full refund returns the unit
    function _closeClaim(uint256 orderId, Order storage order, uint256 refund, ClaimEnd how) internal {
        uint256 amount = order.amount;
        OrderStatus status = refund == 0
            ? OrderStatus.SETTLED
            : (refund == amount ? OrderStatus.REFUNDED : OrderStatus.CANCELLED);
        emit OrderClaimClosed(orderId, how, refund, msg.sender);
        _close(orderId, order, status, uint16((refund * BPS_DENOMINATOR) / amount), refund, true);
    }

    /// @dev A claim the community has not answered yet. Nobody answers their own claim
    function _awaitingCommunity(uint256 orderId) internal view returns (Order storage order, Claim storage claim) {
        order = _orders[orderId];
        _requireStatus(order, OrderStatus.CLAIMED);
        claim = _claims[orderId];
        if (claim.offer != 0) revert ClaimAlreadyAnswered();
        if (block.timestamp > claim.deadline) revert ClaimDeadlinePassed();
        if (msg.sender == order.buyer) revert OwnClaim();
    }

    function _offeredToBuyer(uint256 orderId) internal view returns (Order storage order, Claim storage claim) {
        order = _orders[orderId];
        _requireBuyer(order);
        _requireStatus(order, OrderStatus.CLAIMED);
        claim = _claims[orderId];
        if (claim.offer == 0) revert NoClaimOffer();
    }

    function _answerBy(Order storage order) internal view returns (uint64) {
        return uint64(block.timestamp) + order.answerPeriod;
    }

    /// @dev Provider orders (no delivery deadline) are claimed by their dates, delivered or not
    function _isClaimableStatus(Order storage order) internal view returns (bool) {
        return order.status == OrderStatus.FULFILLED
            || (order.status == OrderStatus.ESCROWED && order.deliverBy == 0);
    }

    /// @dev Last second a claim can be opened. Only meaningful for a claimable status
    function _claimEnd(Order storage order) internal view returns (uint256) {
        uint256 from = order.deliverBy == 0 ? order.endsAt : order.fulfilledAt;
        return from + order.claimWindow;
    }

    /// @dev Nothing is left for the buyer to do. Only meaningful for a claimable status
    function _windowsClosed(uint256 orderId, Order storage order) internal view returns (bool) {
        if (block.timestamp <= _claimEnd(order)) return false;
        return order.status != OrderStatus.FULFILLED || orderPolicies[orderId] == 0
            || block.timestamp > order.fulfilledAt + POLICY_REFUND_WINDOW;
    }

    function _inClaimWindow(Order storage order) internal view returns (bool) {
        return block.timestamp >= order.startsAt && block.timestamp <= _claimEnd(order);
    }

    /**
     * @notice IDisputeReceiver callback from CommerceDisputes (restricted to the disputes module)
     * @dev The jury picks one of two amounts: the claim, or the offer (0 without one). A refusal to rule leaves
     *      what silence would have: the side that went to the jury did not get its way
     */
    function onDisputeResolved(uint256 disputeId, uint8 outcomeValue) external override restricted nonReentrant whenNotPaused {
        (uint256 orderId, Order storage order) = _disputedOrder(disputeId);
        Claim storage claim = _claims[orderId];

        uint256 refund;
        if (outcomeValue == 1) {
            refund = claim.amount;
        } else if (outcomeValue == 2) {
            refund = claim.offer;
        } else if (outcomeValue == 3) {
            // Without an offer the community sent it; with one, the buyer did
            refund = claim.offer == 0 ? claim.amount : claim.offer;
        } else {
            revert Errors.InvalidInput("Unknown dispute outcome");
        }
        _closeClaim(orderId, order, refund, ClaimEnd.JURY);

        emit OrderDisputeResolved(orderId, disputeId, outcomeValue, order.deliveredBy, order.buyer, communityId);
    }

    /**
     * @notice IDisputeReceiver callback when governance cancels a dispute
     * @dev The claim reopens where it was, with a fresh deadline for whoever had to answer
     */
    function onDisputeCancelled(uint256 disputeId) external override restricted nonReentrant {
        (uint256 orderId, Order storage order) = _disputedOrder(disputeId);

        uint64 answerBy = _answerBy(order);
        order.status = OrderStatus.CLAIMED;
        order.disputeId = 0;
        _claims[orderId].deadline = answerBy;
        delete disputeToOrder[msg.sender][disputeId];

        emit OrderDisputeCancelled(orderId, disputeId, answerBy);
    }

    // ============ View Functions ============

    function getOrder(uint256 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    function getClaim(uint256 orderId) external view returns (Claim memory) {
        return _claims[orderId];
    }

    /// @notice Whether the buyer can open a claim now (a jury must also be configured)
    function canClaim(uint256 orderId) external view returns (bool) {
        Order storage order = _orders[orderId];
        return order.amount != 0 && _isClaimableStatus(order) && _inClaimWindow(order);
    }

    function canSettle(uint256 orderId) external view returns (bool) {
        Order storage order = _orders[orderId];
        return _isClaimableStatus(order) && _windowsClosed(orderId, order);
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
