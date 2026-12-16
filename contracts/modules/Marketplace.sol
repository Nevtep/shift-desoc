// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IModuleProduct} from "./interfaces/IModuleProduct.sol";
import {IDisputeReceiver} from "./interfaces/IDisputeReceiver.sol";
import {IStoreAddon} from "./interfaces/IStoreAddon.sol";
import {IParamController} from "./interfaces/IParamController.sol";
import {IStoreCatalog} from "./interfaces/IStoreCatalog.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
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
 * @dev Handles orders, escrow, delivery, settlement and disputes. Offers and stock live in StoreCatalog.
 *
 * Key Features:
 * - Units are taken from and returned to the catalog; money is held only here
 * - Orders are delivered by any holder of the offer's delivery position type
 * - Escrow with a 3-day dispute window; the buyer cancels if delivery does not happen in the community period
 * - Add-ons approved in the catalog create orders without USDC from what they set aside
 * - Revenue routing through the cohort system via RevenueRouter
 */
contract Marketplace is IDisputeReceiver, ReentrancyGuard, AccessManaged, Pausable {
    using SafeERC20 for IERC20;

    // ============ Constants ============

    uint256 public constant DISPUTE_WINDOW = 3 days;
    uint256 public constant BPS_DENOMINATOR = 10_000;

    // Settlement outcomes for stock provider callbacks
    uint8 public constant OUTCOME_PAID = 1;
    uint8 public constant OUTCOME_REFUNDED = 2;

    /// @dev ParamController key: seconds the community has to mark an order delivered (0 = default)
    bytes32 internal constant STORE_DELIVERY_PERIOD = keccak256("STORE_DELIVERY_PERIOD");
    uint256 internal constant DEFAULT_DELIVERY_PERIOD = 14 days;

    /// @dev Gas forwarded to an add-on callback
    uint256 internal constant ADDON_CALLBACK_GAS = 200_000;
    /// @dev Gas that must remain besides the callback allowance so the closing transaction can always finish
    uint256 private constant CALLBACK_RESERVE_GAS = 50_000;

    // ============ Types ============

    enum OrderStatus {
        NONE,
        ESCROWED, // Payment held, awaiting delivery
        FULFILLED, // Delivered, dispute window active
        DISPUTED, // Buyer opened dispute
        SETTLED, // Funds released to the community via RevenueRouter
        REFUNDED, // Funds returned to buyer
        CANCELLED // Cancelled, or partially refunded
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
    }

    // ============ State ============

    uint256 public immutable communityId;
    /// @notice The only payment token of the store
    address public immutable usdc;
    /// @notice Community SBT that records positions (the catalog's)
    ISBTPermissions public immutable permissions;
    /// @notice Offers and stock of this store
    IStoreCatalog public immutable catalog;
    IParamController public immutable paramController;

    mapping(uint256 => Order) internal _orders;
    uint256 public nextOrderId = 1;

    /// @dev Policy captured when the order is created; later offer policy changes never alter paid orders
    mapping(uint256 => IStoreCatalog.RefundPolicy) public orderPolicies;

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

    event OrderDisputeOpened(uint256 indexed orderId, uint256 indexed disputeId);

    event OrderDisputeCancelled(uint256 indexed orderId, uint256 indexed disputeId);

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
    error DisputeWindowClosed();
    error DisputeWindowActive();
    error OnlyBuyer();
    error NotPositionHolder();
    error DeliveryPeriodActive();
    error DeliveryPeriodExpired();
    error NotCancellable();
    error InsufficientCallbackGas();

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
    ) AccessManaged(manager) {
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
        permissions = IStoreCatalog(_catalog).permissions();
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
        (IStoreCatalog.OfferTerms memory terms, IStoreCatalog.RefundPolicy memory policy) =
            catalog.takeUnit(offerId, msg.sender);
        listPrice = _calculatePrice(terms, params);

        orderId = _createOrder(offerId, terms, buyer, msg.sender, 0, listPrice, params);
        orderPolicies[orderId] = policy;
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
        (IStoreCatalog.OfferTerms memory terms, IStoreCatalog.RefundPolicy memory policy) =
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
        orderPolicies[orderId] = policy;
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
        if (offer.stockType == IStoreCatalog.StockType.PROVIDER) {
            address provider = offer.provider;
            resourceId = IModuleProduct(provider).consume(offer.productId, buyer, params, amount, orderId);
            if (resourceId != 0) productResourceOrder[provider][resourceId] = orderId;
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
            disputeId: 0
        });

        emit OrderCreated(orderId, offerId, buyer, amount, addon, listPrice, deliverBy);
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
     * @dev Starts the 3-day dispute window. Refused once the buyer may already cancel for non-delivery
     */
    function markOrderDelivered(uint256 orderId, uint256 positionTokenId) external orderExists(orderId) {
        Order storage order = _orders[orderId];
        bytes32 role = catalog.offerTerms(order.offerId).deliveryRole;
        if (!permissions.holds(msg.sender, positionTokenId, ISBTPermissions.RequirementKind.POSITION, role)) {
            revert NotPositionHolder();
        }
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

        _close(orderId, order, OrderStatus.CANCELLED, uint16(BPS_DENOMINATOR), false);
    }

    /**
     * @notice Settle order after dispute window expires
     * @dev Permissionless once the window has passed; funds go only through the RevenueRouter
     */
    function settleOrder(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        _requireStatus(order, OrderStatus.FULFILLED);

        // Ensure dispute window has passed
        if (block.timestamp <= order.fulfilledAt + DISPUTE_WINDOW) {
            revert DisputeWindowActive();
        }

        _close(orderId, order, OrderStatus.SETTLED, 0, true);
    }

    /**
     * @notice Buyer takes the offer's refund policy remedy without any dispute
     * @dev Buyer only, FULFILLED order inside the dispute window with no open dispute. Refunds
     *      `amount * refundBps / 10000` and routes the remainder 100% to the RevenueRouter.
     */
    function claimPolicyRefund(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        _requireBuyer(order);
        _requireStatus(order, OrderStatus.FULFILLED);
        if (block.timestamp > order.fulfilledAt + DISPUTE_WINDOW) revert DisputeWindowClosed();
        _requireNoDispute(order);

        uint16 refundBps = orderPolicies[orderId].refundBps;
        if (refundBps == 0) revert NoRefundPolicy();

        _applyPolicy(orderId, order, refundBps);
    }

    /// @dev Shared by `claimPolicyRefund` and the POLICY dispute outcome
    function _applyPolicy(uint256 orderId, Order storage order, uint16 refundBps) internal {
        OrderStatus status = refundBps == 0
            ? OrderStatus.SETTLED
            : (refundBps == BPS_DENOMINATOR ? OrderStatus.REFUNDED : OrderStatus.CANCELLED);
        _close(orderId, order, status, refundBps, true);
    }

    /**
     * @notice Provider-initiated fulfilment (e.g. housing check-out) of an escrowed order
     * @dev Only the offer's own stock provider can call, for its own resource. Starts the dispute window.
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
        refundAmount = _close(orderId, order, OrderStatus.CANCELLED, uint16(refundBps), false);
    }

    function _markFulfilled(uint256 orderId, Order storage order) internal {
        order.status = OrderStatus.FULFILLED;
        order.fulfilledAt = uint64(block.timestamp);
        emit OrderFulfilled(orderId, order.deliveredBy, order.fulfilledAt);
    }

    /**
     * @dev The only way an order reaches a final state. Conservation: refund + routed == amount. 100% of what the
     *      buyer does not get back goes to the RevenueRouter waterfall. Every status but SETTLED restores the unit.
     *      The add-on is notified last, after all state and transfers.
     */
    function _close(uint256 orderId, Order storage order, OrderStatus status, uint16 refundBps, bool tellProvider)
        internal
        returns (uint256 refundAmount)
    {
        IStoreCatalog.OfferTerms memory offer = catalog.offerTerms(order.offerId);
        uint256 amount = order.amount;
        refundAmount = (amount * refundBps) / BPS_DENOMINATOR;
        uint256 routedAmount = amount - refundAmount;
        address addon = order.addon;

        order.status = status;
        order.refundedBps = refundBps;
        if (status != OrderStatus.SETTLED) catalog.restoreUnit(order.offerId, addon);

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

    function _requireNoDispute(Order storage order) internal view {
        if (order.disputeId != 0) revert Errors.InvalidInput("Dispute already exists");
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
     * @notice Buyer opens a dispute within the 3-day window; requires an arbitrator at CommerceDisputes
     * @dev Payable: the native arbitration fee is funded per the offer policy (buyer, community or split).
     *      Without an arbitrator the refund policy (`claimPolicyRefund`) is the only remedy.
     */
    function openOrderDispute(uint256 orderId, string calldata evidenceURI)
        external
        payable
        nonReentrant
        orderExists(orderId)
    {
        Order storage order = _orders[orderId];

        _requireBuyer(order);
        _requireStatus(order, OrderStatus.FULFILLED);

        // Ensure within dispute window
        if (block.timestamp > order.fulfilledAt + DISPUTE_WINDOW) {
            revert DisputeWindowClosed();
        }

        // Prevent duplicate disputes
        _requireNoDispute(order);

        if (commerceDisputes.arbitrator() == address(0)) revert NoArbitrator();

        // Fee funding per offer policy: forward only what the buyer owes, the rest is returned below
        IStoreCatalog.RefundPolicy memory policy = orderPolicies[orderId];
        uint256 forwardValue = 0;
        if (policy.feePayer == IStoreCatalog.FeePayer.BUYER) {
            uint256 cost = commerceDisputes.arbitrationCost();
            if (msg.value < cost) revert FeeUnderpaid(cost, msg.value);
            forwardValue = msg.value; // CommerceDisputes refunds the excess to the buyer
        } else if (policy.feePayer == IStoreCatalog.FeePayer.SPLIT) {
            uint256 buyerShare = (commerceDisputes.arbitrationCost() * policy.buyerFeeShareBps) / BPS_DENOMINATOR;
            if (msg.value < buyerShare) revert FeeUnderpaid(buyerShare, msg.value);
            forwardValue = buyerShare;
        }

        // Create dispute in CommerceDisputes
        uint256 disputeId = commerceDisputes.openDispute{value: forwardValue}(
            CommerceDisputes.DisputeType.MARKETPLACE_ORDER,
            orderId,
            order.buyer,
            // The community answers for orders its stock provider fulfilled
            order.deliveredBy == address(0) ? revenueRouter.communityTreasuries() : order.deliveredBy,
            order.amount,
            evidenceURI
        );

        order.status = OrderStatus.DISPUTED;
        order.disputeId = disputeId;
        disputeToOrder[address(commerceDisputes)][disputeId] = orderId;

        emit OrderDisputeOpened(orderId, disputeId);

        // Return whatever the buyer sent above their share
        if (msg.value > forwardValue && policy.feePayer != IStoreCatalog.FeePayer.BUYER) {
            (bool ok,) = payable(order.buyer).call{value: msg.value - forwardValue}("");
            if (!ok) revert RefundFailed();
        }
    }

    /**
     * @notice IDisputeReceiver callback from CommerceDisputes (restricted to the disputes module)
     * @dev Executes economic outcome (refund or settlement)
     */
    function onDisputeResolved(uint256 disputeId, uint8 outcomeValue) external override restricted nonReentrant whenNotPaused {
        (uint256 orderId, Order storage order) = _disputedOrder(disputeId);

        if (outcomeValue == 1) {
            // REFUND_BUYER
            _close(orderId, order, OrderStatus.REFUNDED, uint16(BPS_DENOMINATOR), true);
        } else if (outcomeValue == 2) {
            // PAY_SELLER
            _close(orderId, order, OrderStatus.SETTLED, 0, true);
        } else if (outcomeValue == 3) {
            // POLICY: arbitrator refused to rule, apply the offer refund policy (0 bps = community is paid)
            _applyPolicy(orderId, order, orderPolicies[orderId].refundBps);
        } else {
            revert Errors.InvalidInput("Unknown dispute outcome");
        }

        emit OrderDisputeResolved(orderId, disputeId, outcomeValue, order.deliveredBy, order.buyer, communityId);
    }

    /**
     * @notice IDisputeReceiver callback when governance cancels a dispute
     * @dev Order returns to FULFILLED with a fresh dispute window so it can be settled (or disputed once more)
     */
    function onDisputeCancelled(uint256 disputeId) external override restricted nonReentrant {
        (uint256 orderId, Order storage order) = _disputedOrder(disputeId);

        order.status = OrderStatus.FULFILLED;
        order.fulfilledAt = uint64(block.timestamp);
        order.disputeId = 0;
        delete disputeToOrder[msg.sender][disputeId];

        emit OrderDisputeCancelled(orderId, disputeId);
    }

    // ============ View Functions ============

    function getOrder(uint256 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    function canOpenDispute(uint256 orderId) external view returns (bool) {
        Order storage order = _orders[orderId];
        return order.status == OrderStatus.FULFILLED && block.timestamp <= order.fulfilledAt + DISPUTE_WINDOW
            && order.disputeId == 0;
    }

    function canSettle(uint256 orderId) external view returns (bool) {
        Order storage order = _orders[orderId];
        return order.status == OrderStatus.FULFILLED && block.timestamp > order.fulfilledAt + DISPUTE_WINDOW;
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
