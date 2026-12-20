// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IModuleProduct} from "./interfaces/IModuleProduct.sol";
import {IDisputeReceiver} from "./interfaces/IDisputeReceiver.sol";
import {IParamController} from "./interfaces/IParamController.sol";
import {IStoreCatalog} from "./interfaces/IStoreCatalog.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {SBTPermissioned} from "./SBTPermissioned.sol";
import {RevenueRouter} from "./RevenueRouter.sol";
import {IInvestorApproval} from "./interfaces/IInvestorApproval.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Errors} from "../libs/Errors.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title Marketplace
 * @notice Checkout of the community store: every offer belongs to the community and is paid in one accepted currency
 * @dev Handles orders, escrow, delivery and settlement. Offers and stock live in StoreCatalog, claims and disputes
 *      in CommerceDisputes.
 *
 * Key Features:
 * - Units are taken from and returned to the catalog; money is held only here
 * - Orders are delivered by holders of the offer's delivery position type, or whoever the AccessManager allows
 * - Anyone can return the payment to the buyer if delivery does not happen in the community period
 * - Says until when a paid order can be claimed: 3 days from delivery by default, or from the start of a provider
 *   resource until that long after its end. The disputes module holds a claimed order and says what to refund
 * - Revenue routing through the cohort system via RevenueRouter
 */
contract Marketplace is IDisputeReceiver, ReentrancyGuard, SBTPermissioned, Pausable {
    using SafeERC20 for IERC20;

    // ============ Constants ============

    uint256 public constant BPS_DENOMINATOR = 10_000;

    // Settlement outcomes for stock provider callbacks
    uint8 public constant OUTCOME_PAID = 1;
    uint8 public constant OUTCOME_REFUNDED = 2;
    /// @notice Investor approval kind of the router (same as the cohort registry's)
    uint8 public constant ROUTER_KIND = 1;
    bytes32 public constant CURRENCY_OBJECTION_WINDOW = keccak256("CURRENCY_OBJECTION_WINDOW");
    uint64 public constant DEFAULT_CURRENCY_OBJECTION_WINDOW = 7 days;

    /// @dev ParamController key: seconds the community has to mark an order delivered (0 = default)
    bytes32 internal constant STORE_DELIVERY_PERIOD = keccak256("STORE_DELIVERY_PERIOD");
    uint256 internal constant DEFAULT_DELIVERY_PERIOD = 14 days;

    /// @dev ParamController key: seconds to claim an order (0 = default)
    bytes32 internal constant STORE_CLAIM_WINDOW = keccak256("STORE_CLAIM_WINDOW");
    uint256 internal constant DEFAULT_CLAIM_PERIOD = 3 days;

    // ============ Types ============

    enum OrderStatus {
        NONE,
        ESCROWED, // Payment held, awaiting delivery
        FULFILLED, // Delivered, claim window active
        DISPUTED, // Claimed: held until the disputes module resolves it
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
        uint64 fulfilledAt; // When marked delivered (0 if never)
        address deliveredBy; // Who marked it (0 when the stock provider did)
        uint64 deliverBy; // Anyone may refund the buyer after this (0 = the stock provider owns cancellation)
        uint256 amount; // Payment in escrow, in `currency`
        uint256 resourceId; // Provider resource (e.g. reservationId for housing)
        address heldBy; // Disputes module that held the order (0 = never claimed)
        uint32 claimWindow; // Captured when the order is created
        uint64 startsAt; // Provider resource dates (0 for other offers)
        uint64 endsAt;
        address currency; // Captured from the offer when the order is created
    }

    // ============ State ============

    uint256 public immutable communityId;
    /// @notice The investment currency: always accepted, the default of every offer and the only one cohorts earn from
    address public immutable usdc;
    /// @notice Other currencies the community accepts
    mapping(address => bool) public acceptedCurrency;
    /// @notice Objection key of a currency waiting for its investor objection window (0 = none)
    mapping(address => bytes32) public pendingCurrency;
    uint256 internal _currencyNonce;
    /// @notice Counts investor objections and approvals (set once)
    IInvestorApproval public investorApproval;
    /// @notice Offers and stock of this store
    IStoreCatalog public immutable catalog;
    IParamController public immutable paramController;

    mapping(uint256 => Order) internal _orders;
    uint256 public nextOrderId = 1;

    // Provider resource lookup: provider => resourceId => orderId (used by provider-initiated calls)
    mapping(address => mapping(uint256 => uint256)) public productResourceOrder;

    // Module references
    RevenueRouter public revenueRouter;

    // ============ Events ============

    event OrderCreated(
        uint256 indexed orderId,
        uint256 indexed offerId,
        address indexed buyer,
        uint256 amount,
        uint64 deliverBy
    );

    /// @notice `deliveredBy` is 0 when the stock provider fulfilled the order
    event OrderFulfilled(uint256 indexed orderId, address indexed deliveredBy, uint64 fulfilledAt);

    /// @notice The order was claimed: `holder` keeps it until it resolves it
    event OrderHeld(uint256 indexed orderId, address indexed holder);

    event OrderSettled(uint256 indexed orderId, uint256 amount);
    event OrderRefunded(uint256 indexed orderId, uint256 amount);
    event OrderCancelled(uint256 indexed orderId, uint256 refundAmount, uint256 routedAmount);
    event RevenueRouterUpdated(address oldRouter, address newRouter);
    event InvestorApprovalSet(address investorApproval);
    event CurrencyProposed(address indexed currency, bytes32 objectionKey);
    event CurrencyAccepted(address indexed currency);
    event CurrencyRemoved(address indexed currency);
    event CurrencyRejected(address indexed currency);

    // ============ Errors ============

    error OrderNotFound(uint256 orderId);
    error InvalidStatus(OrderStatus current, OrderStatus required);
    error RoutingUnavailable();
    error PriceAboveMax(uint256 price, uint256 maxPrice);
    error DeliveryPeriodActive();
    error DeliveryPeriodExpired();
    error DeliveryNotStarted();
    error NotCancellable();
    error ClaimWindowClosed();
    error ClaimWindowActive();
    error NotOrderHolder();
    error InvalidAmount(uint256 amount, uint256 limit);
    error CurrencyNotAccepted(address currency);
    error InvestorApprovalRequired(address router);

    // ============ Modifiers ============

    modifier orderExists(uint256 orderId) {
        _requireOrder(orderId);
        _;
    }

    // ============ Constructor ============

    constructor(
        address manager,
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
        revenueRouter = RevenueRouter(_revenueRouter);
        communityId = _communityId;
        usdc = _usdc;
        catalog = IStoreCatalog(_catalog);
        paramController = IParamController(_paramController);
    }

    // ============ Admin Functions ============

    /// @notice Set once, at deploy
    function setInvestorApproval(address approval) external restricted {
        if (approval == address(0)) revert Errors.ZeroAddress();
        if (address(investorApproval) != address(0)) revert Errors.InvalidInput("Already set");
        investorApproval = IInvestorApproval(approval);
        emit InvestorApprovalSet(approval);
    }

    /// @notice Replace the router. While investors are owed, every owed cohort must approve this exact address.
    function setRevenueRouter(address _revenueRouter) external restricted {
        if (_revenueRouter == address(0)) revert Errors.ZeroAddress();
        if (address(revenueRouter) != address(0)) {
            IInvestorApproval approval = investorApproval;
            if (address(approval) == address(0) || !approval.isApproved(ROUTER_KIND, _revenueRouter)) {
                revert InvestorApprovalRequired(_revenueRouter);
            }
        }
        emit RevenueRouterUpdated(address(revenueRouter), _revenueRouter);
        revenueRouter = RevenueRouter(_revenueRouter);
    }

    // ============ Currencies ============

    /// @notice Propose a new currency. With investors owed it waits for their objection window; otherwise it is
    ///         accepted at once. The router must support it before offers in it can sell.
    function proposeCurrency(address currency) external restricted {
        if (currency == address(0) || currency == usdc || acceptedCurrency[currency]) {
            revert Errors.InvalidInput("Invalid currency");
        }
        if (pendingCurrency[currency] != bytes32(0)) revert Errors.InvalidInput("Already proposed");
        IInvestorApproval approval = investorApproval;
        if (address(approval) == address(0)) revert Errors.ZeroAddress();
        if (!approval.hasOwedCohort()) {
            _acceptCurrency(currency);
            return;
        }
        bytes32 key = keccak256(abi.encode(address(this), currency, ++_currencyNonce));
        pendingCurrency[currency] = key;
        uint256 window = paramController.getUint256(communityId, CURRENCY_OBJECTION_WINDOW);
        approval.openObjection(key, uint64(window == 0 ? DEFAULT_CURRENCY_OBJECTION_WINDOW : window));
        emit CurrencyProposed(currency, key);
    }

    /// @notice Anyone settles a proposed currency once its window ended: accepted, or rejected for good when a
    ///         cohort majority objected (a new proposal opens a new window)
    function acceptCurrency(address currency) external {
        bytes32 key = pendingCurrency[currency];
        if (key == bytes32(0)) revert Errors.InvalidInput("Not proposed");
        if (block.timestamp <= investorApproval.objectionEnd(key)) revert Errors.InvalidInput("Window open");
        delete pendingCurrency[currency];
        if (investorApproval.blocked(key)) {
            emit CurrencyRejected(currency);
            return;
        }
        _acceptCurrency(currency);
    }

    /// @notice Stop accepting a currency (never the investment currency). Open orders still settle.
    function removeCurrency(address currency) external restricted {
        if (!acceptedCurrency[currency]) revert CurrencyNotAccepted(currency);
        acceptedCurrency[currency] = false;
        emit CurrencyRemoved(currency);
    }

    function _acceptCurrency(address currency) internal {
        acceptedCurrency[currency] = true;
        emit CurrencyAccepted(currency);
    }

    // ============ Purchase & Escrow ============

    /**
     * @notice Buy one unit of an offer, paid in the offer's currency (USDC unless it names another accepted one)
     * @param offerId The offer to purchase
     * @param params Provider-specific parameters (e.g. dates for housing)
     * @param maxPrice Refuse to pay more than this, in that currency
     * @return orderId The created order ID
     */
    function purchase(uint256 offerId, bytes calldata params, uint256 maxPrice)
        external
        nonReentrant
        whenNotPaused
        returns (uint256 orderId)
    {
        IStoreCatalog.OfferTerms memory terms = catalog.takeUnit(offerId);
        address currency = terms.currency == address(0) ? usdc : terms.currency;
        if (currency != usdc && !acceptedCurrency[currency]) revert CurrencyNotAccepted(currency);
        // Fail closed: never create escrow that cannot be routed to the waterfall later
        if (address(revenueRouter) == address(0) || !revenueRouter.supportedTokens(currency)) {
            revert RoutingUnavailable();
        }
        uint256 price = _calculatePrice(terms, params);
        if (price > maxPrice) revert PriceAboveMax(price, maxPrice);

        // Pull payment into escrow
        IERC20(currency).safeTransferFrom(msg.sender, address(this), price);

        orderId = _createOrder(offerId, terms, msg.sender, price, params);
        _orders[orderId].currency = currency;
    }

    /// @dev Provider `consume` (if any) and order record; payment and stock are already taken
    function _createOrder(
        uint256 offerId,
        IStoreCatalog.OfferTerms memory offer,
        address buyer,
        uint256 amount,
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
            fulfilledAt: 0,
            deliveredBy: address(0),
            deliverBy: deliverBy,
            amount: amount,
            resourceId: resourceId,
            heldBy: address(0),
            claimWindow: _claimWindow(),
            startsAt: startsAt,
            endsAt: endsAt,
            currency: address(0)
        });

        emit OrderCreated(orderId, offerId, buyer, amount, deliverBy);
    }

    /// @dev ParamController bounds it to 30 days
    function _claimWindow() internal view returns (uint32) {
        uint256 period = paramController.getUint256(communityId, STORE_CLAIM_WINDOW);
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
     * @dev Starts the claim window (provider orders keep the one their dates set). Refused once the order can
     *      already be refunded for non-delivery, and before a provider order's start date, so the buyer keeps the
     *      provider's cancellation until then
     */
    function markOrderDelivered(uint256 orderId, uint256 positionTokenId) external orderExists(orderId) {
        Order storage order = _orders[orderId];
        bytes32 role = catalog.offerTerms(order.offerId).deliveryRole;
        _checkPermittedBy(positionTokenId, ISBTPermissions.RequirementKind.POSITION, role);
        _requireStatus(order, OrderStatus.ESCROWED);
        if (order.deliverBy != 0 && block.timestamp > order.deliverBy) revert DeliveryPeriodExpired();
        if (block.timestamp < order.startsAt) revert DeliveryNotStarted();

        order.deliveredBy = msg.sender;
        _markFulfilled(orderId, order);
    }

    /// @notice Return the full payment of an order not marked delivered within the community period
    /// @dev Permissionless, so an absent buyer does not leave the payment in escrow; it only ever goes to the buyer
    function cancelUndeliveredOrder(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        _requireStatus(order, OrderStatus.ESCROWED);
        if (order.deliverBy == 0) revert NotCancellable();
        if (block.timestamp <= order.deliverBy) revert DeliveryPeriodActive();

        _close(orderId, order, OrderStatus.CANCELLED, uint16(BPS_DENOMINATOR), order.amount, false);
    }

    /**
     * @notice Settle an order nobody claimed once its claim window has passed
     * @dev Permissionless; funds go only through the RevenueRouter. Provider orders settle even if never delivered
     */
    function settleOrder(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = _orders[orderId];
        if (!_isClaimableStatus(order)) revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        if (!_windowsClosed(order)) revert ClaimWindowActive();

        _close(orderId, order, OrderStatus.SETTLED, 0, 0, true);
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
     *      buyer does not get back goes to the RevenueRouter waterfall. A full refund or a cancellation before delivery
     *      restores the unit; a partial refund of a delivered or held order keeps it sold.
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

        order.status = status;
        order.refundedBps = refundBps;
        // Only an order that was never delivered or was refunded in full gives its unit back
        if (
            status == OrderStatus.REFUNDED
                || (status == OrderStatus.CANCELLED && order.heldBy == address(0) && order.fulfilledAt == 0)
        ) {
            catalog.restoreUnit(order.offerId);
        }

        address currency = order.currency;
        if (refundAmount > 0) {
            IERC20(currency).safeTransfer(order.buyer, refundAmount);
        }
        if (routedAmount > 0) {
            IERC20(currency).forceApprove(address(revenueRouter), routedAmount);
            // A sale of a project's offer also pays that project's cohorts
            revenueRouter.routeRevenue(currency, routedAmount, offer.projectId);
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
    }

    // ============ Internal checks ============

    function _requireOrder(uint256 orderId) internal view {
        if (_orders[orderId].orderId == 0) revert OrderNotFound(orderId);
    }

    function _requireStatus(Order storage order, OrderStatus required) internal view {
        if (order.status != required) revert InvalidStatus(order.status, required);
    }

    // ============ Held orders ============

    /**
     * @notice The disputes module freezes a claimable order within its claim window (restricted)
     * @dev Not paused: it moves no funds and the window keeps running
     * @inheritdoc IDisputeReceiver
     */
    function holdOrder(uint256 orderId)
        external
        override
        restricted
        nonReentrant
        orderExists(orderId)
        returns (address buyer, address seller, uint256 amount)
    {
        // a replaced module keeps its role to resolve what it holds, but takes no new orders
        Order storage order = _orders[orderId];
        if (!_isClaimableStatus(order)) revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        if (!_inClaimWindow(order)) revert ClaimWindowClosed();

        order.status = OrderStatus.DISPUTED;
        order.heldBy = msg.sender;
        emit OrderHeld(orderId, msg.sender);

        // The community answers for orders nobody marked delivered
        seller = order.deliveredBy == address(0) ? revenueRouter.communityTreasuries() : order.deliveredBy;
        return (order.buyer, seller, order.amount);
    }

    /**
     * @notice The disputes module closes an order it holds: `refundAmount` to the buyer, the rest to the community
     * @dev Restricted. Only a full refund returns the unit
     * @inheritdoc IDisputeReceiver
     */
    function onDisputeResolved(uint256 orderId, uint256 refundAmount)
        external
        override
        restricted
        nonReentrant
        whenNotPaused
    {
        Order storage order = _orders[orderId];
        _requireStatus(order, OrderStatus.DISPUTED);
        if (order.heldBy != msg.sender) revert NotOrderHolder();
        uint256 amount = order.amount;
        if (refundAmount > amount) revert InvalidAmount(refundAmount, amount);

        OrderStatus status = refundAmount == 0
            ? OrderStatus.SETTLED
            : (refundAmount == amount ? OrderStatus.REFUNDED : OrderStatus.CANCELLED);
        _close(orderId, order, status, uint16((refundAmount * BPS_DENOMINATOR) / amount), refundAmount, true);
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
    function _windowsClosed(Order storage order) internal view returns (bool) {
        return block.timestamp > _claimEnd(order);
    }

    function _inClaimWindow(Order storage order) internal view returns (bool) {
        return block.timestamp >= order.startsAt && block.timestamp <= _claimEnd(order);
    }

    // ============ View Functions ============

    function getOrder(uint256 orderId) external view returns (Order memory) {
        return _orders[orderId];
    }

    /// @notice Whether the buyer can open a claim now (a jury must also be configured)
    function canClaim(uint256 orderId) external view returns (bool) {
        Order storage order = _orders[orderId];
        return _isClaimableStatus(order) && _inClaimWindow(order);
    }

    function canSettle(uint256 orderId) external view returns (bool) {
        Order storage order = _orders[orderId];
        return _isClaimableStatus(order) && _windowsClosed(order);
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
