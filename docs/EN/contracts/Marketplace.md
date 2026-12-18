# Marketplace Contract

## 🎯 Purpose & Role

The Marketplace is the **community's own storefront**, not an open third-party marketplace. One Marketplace is deployed per community (constructor `(manager, commerceDisputes, revenueRouter, communityId)`, `communityId` is immutable).

- **Offers are created by the community**: `createOffer` is `restricted`, so it is a governance proposal in Governance-managed mode or a direct admin call in Admin-managed mode. There are no third-party sellers and no seller commission.
- **Accepted currencies**: each offer is priced in one currency the community accepts. The default is the community's **investment currency** (the single token cohorts invest in, fixed at deploy). The same product may be offered in several currencies. Investor cohorts earn only from sales in the investment currency; there is no swap. Housing offers always use the investment currency, because the housing module quotes its prices in it. See [Currencies](#currencies).
- **Every sale goes entirely to the RevenueRouter** (investors first, then workers and treasury; see [RevenueRouter](RevenueRouter.md)). The offer's `seller` field is an **operator**: the address that marks an order fulfilled. The operator is never a payee.
- **Escrow lives in the Marketplace**: payment is held until the order settles, is refunded, or is cancelled.

Status: implemented (code: `contracts/modules/Marketplace.sol`).

## 🏗️ Data Structures

```solidity
enum OfferKind { GENERIC, HOUSING }

enum OrderStatus { NONE, ESCROWED, FULFILLED, DISPUTED, SETTLED, REFUNDED, CANCELLED }

enum FeePayer { BUYER, COMMUNITY, SPLIT }   // who funds the native arbitration fee

struct Offer {
    uint256 offerId;
    uint256 communityId;
    address seller;            // OPERATOR: fulfils orders, never a payee
    OfferKind kind;
    address productContract;   // ModuleProduct adapter (0 for GENERIC), e.g. HousingManager
    uint256 productId;         // module-specific id (unitId for HOUSING)
    uint256 basePrice;         // units of the offer's currency
    bool active;
    uint256 projectId;         // ProjectFactory project (0 = none): its sales also pay that project's cohorts
    address currency;          // accepted currency (0 = the investment currency)
    string metadataURI;
}

struct Order {
    uint256 orderId;
    uint256 offerId;
    address buyer;
    address currency;          // captured from the offer when the order is created
    uint256 amount;            // amount in escrow
    OrderStatus status;
    uint64 createdAt;
    uint64 fulfilledAt;        // 0 until fulfilled
    uint256 resourceId;        // module resource (reservationId for HOUSING)
    uint256 disputeId;         // CommerceDisputes id, 0 if none
}
```

`DISPUTE_WINDOW` is 3 days.

## ⚙️ Key Functions

### Offers (restricted: governance, or the admin in Admin-managed mode)

| Function | Notes |
| --- | --- |
| `createOffer(kind, productContract, productId, basePrice, projectId, currency, operator, metadataURI)` | Requires the community to be active (`CommunityNotActive`), a non-zero `operator`, `productContract != 0` for `HOUSING` and `== 0` for `GENERIC`. Not callable while paused. |
| `updateOffer(offerId, active, basePrice)` | Takes an offer down (`active = false`) or re-prices it (`basePrice = 0` keeps the current price). The operator cannot call it. There are no categories. |
| `setCommunityActive`, `setCommerceDisputes` | Module wiring. |
| `setRevenueRouter(router)` | The Marketplace keeps its own router address. Once set, changing it asks [InvestorApproval](InvestorApproval.md): while any cohort is owed, every owed cohort must approve that exact address (`InvestorApprovalRequired` otherwise). |
| `setInvestorApproval(address)` | Set once, at deploy. |
| `proposeCurrency`, `removeCurrency` | Accepted currencies, see [Currencies](#currencies). |
| `pause()` / `unpause()` | Circuit breaker, see below. |

For `HOUSING` offers the price comes from `HousingManager.quote` (unit price per night times nights); `basePrice` is ignored. A zero price is rejected.

### Buying (open to any wallet)

- `purchase(offerId, params, maxPrice)`: pulls the exact price, in the offer's currency, into escrow and creates the order (`ESCROWED`). `maxPrice` is a slippage guard (`PriceAboveMax`). For `HOUSING`, `params` is `abi.encode(uint64 checkIn, uint64 checkOut)` and the Marketplace calls `HousingManager.consume`.
- It reverts when the community is inactive, the offer is not active, the offer's currency is not accepted (`CurrencyNotAccepted`) or the RevenueRouter does not support it (`RoutingUnavailable`): escrow that cannot be routed later is never created. Refunds are paid in the order's currency.

### Fulfilment and settlement

- `markOrderFulfilled(orderId)`: only the offer's operator, `ESCROWED -> FULFILLED`, starts the dispute window.
- `fulfillFromProduct(resourceId)`: only the offer's own product module, for its own resource (HousingManager calls it on guest check-out). Same transition.
- `settleOrder(orderId)`: **permissionless** once `fulfilledAt + 3 days` has passed (`DisputeWindowActive` before). The whole amount is routed to the RevenueRouter (`OrderSettled`) and the product module is notified (`OUTCOME_PAID`). There is no automatic keeper: someone must call it. A UI, a script or any wallet can.
- There is no timeout path for an order that is never fulfilled: if the operator or the guest never completes the step, the escrow stays until a fulfil call happens.

### Cancellation

- `cancelFromProduct(resourceId, refundBps)`: only the offer's own product module (HousingManager on guest cancellation). Moves an `ESCROWED` order to `CANCELLED`, returns `refundBps` of the escrow to the buyer and routes the rest to the RevenueRouter; emits `OrderCancelled(orderId, refundAmount, sellerAmount, paymentToken)` (the third field is named `sellerAmount` in the ABI; it is the share routed to the RevenueRouter, not a payment to the operator). A generic order has no buyer-initiated cancel before fulfilment.

### Disputes

A dispute needs an **optional external arbitrator** plugged into [CommerceDisputes](CommerceDisputes.md). Commerce disputes are never judged by community jurors, because the community is the seller.

- `openOrderDispute(orderId, evidenceURI)` (payable): buyer only, `FULFILLED` order inside the window, one dispute per order. Reverts `NoArbitrator` when none is set. The native arbitration fee is funded per the order policy (`BUYER` pays all, `COMMUNITY` pays from the CommerceDisputes balance, `SPLIT` pays the buyer share); `FeeUnderpaid` when the buyer sends too little, any excess is returned.
- `onDisputeResolved(disputeId, outcome)` (only CommerceDisputes) applies the outcome:

| Outcome | Meaning | Effect |
| --- | --- | --- |
| `1` | REFUND_BUYER | Full escrow returns to the buyer, order `REFUNDED` (`OrderRefunded`). |
| `2` | PAY_SELLER (the community) | Whole amount routed to the RevenueRouter, order `SETTLED` (`OrderSettled`). |

- `onDisputeCancelled(disputeId)` (only CommerceDisputes): when governance cancels a dispute the order returns to `FULFILLED` with a fresh dispute window, so it can be settled or disputed once more.

Without an arbitrator a delivered order cannot be refunded.

### Views

`getOffer`, `getOrder`, `canOpenDispute`, `canSettle`, `communityActive`, `acceptedCurrency`, `pendingCurrency`.

## Currencies

The community approves the currencies its store accepts (for example a stablecoin, a wrapped asset or its own token). Each offer is priced in exactly one of them; the default is the investment currency, which is always accepted.

- `proposeCurrency(currency)` (restricted): with no cohort owed, the currency is accepted at once. While any cohort is still owed, it opens an objection window in [InvestorApproval](InvestorApproval.md) of `CURRENCY_OBJECTION_WINDOW` (ParamController, default 7 days, 1 to 30 days) and emits `CurrencyProposed`.
- `acceptCurrency(currency)` (anyone, after the window): accepts it unless a majority of any one owed cohort objected. Silence passes. Emits `CurrencyAccepted`; a blocked currency is closed as rejected instead (`CurrencyRejected`) and needs a new proposal and window. A currency already pending cannot be proposed again.
- `removeCurrency(currency)` (restricted): stops accepting a currency (never the investment currency); open orders still settle.
- The RevenueRouter must also support a currency (`setSupportedToken`) before offers in it can sell.

Investor cohorts earn only from sales in the investment currency. Sales in other currencies go to workers and treasury. The investment terms must state that a community could move sales to another currency and reduce what investors recover.

## 🛡️ Security Features

- **Fail-closed routing**: purchases revert unless the offer's currency is accepted (`CurrencyNotAccepted`) and the RevenueRouter supports it (`RoutingUnavailable`).
- **No seller payee**: no code path transfers sale proceeds to the operator; settlement, cancellations go through `RevenueRouter.routeRevenue(currency, amount, projectId)`.
- **Reentrancy guards** on purchase, settlement, refunds and dispute callbacks; callbacks only from the configured CommerceDisputes address; product callbacks only from the offer's product module.
- **Pause (SHI-284)**: `pause()` blocks `createOffer`, `purchase`, `settleOrder`, `cancelFromProduct` and `onDisputeResolved`. `markOrderFulfilled`, `fulfillFromProduct`, `openOrderDispute`, `onDisputeCancelled` and the admin setters stay available. `pause` and `unpause` are `restricted` (ADMIN: governance, or the admin in Admin-managed mode).

## 🔗 Integration Points

- **RevenueRouter**: receives every sale in the order's currency; the offer `projectId` is passed through so the sale also pays that project's cohorts (0 = general cohorts only).
- **InvestorApproval**: approves router replacements and counts objections to new currencies.
- **CommerceDisputes**: dispute creation and the resolution callbacks.
- **HousingManager**: implements `IModuleProduct` (`quote`, `consume`, `onOrderSettled`). See [HousingManager](HousingManager.md).
- **AccessManager roles**: the Marketplace holds `COMMERCE_DISPUTES_CALLER_ROLE` (to open disputes) and `HOUSING_MARKETPLACE_CALLER_ROLE` (to call the housing callbacks). The restricted setters and the offer functions are ADMIN (see [Access Role Matrix](../guides/Access-Role-Matrix.md)).
- **Deploy**: `BootstrapCoordinator` activates the Marketplace. The deploy sets the InvestorApproval address once and grants the Marketplace `INVESTOR_APPROVAL_OBJECTION_ROLE` (22). `scripts/hardhat/community-deploy-lib.ts` also wires `CommerceDisputes.setDisputeReceiver(marketplace)`.

> **Deploy wizard:** the Manager deploy wizard calls `setDisputeReceiver(marketplace)` on `CommerceDisputes` when the receiver is not already the Marketplace, and sets an arbitrator only when the admin supplies one (`apps/web/lib/deploy/factory-step-executor.ts`).

> **Manager:** the commerce panels use the storefront model: operator field and payment in the offer's currency.

## 📡 Events

`OfferCreated`, `OfferUpdated`, `OrderCreated`, `CurrencyProposed`, `CurrencyAccepted`, `CurrencyRemoved`, `RevenueRouterUpdated`, `InvestorApprovalSet`, `OrderFulfilled`, `OrderDisputeOpened`, `OrderDisputeCancelled`, `OrderDisputeResolved`, `OrderSettled`, `OrderRefunded`, `OrderCancelled`.
