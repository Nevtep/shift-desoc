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
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @dev Minimal view of the community token used by `purchaseWithBacking` (public `mint`, no roles)
interface ICommunityTokenBacking {
    function USDC() external view returns (IERC20);
    function mint(uint256 usdcAmount) external returns (uint256 tokensAmount);
}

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
contract Marketplace is IDisputeReceiver, ReentrancyGuard, AccessManaged, Pausable {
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

    /// @notice Who funds the native arbitration fee for disputes on an offer
    enum FeePayer {
        BUYER,
        COMMUNITY,
        SPLIT
    }

    /// @notice Per-offer remedy: share of the order refunded to the buyer; the rest goes to the RevenueRouter
    struct RefundPolicy {
        uint16 refundBps; // 0 = no policy remedy
        FeePayer feePayer;
        uint16 buyerFeeShareBps; // buyer share of the arbitration fee when feePayer == SPLIT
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

    // Per-offer refund policy (default: refundBps 0, feePayer BUYER)
    mapping(uint256 => RefundPolicy) public refundPolicies;

    /// @dev Policy captured when the order is created; later offer policy changes never alter paid orders
    mapping(uint256 => RefundPolicy) public orderPolicies;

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

    event RefundPolicyUpdated(uint256 indexed offerId, uint16 refundBps, FeePayer feePayer, uint16 buyerFeeShareBps);

    event OrderBackingMinted(uint256 indexed orderId, address indexed buyer, uint256 backingAmount);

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
    error PriceAboveMax(uint256 price, uint256 maxBackingAmount);
    error MintShortfall(uint256 expected, uint256 minted);
    error NoRefundPolicy();
    error NoArbitrator();
    error FeeUnderpaid(uint256 required, uint256 sent);
    error RefundFailed();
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
    ) external restricted whenNotPaused returns (uint256 offerId) {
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

    /**
     * @notice Set the refund policy of an offer (governance/admin)
     * @param refundBps Share of the order refunded to the buyer as policy remedy (0 = none)
     * @param feePayer Who funds the native arbitration fee for disputes on this offer
     * @param buyerFeeShareBps Buyer share of the fee when `feePayer == SPLIT`
     */
    function setRefundPolicy(uint256 offerId, uint16 refundBps, FeePayer feePayer, uint16 buyerFeeShareBps)
        external
        restricted
        offerExists(offerId)
    {
        if (refundBps > BPS_DENOMINATOR) revert Errors.InvalidInput("refundBps above 100%");
        if (buyerFeeShareBps > BPS_DENOMINATOR) revert Errors.InvalidInput("buyerFeeShareBps above 100%");
        refundPolicies[offerId] = RefundPolicy(refundBps, feePayer, buyerFeeShareBps);
        emit RefundPolicyUpdated(offerId, refundBps, feePayer, buyerFeeShareBps);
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
        whenNotPaused returns (uint256 orderId)
    {
        Offer storage offer = offers[offerId];
        address paymentToken = _requirePurchasable(offer, offerId);
        uint256 finalPrice = _calculatePrice(offer, params);

        // Pull payment into escrow
        IERC20(paymentToken).safeTransferFrom(msg.sender, address(this), finalPrice);

        orderId = _createOrder(offerId, offer, paymentToken, finalPrice, params);
    }

    /**
     * @notice Mint community tokens from the backing asset and pay the offer in ONE call
     * @dev The buyer approves the backing asset (e.g. USDC) to the Marketplace once. The Marketplace pulls the
     *      exact price, mints community tokens 1:1 into its own escrow through the public `mint` (no minter
     *      role needed) and creates the order. Refunds and dispute outcomes pay the buyer in community tokens.
     * @param offerId The offer to purchase
     * @param params Module-specific parameters (e.g. dates for HOUSING)
     * @param maxBackingAmount Slippage guard: revert when the quoted price is higher
     */
    function purchaseWithBacking(uint256 offerId, bytes calldata params, uint256 maxBackingAmount)
        external
        nonReentrant
        offerExists(offerId)
        whenNotPaused returns (uint256 orderId)
    {
        Offer storage offer = offers[offerId];
        address paymentToken = _requirePurchasable(offer, offerId);
        uint256 finalPrice = _calculatePrice(offer, params);
        if (finalPrice > maxBackingAmount) revert PriceAboveMax(finalPrice, maxBackingAmount);

        IERC20 backing = ICommunityTokenBacking(paymentToken).USDC();
        backing.safeTransferFrom(msg.sender, address(this), finalPrice);
        backing.forceApprove(paymentToken, finalPrice);
        uint256 minted = ICommunityTokenBacking(paymentToken).mint(finalPrice);
        backing.forceApprove(paymentToken, 0);
        if (minted != finalPrice) revert MintShortfall(finalPrice, minted);

        orderId = _createOrder(offerId, offer, paymentToken, finalPrice, params);

        emit OrderBackingMinted(orderId, msg.sender, finalPrice);
    }

    /// @dev Shared purchase checks; returns the community token (the only payment token)
    function _requirePurchasable(Offer storage offer, uint256 offerId) internal view returns (address paymentToken) {
        if (!_communityActive) revert CommunityNotActive(communityId);
        if (!offer.active) revert OfferNotActive(offerId);

        paymentToken = _communityToken;
        if (paymentToken == address(0)) revert CommunityTokenNotSet();
        // Fail closed: never create escrow that cannot be routed to the waterfall later
        if (address(revenueRouter) == address(0) || !revenueRouter.supportedTokens(paymentToken)) {
            revert RoutingUnavailable();
        }
    }

    /// @dev Shared order creation (module `consume` + order record); payment is already in escrow
    function _createOrder(
        uint256 offerId,
        Offer storage offer,
        address paymentToken,
        uint256 finalPrice,
        bytes calldata params
    ) internal returns (uint256 orderId) {
        // For non-GENERIC offers, call ModuleProduct to create resource
        uint256 expectedOrderId = nextOrderId;
        uint256 resourceId = 0;
        if (offer.kind != OfferKind.GENERIC && offer.productContract != address(0)) {
            resourceId = IModuleProduct(offer.productContract).consume(
                offer.productId, msg.sender, params, finalPrice, expectedOrderId
            );
        }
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

        orderPolicies[orderId] = refundPolicies[offerId];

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
        // A zero-amount order could never settle (the router rejects zero), so it is refused up front
        if (finalPrice == 0) revert Errors.InvalidInput("Zero price");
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
    function settleOrder(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = orders[orderId];
        Offer storage offer = offers[order.offerId];

        if (order.status != OrderStatus.FULFILLED) {
            revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        }

        // Ensure dispute window has passed
        if (block.timestamp <= order.fulfilledAt + DISPUTE_WINDOW) {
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
     * @notice Buyer takes the offer's refund policy remedy without any dispute
     * @dev Buyer only, FULFILLED order inside the dispute window with no open dispute. Refunds
     *      `amount * refundBps / 10000` and routes the remainder 100% to the RevenueRouter.
     */
    function claimPolicyRefund(uint256 orderId) external nonReentrant orderExists(orderId) whenNotPaused {
        Order storage order = orders[orderId];
        if (msg.sender != order.buyer) revert OnlyBuyer();
        if (order.status != OrderStatus.FULFILLED) revert InvalidStatus(order.status, OrderStatus.FULFILLED);
        if (block.timestamp > order.fulfilledAt + DISPUTE_WINDOW) revert DisputeWindowClosed();
        if (order.disputeId != 0) revert Errors.InvalidInput("Dispute already exists");

        uint16 refundBps = orderPolicies[orderId].refundBps;
        if (refundBps == 0) revert NoRefundPolicy();

        _applyPolicy(orderId, order, offers[order.offerId], refundBps);
    }

    /**
     * @dev Shared by `claimPolicyRefund` and the POLICY dispute outcome. Conservation: refund + routed == amount.
     */
    function _applyPolicy(uint256 orderId, Order storage order, Offer storage offer, uint16 refundBps) internal {
        uint256 refundAmount = (order.amount * refundBps) / BPS_DENOMINATOR;
        uint256 routedAmount = order.amount - refundAmount;

        bool fullRefund = refundAmount == order.amount;
        order.status =
            refundBps == 0 ? OrderStatus.SETTLED : (fullRefund ? OrderStatus.REFUNDED : OrderStatus.CANCELLED);

        if (refundAmount > 0) {
            IERC20(order.paymentToken).safeTransfer(order.buyer, refundAmount);
        }
        if (routedAmount > 0) {
            _routeRevenue(order, routedAmount);
        }

        if (offer.productContract != address(0)) {
            IModuleProduct(offer.productContract).onOrderSettled(
                offer.productId, order.resourceId, fullRefund ? OUTCOME_REFUNDED : OUTCOME_PAID
            );
        }

        if (refundBps == 0) {
            emit OrderSettled(orderId, order.amount, order.paymentToken);
        } else if (fullRefund) {
            emit OrderRefunded(orderId, refundAmount, order.paymentToken);
        } else {
            emit OrderCancelled(orderId, refundAmount, routedAmount, order.paymentToken);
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
        whenNotPaused returns (uint256 refundAmount)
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
     *      The seller/operator is never paid. The offer cohortTag is passed through (SHI-292).
     */
    function _routeRevenue(Order storage order, uint256 amount) internal {
        IERC20(order.paymentToken).forceApprove(address(revenueRouter), amount);
        // The offer's cohortTag gives that cohort first claim on the investor pool (0 = all cohorts)
        revenueRouter.routeRevenue(order.paymentToken, amount, offers[order.offerId].cohortTag);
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

        if (commerceDisputes.arbitrator() == address(0)) revert NoArbitrator();

        // Fee funding per offer policy: forward only what the buyer owes, the rest is returned below
        RefundPolicy memory policy = orderPolicies[orderId];
        uint256 forwardValue = 0;
        if (policy.feePayer == FeePayer.BUYER) {
            uint256 cost = commerceDisputes.arbitrationCost();
            if (msg.value < cost) revert FeeUnderpaid(cost, msg.value);
            forwardValue = msg.value; // CommerceDisputes refunds the excess to the buyer
        } else if (policy.feePayer == FeePayer.SPLIT) {
            uint256 buyerShare = (commerceDisputes.arbitrationCost() * policy.buyerFeeShareBps) / BPS_DENOMINATOR;
            if (msg.value < buyerShare) revert FeeUnderpaid(buyerShare, msg.value);
            forwardValue = buyerShare;
        }

        // Create dispute in CommerceDisputes
        uint256 disputeId = commerceDisputes.openDispute{value: forwardValue}(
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

        // Return whatever the buyer sent above their share
        if (msg.value > forwardValue && policy.feePayer != FeePayer.BUYER) {
            (bool ok,) = payable(order.buyer).call{value: msg.value - forwardValue}("");
            if (!ok) revert RefundFailed();
        }
    }

    /**
     * @notice IDisputeReceiver callback from CommerceDisputes
     * @dev Executes economic outcome (refund or settlement)
     */
    function onDisputeResolved(uint256 disputeId, uint8 outcomeValue) external override nonReentrant whenNotPaused {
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
        } else if (outcomeValue == 3) {
            // POLICY: arbitrator refused to rule, apply the offer refund policy (0 bps = community is paid)
            _applyPolicy(orderId, order, offer, orderPolicies[orderId].refundBps);
        } else {
            revert Errors.InvalidInput("Unknown dispute outcome");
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
