// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IModuleProduct} from "./interfaces/IModuleProduct.sol";
import {IDisputeReceiver} from "./interfaces/IDisputeReceiver.sol";
import {CommerceDisputes} from "./CommerceDisputes.sol";
import {RevenueRouter} from "./RevenueRouter.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Errors} from "../libs/Errors.sol";

/**
 * @title Marketplace
 * @notice Canonical commerce surface for community transactions
 * @dev Handles offers, orders, escrow, and settlement for all commerce types
 *
 * Key Features:
 * - Multi-offer types (GENERIC, HOUSING) via ModuleProduct adapters
 * - Single payment token: the community token (no stablecoin path, no discount)
 * - Escrow-based order fulfillment with 3-day dispute window
 * - Integration with CommerceDisputes for buyer protection
 * - Revenue routing through cohort system via RevenueRouter
 *
 * Architecture:
 * - Marketplace holds all escrow (no funds in modules)
 * - ModuleProduct adapters (e.g. HousingManager) handle domain logic
 * - CommerceDisputes handles all dispute resolution
 * - RevenueRouter distributes settlement proceeds
 */
contract Marketplace is IDisputeReceiver, ReentrancyGuard, AccessManaged {
    using SafeERC20 for IERC20;

    // ============ Constants ============

    uint256 public constant DISPUTE_WINDOW = 3 days;
    uint256 public constant BPS_DENOMINATOR = 10_000;

    // Settlement outcomes for ModuleProduct callbacks
    uint8 public constant OUTCOME_PAID = 1;
    uint8 public constant OUTCOME_REFUNDED = 2;

    // ============ Types ============

    enum OfferKind {
        GENERIC, // Simple services/products
        HOUSING // Housing stays via HousingManager
            // FUTURE: Add more offer kinds as needed
    }

    enum OrderStatus {
        NONE,
        ESCROWED, // Payment held, awaiting fulfillment
        FULFILLED, // Seller marked done, dispute window active
        DISPUTED, // Buyer opened dispute
        SETTLED, // Funds released to seller via RevenueRouter
        REFUNDED, // Funds returned to buyer
        CANCELLED // Order cancelled (future: pre-fulfillment cancellation)
    }

    struct Offer {
        uint256 offerId;
        uint256 communityId;
        address seller; // OPERATOR: fulfils/settles, never a payee
        OfferKind kind;
        address productContract; // ModuleProduct adapter (0 for GENERIC)
        uint256 productId; // Module-specific ID (e.g. unitId for HOUSING)
        uint256 basePrice; // Price in community-token units (1:1 with the backing stablecoin units)
        bool active; // Whether offer can be purchased
        uint256 cohortTag; // 0 = distribute to all cohorts, else specific cohortId
        string metadataURI; // Off-chain description, terms, etc.
    }

    struct Order {
        uint256 orderId;
        uint256 offerId;
        address buyer;
        address paymentToken; // always the community token
        uint256 amount; // Amount in escrow
        OrderStatus status;
        uint64 createdAt;
        uint64 fulfilledAt; // When seller marked done (0 if never)
        uint256 resourceId; // Module-specific resource (e.g. reservationId for HOUSING)
        uint256 disputeId; // CommerceDisputes ID (0 if none)
    }

    // ============ State ============

    uint256 public immutable communityId;

    mapping(uint256 => Offer) public offers;
    uint256 public nextOfferId = 1;

    mapping(uint256 => Order) public orders;
    uint256 public nextOrderId = 1;

    // Dispute tracking
    mapping(uint256 => uint256) public disputeToOrder; // disputeId => orderId

    // Product-module resource lookup: productContract => resourceId => orderId (used by product-initiated cancellation)
    mapping(address => mapping(uint256 => uint256)) public productResourceOrder;

    // Module references
    CommerceDisputes public commerceDisputes;
    RevenueRouter public revenueRouter;
    address internal _communityToken;
    bool internal _communityActive;

    // ============ Events ============

    event OfferCreated(
        uint256 indexed offerId,
        uint256 indexed communityId,
        address indexed seller,
        OfferKind kind,
        address productContract,
        uint256 productId
    );

    event OfferUpdated(uint256 indexed offerId, bool active, uint256 basePrice);

    event OrderCreated(
        uint256 indexed orderId, uint256 indexed offerId, address indexed buyer, address paymentToken, uint256 amount
    );

    event OrderFulfilled(uint256 indexed orderId, uint64 fulfilledAt);

    event OrderDisputeOpened(uint256 indexed orderId, uint256 indexed disputeId);

    event OrderDisputeCancelled(uint256 indexed orderId, uint256 indexed disputeId);

    event OrderDisputeResolved(
        uint256 indexed orderId,
        uint256 indexed disputeId,
        uint8 outcome,
        address seller,
        address buyer,
        uint256 communityId
    );

    event OrderSettled(uint256 indexed orderId, uint256 amount, address paymentToken);

    event OrderRefunded(uint256 indexed orderId, uint256 amount, address paymentToken);
    event OrderCancelled(uint256 indexed orderId, uint256 refundAmount, uint256 sellerAmount, address paymentToken);

    // ============ Errors ============

    error OfferNotFound(uint256 offerId);
    error OfferNotActive(uint256 offerId);
    error OrderNotFound(uint256 orderId);
    error InvalidStatus(OrderStatus current, OrderStatus required);
    error RoutingUnavailable();
    error CommunityTokenNotSet();
    error DisputeWindowClosed();
    error DisputeWindowActive();
    error OnlyBuyer();
    error OnlySeller();
    error CommunityNotActive(uint256 communityId);

    // ============ Modifiers ============

    modifier offerExists(uint256 offerId) {
        if (offers[offerId].offerId == 0) revert OfferNotFound(offerId);
        _;
    }

    modifier orderExists(uint256 orderId) {
        if (orders[orderId].orderId == 0) revert OrderNotFound(orderId);
        _;
    }

    // ============ Constructor ============

    constructor(address manager, address _commerceDisputes, address _revenueRouter, uint256 _communityId)
        AccessManaged(manager)
    {
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        commerceDisputes = CommerceDisputes(payable(_commerceDisputes));
        revenueRouter = RevenueRouter(_revenueRouter);
        communityId = _communityId;
    }

    // ============ Admin Functions ============

    function setCommunityActive(bool active) external restricted {
        _communityActive = active;
    }

    function setCommunityToken(address token) external restricted {
        _communityToken = token;
    }

    function setCommerceDisputes(address _commerceDisputes) external restricted {
        commerceDisputes = CommerceDisputes(payable(_commerceDisputes));
    }

    function setRevenueRouter(address _revenueRouter) external restricted {
        revenueRouter = RevenueRouter(_revenueRouter);
    }

    // ============ Offer Management ============

    /**
     * @notice Create a storefront offer (governance proposal, or admin in Admin-managed mode)
     * @param operator Address that fulfils/settles orders of this offer; never a payee
     */
    function createOffer(
        OfferKind kind,
        address productContract,
        uint256 productId,
        uint256 basePrice,
        uint256 cohortTag,
        address operator,
        string calldata metadataURI
    ) external restricted returns (uint256 offerId) {
        if (!_communityActive) revert CommunityNotActive(communityId);
        if (operator == address(0)) revert Errors.ZeroAddress();
        if (kind == OfferKind.HOUSING && productContract == address(0)) {
            revert Errors.InvalidInput("HOUSING requires product");
        }
        if (kind == OfferKind.GENERIC && productContract != address(0)) {
            revert Errors.InvalidInput("GENERIC has no product");
        }

        offerId = nextOfferId++;

        offers[offerId] = Offer({
            offerId: offerId,
            communityId: communityId,
            seller: operator,
            kind: kind,
            productContract: productContract,
            productId: productId,
            basePrice: basePrice,
            active: true,
            cohortTag: cohortTag,
            metadataURI: metadataURI
        });

        emit OfferCreated(offerId, communityId, operator, kind, productContract, productId);
    }

    /**
     * @notice Update offer status and pricing
     * @dev Governance/admin only: the operator cannot change or take down offers
     */
    function updateOffer(uint256 offerId, bool active, uint256 basePrice) external restricted offerExists(offerId) {
        Offer storage offer = offers[offerId];

        offer.active = active;
        if (basePrice > 0) {
            offer.basePrice = basePrice;
        }

        emit OfferUpdated(offerId, active, basePrice);
    }

    // ============ Purchase & Escrow ============

    /**
     * @notice Purchase an offer (GENERIC or HOUSING), always paid in the community token
     * @param offerId The offer to purchase
     * @param params Module-specific parameters (e.g. dates for HOUSING)
     * @return orderId The created order ID
     */
    function purchase(uint256 offerId, bytes calldata params)
        external
        nonReentrant
        offerExists(offerId)
        returns (uint256 orderId)
    {
        Offer storage offer = offers[offerId];
        if (!_communityActive) revert CommunityNotActive(communityId);
        if (!offer.active) revert OfferNotActive(offerId);

        address paymentToken = _communityToken;
        if (paymentToken == address(0)) revert CommunityTokenNotSet();
        // Fail closed: never create escrow that cannot be routed to the waterfall later
        if (address(revenueRouter) == address(0) || !revenueRouter.supportedTokens(paymentToken)) {
            revert RoutingUnavailable();
        }

        uint256 finalPrice = _calculatePrice(offer, params);

        // Pull payment into escrow
        IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), finalPrice);

        // For non-GENERIC offers, call ModuleProduct to create resource
        uint256 resourceId = 0;
        if (offer.kind != OfferKind.GENERIC && offer.productContract != address(0)) {
            resourceId = IModuleProduct(offer.productContract).consume(offer.productId, msg.sender, params, finalPrice);
        }
        uint256 expectedOrderId = nextOrderId;
        if (resourceId != 0 && offer.productContract != address(0)) {
            productResourceOrder[offer.productContract][resourceId] = expectedOrderId;
        }

        // Create order
        orderId = nextOrderId++;
        orders[orderId] = Order({
            orderId: orderId,
            offerId: offerId,
            buyer: msg.sender,
            paymentToken: paymentToken,
            amount: finalPrice,
            status: OrderStatus.ESCROWED,
            createdAt: uint64(block.timestamp),
            fulfilledAt: 0,
            resourceId: resourceId,
            disputeId: 0
        });

        emit OrderCreated(orderId, offerId, msg.sender, paymentToken, finalPrice);
    }

    /**
     * @notice Final price: module quote for product offers, else the offer base price
     */
    function _calculatePrice(Offer storage offer, bytes calldata params) internal view returns (uint256 finalPrice) {
        finalPrice = offer.basePrice;
        if (offer.productContract != address(0)) {
            finalPrice = IModuleProduct(offer.productContract).quote(offer.productId, params, offer.basePrice);
        }
    }

    // ============ Order Fulfillment ============

    /**
     * @notice Seller marks order as fulfilled
     * @dev Starts 3-day dispute window for buyer
     */
    function markOrderFulfilled(uint256 orderId) external orderExists(orderId) {
        Order storage order = orders[orderId];
        Offer storage offer = offers[order.offerId];

        if (msg.sender != offer.seller) revert OnlySeller();
        if (order.status != OrderStatus.ESCROWED) {
            revert InvalidStatus(order.status, OrderStatus.ESCROWED);
        }

        order.status = OrderStatus.FULFILLED;
        order.fulfilledAt = uint64(block.timestamp);

        emit OrderFulfilled(orderId, order.fulfilledAt);
    }

    /**
     * @notice Settle order after dispute window expires
     * @dev Permissionless once the window has passed; funds go only through the RevenueRouter
     */
    function settleOrder(uint256 orderId) external nonReentrant orderExists(orderId) {
        Order storage order = orders[orderId];
        Offer storage offer = offers[order.offerId];

        if (order.status != OrderStatus.FULFILLED) {
            revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        }

        // Ensure dispute window has passed
        if (block.timestamp < order.fulfilledAt + DISPUTE_WINDOW) {
            revert DisputeWindowActive();
        }

        order.status = OrderStatus.SETTLED;

        // Route settlement through RevenueRouter
        _settleToSeller(order, offer);

        emit OrderSettled(orderId, order.amount, order.paymentToken);
    }

    /**
     * @notice Internal settlement logic via RevenueRouter
     */
    function _settleToSeller(Order storage order, Offer storage offer) internal {
        _routeRevenue(order, order.amount);

        // Notify product module of settlement
        if (offer.productContract != address(0)) {
            IModuleProduct(offer.productContract).onOrderSettled(offer.productId, order.resourceId, OUTCOME_PAID);
        }
    }

    /**
     * @notice Product-initiated fulfilment (e.g. housing check-out) of an escrowed order
     * @dev Only the offer's own product module can call, for its own resource. Starts the dispute window.
     */
    function fulfillFromProduct(uint256 resourceId) external {
        uint256 orderId = productResourceOrder[msg.sender][resourceId];
        if (orderId == 0) revert OrderNotFound(orderId);

        Order storage order = orders[orderId];
        if (order.status != OrderStatus.ESCROWED) revert InvalidStatus(order.status, OrderStatus.ESCROWED);

        order.status = OrderStatus.FULFILLED;
        order.fulfilledAt = uint64(block.timestamp);

        emit OrderFulfilled(orderId, order.fulfilledAt);
    }

    /**
     * @notice Product-initiated cancellation of an escrowed order (e.g. guest cancels a housing reservation)
     * @dev Only the offer's product module can call, for its own resource. Refunds `refundBps` of the escrow
     *      to the buyer and pays the remainder to the seller path. Settlement stays seller-only.
     */
    function cancelFromProduct(uint256 resourceId, uint256 refundBps)
        external
        nonReentrant
        returns (uint256 refundAmount)
    {
        uint256 orderId = productResourceOrder[msg.sender][resourceId];
        if (orderId == 0) revert OrderNotFound(orderId);
        if (refundBps > 10000) revert Errors.InvalidInput("refundBps above 100%");

        Order storage order = orders[orderId];
        Offer storage offer = offers[order.offerId];
        if (order.status != OrderStatus.ESCROWED) revert InvalidStatus(order.status, OrderStatus.ESCROWED);

        order.status = OrderStatus.CANCELLED;
        refundAmount = (order.amount * refundBps) / 10000;
        uint256 sellerAmount = order.amount - refundAmount;

        if (refundAmount > 0) {
            IERC20(order.paymentToken).safeTransfer(order.buyer, refundAmount);
        }
        if (sellerAmount > 0) {
            _routeRevenue(order, sellerAmount);
        }

        emit OrderCancelled(orderId, refundAmount, sellerAmount, order.paymentToken);
    }

    /**
     * @dev 100% of every sale goes to the RevenueRouter waterfall (workers, treasury, investors).
     *      The seller/operator is never paid. I07 (cohortTag) changes only this function.
     */
    function _routeRevenue(Order storage order, uint256 amount) internal {
        IERC20(order.paymentToken).forceApprove(address(revenueRouter), amount);
        revenueRouter.routeRevenue(order.paymentToken, amount);
    }

    // ============ Dispute Handling ============

    /**
     * @notice Buyer opens a dispute within 3-day window
     * @dev Can only dispute once per order
     */
    function openOrderDispute(uint256 orderId, string calldata evidenceURI)
        external
        nonReentrant
        orderExists(orderId)
    {
        Order storage order = orders[orderId];
        Offer storage offer = offers[order.offerId];

        if (msg.sender != order.buyer) revert OnlyBuyer();
        if (order.status != OrderStatus.FULFILLED) {
            revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        }

        // Ensure within dispute window
        if (block.timestamp > order.fulfilledAt + DISPUTE_WINDOW) {
            revert DisputeWindowClosed();
        }

        // Prevent duplicate disputes
        if (order.disputeId != 0) revert Errors.InvalidInput("Dispute already exists");

        // Create dispute in CommerceDisputes
        uint256 disputeId = commerceDisputes.openDispute(
            CommerceDisputes.DisputeType.MARKETPLACE_ORDER,
            orderId,
            order.buyer,
            offer.seller,
            order.amount,
            evidenceURI
        );

        order.status = OrderStatus.DISPUTED;
        order.disputeId = disputeId;
        disputeToOrder[disputeId] = orderId;

        emit OrderDisputeOpened(orderId, disputeId);
    }

    /**
     * @notice IDisputeReceiver callback from CommerceDisputes
     * @dev Executes economic outcome (refund or settlement)
     */
    function onDisputeResolved(uint256 disputeId, uint8 outcomeValue) external override nonReentrant {
        if (msg.sender != address(commerceDisputes)) {
            revert Errors.UnauthorizedCaller(msg.sender);
        }

        uint256 orderId = disputeToOrder[disputeId];
        if (orderId == 0) revert OrderNotFound(orderId);

        Order storage order = orders[orderId];
        Offer storage offer = offers[order.offerId];

        if (order.status != OrderStatus.DISPUTED) {
            revert InvalidStatus(order.status, OrderStatus.DISPUTED);
        }

        if (outcomeValue == 1) {
            // REFUND_BUYER
            order.status = OrderStatus.REFUNDED;
            IERC20(order.paymentToken).safeTransfer(order.buyer, order.amount);

            // Notify product module
            if (offer.productContract != address(0)) {
                IModuleProduct(offer.productContract).onOrderSettled(offer.productId, order.resourceId, OUTCOME_REFUNDED);
            }

            emit OrderRefunded(orderId, order.amount, order.paymentToken);
        } else if (outcomeValue == 2) {
            // PAY_SELLER
            order.status = OrderStatus.SETTLED;
            _settleToSeller(order, offer);

            emit OrderSettled(orderId, order.amount, order.paymentToken);
        }

        emit OrderDisputeResolved(orderId, disputeId, outcomeValue, offer.seller, order.buyer, offer.communityId);
    }

    /**
     * @notice IDisputeReceiver callback when governance cancels a dispute
     * @dev Order returns to FULFILLED with a fresh dispute window so it can be settled (or disputed once more)
     */
    function onDisputeCancelled(uint256 disputeId) external override nonReentrant {
        if (msg.sender != address(commerceDisputes)) {
            revert Errors.UnauthorizedCaller(msg.sender);
        }

        uint256 orderId = disputeToOrder[disputeId];
        if (orderId == 0) revert OrderNotFound(orderId);

        Order storage order = orders[orderId];
        if (order.status != OrderStatus.DISPUTED) {
            revert InvalidStatus(order.status, OrderStatus.DISPUTED);
        }

        order.status = OrderStatus.FULFILLED;
        order.fulfilledAt = uint64(block.timestamp);
        order.disputeId = 0;
        delete disputeToOrder[disputeId];

        emit OrderDisputeCancelled(orderId, disputeId);
    }

    // ============ View Functions ============

    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return offers[offerId];
    }

    function getOrder(uint256 orderId) external view returns (Order memory) {
        return orders[orderId];
    }

    function canOpenDispute(uint256 orderId) external view returns (bool) {
        Order storage order = orders[orderId];
        return order.status == OrderStatus.FULFILLED && block.timestamp <= order.fulfilledAt + DISPUTE_WINDOW
            && order.disputeId == 0;
    }

    function canSettle(uint256 orderId) external view returns (bool) {
        Order storage order = orders[orderId];
        return order.status == OrderStatus.FULFILLED && block.timestamp > order.fulfilledAt + DISPUTE_WINDOW;
    }

    function communityTokens() external view returns (address) {
        return _communityToken;
    }

    function communityActive() external view returns (bool) {
        return _communityActive;
    }
}
