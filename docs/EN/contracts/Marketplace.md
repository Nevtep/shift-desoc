# Marketplace Contract

## 🎯 Purpose & Role

The Marketplace is the **community's own storefront**, not an open third-party marketplace. One Marketplace is deployed per community (constructor `(manager, commerceDisputes, revenueRouter, communityId)`, `communityId` is immutable).

- **Offers are created by the community**: `createOffer` is `restricted`, so it is a governance proposal in Governance-managed mode or a direct admin call in Admin-managed mode. There are no third-party sellers and no seller commission.
- **One payment token**: the community token, which is always backed 1:1 by a stablecoin (see [CommunityToken](CommunityToken.md)). There is no stablecoin listing path and no price discount.
- **Every sale goes entirely to the RevenueRouter waterfall** (workers, treasury, investors; see [RevenueRouter](RevenueRouter.md)). The offer's `seller` field is an **operator**: the address that marks an order fulfilled. The operator is never a payee.
- **Escrow lives in the Marketplace**: payment is held until the order settles, is refunded, or is cancelled.

Status: implemented (code: `contracts/modules/Marketplace.sol`).

## 🏗️ Data Structures

```solidity
enum OfferKind { GENERIC, HOUSING }

enum OrderStatus { NONE, ESCROWED, FULFILLED, DISPUTED, SETTLED, REFUNDED, CANCELLED }

enum FeePayer { BUYER, COMMUNITY, SPLIT }   // who funds the native arbitration fee

struct RefundPolicy {
    uint16 refundBps;          // 0 = no policy remedy
    FeePayer feePayer;
    uint16 buyerFeeShareBps;   // buyer share of the fee when feePayer == SPLIT
}

struct Offer {
    uint256 offerId;
    uint256 communityId;
    address seller;            // OPERATOR: fulfils orders, never a payee
    OfferKind kind;
    address productContract;   // ModuleProduct adapter (0 for GENERIC), e.g. HousingManager
    uint256 productId;         // module-specific id (unitId for HOUSING)
    uint256 basePrice;         // community-token units (1:1 with the backing stablecoin units)
    bool active;
    uint256 cohortTag;         // 0 = all cohorts, else the cohort with first claim on the investor pool
    string metadataURI;
}

struct Order {
    uint256 orderId;
    uint256 offerId;
    address buyer;
    address paymentToken;      // always the community token
    uint256 amount;            // amount in escrow
    OrderStatus status;
    uint64 createdAt;
    uint64 fulfilledAt;        // 0 until fulfilled
    uint256 resourceId;        // module resource (reservationId for HOUSING)
    uint256 disputeId;         // CommerceDisputes id, 0 if none
}
```

`DISPUTE_WINDOW` is 3 days. The refund policy of an offer is copied into `orderPolicies[orderId]` when the order is created, so later policy changes never alter paid orders.

## ⚙️ Key Functions

### Offers (restricted: governance, or the admin in Admin-managed mode)

| Function | Notes |
| --- | --- |
| `createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI)` | Requires the community to be active (`CommunityNotActive`), a non-zero `operator`, `productContract != 0` for `HOUSING` and `== 0` for `GENERIC`. Not callable while paused. |
| `updateOffer(offerId, active, basePrice)` | Takes an offer down (`active = false`) or re-prices it (`basePrice = 0` keeps the current price). The operator cannot call it. There are no categories. |
| `setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)` | Per-offer remedy; both bps values must be at most 10000. |
| `setCommunityActive`, `setCommunityToken`, `setCommerceDisputes`, `setRevenueRouter` | Module wiring. |
| `pause()` / `unpause()` | Circuit breaker, see below. |

For `HOUSING` offers the price comes from `HousingManager.quote` (unit price per night times nights); `basePrice` is ignored. A zero price is rejected.

### Buying (open to any wallet)

- `purchase(offerId, params)`: pulls the exact price in community tokens into escrow and creates the order (`ESCROWED`). For `HOUSING`, `params` is `abi.encode(uint64 checkIn, uint64 checkOut)` and the Marketplace calls `HousingManager.consume`.
- `purchaseWithBacking(offerId, params, maxBackingAmount)`: mint-and-pay in one call. The buyer approves the backing stablecoin (USDC) to the Marketplace once; the Marketplace pulls the exact price, mints community tokens 1:1 into its own escrow through the public `CommunityToken.mint` and creates the order. `maxBackingAmount` is a slippage guard (`PriceAboveMax`). Emits `OrderBackingMinted`. Refunds are paid in community tokens.
- Both revert when the community is inactive, the offer is not active, no community token is set (`CommunityTokenNotSet`) or the RevenueRouter does not support the community token (`RoutingUnavailable`): escrow that cannot be routed later is never created.

### Fulfilment and settlement

- `markOrderFulfilled(orderId)`: only the offer's operator, `ESCROWED -> FULFILLED`, starts the dispute window.
- `fulfillFromProduct(resourceId)`: only the offer's own product module, for its own resource (HousingManager calls it on guest check-out). Same transition.
- `settleOrder(orderId)`: **permissionless** once `fulfilledAt + 3 days` has passed (`DisputeWindowActive` before). The whole amount is routed to the RevenueRouter (`OrderSettled`) and the product module is notified (`OUTCOME_PAID`). There is no automatic keeper: someone must call it. A UI, a script or any wallet can.
- There is no timeout path for an order that is never fulfilled: if the operator or the guest never completes the step, the escrow stays until a fulfil call happens.

### Refund policy and cancellation

- `claimPolicyRefund(orderId)`: the buyer, on a `FULFILLED` order inside the dispute window with no open dispute, takes the offer's policy remedy without a dispute. `amount * refundBps / 10000` returns to the buyer and the remainder is routed to the RevenueRouter. A full refund ends in `REFUNDED`, a partial one in `CANCELLED` (`OrderCancelled`). It reverts `NoRefundPolicy` when `refundBps` is 0.
- `cancelFromProduct(resourceId, refundBps)`: only the offer's own product module (HousingManager on guest cancellation). Moves an `ESCROWED` order to `CANCELLED`, returns `refundBps` of the escrow to the buyer and routes the rest to the RevenueRouter; emits `OrderCancelled(orderId, refundAmount, retainedAmount, paymentToken) (the fourth field is named `sellerAmount` in the ABI; it is the share routed to the RevenueRouter, not a payment to the operator)`. A generic order has no buyer-initiated cancel before fulfilment.

### Disputes

A dispute needs an **optional external arbitrator** plugged into [CommerceDisputes](CommerceDisputes.md). Commerce disputes are never judged by community jurors, because the community is the seller.

- `openOrderDispute(orderId, evidenceURI)` (payable): buyer only, `FULFILLED` order inside the window, one dispute per order. Reverts `NoArbitrator` when none is set. The native arbitration fee is funded per the order policy (`BUYER` pays all, `COMMUNITY` pays from the CommerceDisputes balance, `SPLIT` pays the buyer share); `FeeUnderpaid` when the buyer sends too little, any excess is returned.
- `onDisputeResolved(disputeId, outcome)` (only CommerceDisputes) applies the outcome:

| Outcome | Meaning | Effect |
| --- | --- | --- |
| `1` | REFUND_BUYER | Full escrow returns to the buyer, order `REFUNDED` (`OrderRefunded`). |
| `2` | PAY_SELLER (the community) | Whole amount routed to the RevenueRouter, order `SETTLED` (`OrderSettled`). |
| `3` | POLICY (the arbitrator refused to rule) | The order policy applies: `refundBps` to the buyer, the rest routed; with 0 bps the community is paid. |

- `onDisputeCancelled(disputeId)` (only CommerceDisputes): when governance cancels a dispute the order returns to `FULFILLED` with a fresh dispute window, so it can be settled or disputed once more.

Without an arbitrator the refund policy is the only remedy.

### Views

`getOffer`, `getOrder`, `canOpenDispute`, `canSettle`, `communityTokens`, `communityActive`.

## 🛡️ Security Features

- **Fail-closed routing**: purchases revert unless the RevenueRouter supports the community token.
- **No seller payee**: no code path transfers sale proceeds to the operator; settlement, policy remainders and cancellations go through `RevenueRouter.routeRevenue(token, amount, cohortTag)`.
- **Reentrancy guards** on purchase, settlement, refunds and dispute callbacks; callbacks only from the configured CommerceDisputes address; product callbacks only from the offer's product module.
- **Pause (SHI-284)**: `pause()` blocks `createOffer`, `purchase`, `purchaseWithBacking`, `settleOrder`, `claimPolicyRefund`, `cancelFromProduct` and `onDisputeResolved`. `markOrderFulfilled`, `fulfillFromProduct`, `openOrderDispute`, `onDisputeCancelled` and the admin setters stay available. `pause` and `unpause` are `restricted` (ADMIN: governance, or the admin in Admin-managed mode).

## 🔗 Integration Points

- **CommunityToken**: payment token and mint-and-pay backing.
- **RevenueRouter**: receives every sale; the offer `cohortTag` is passed through so that cohort has first claim on the investor-pool share (0 = all cohorts).
- **CommerceDisputes**: dispute creation and the resolution callbacks.
- **HousingManager**: implements `IModuleProduct` (`quote`, `consume`, `onOrderSettled`). See [HousingManager](HousingManager.md).
- **AccessManager roles**: the Marketplace holds `COMMERCE_DISPUTES_CALLER_ROLE` (to open disputes) and `HOUSING_MARKETPLACE_CALLER_ROLE` (to call the housing callbacks). The restricted setters and the offer functions are ADMIN (see [Access Role Matrix](../guides/Access-Role-Matrix.md)).
- **Deploy**: `BootstrapCoordinator` activates the Marketplace and sets the community token. `scripts/hardhat/community-deploy-lib.ts` also wires `CommerceDisputes.setDisputeReceiver(marketplace)`.

> **Deploy wizard:** the Manager deploy wizard calls `setDisputeReceiver(marketplace)` on `CommerceDisputes` when the receiver is not already the Marketplace, and sets an arbitrator only when the admin supplies one (`apps/web/lib/deploy/factory-step-executor.ts`).

> **Manager:** the commerce panels use the storefront model: operator field, community-token payment, refund policy and one-transaction mint-and-pay checkout (`purchaseWithBacking`, one USDC approval when short).

## 📡 Events

`OfferCreated`, `OfferUpdated`, `RefundPolicyUpdated`, `OrderCreated`, `OrderBackingMinted`, `OrderFulfilled`, `OrderDisputeOpened`, `OrderDisputeCancelled`, `OrderDisputeResolved`, `OrderSettled`, `OrderRefunded`, `OrderCancelled`.
