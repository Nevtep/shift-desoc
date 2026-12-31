# Marketplace Contract

## 🎯 Purpose & Role

The Marketplace holds the **orders and the money of the community's own store**. [StoreCatalog](StoreCatalog.md) holds what is sold, and [CommerceDisputes](CommerceDisputes.md) holds the claims.

- **No outside sellers.** The community is the seller. There is no seller commission and no platform fee.
- **Escrow.** The payment waits in this contract until the order is settled, refunded or cancelled.
- **Every sale goes to the RevenueRouter**: investors first, then workers and treasury (see [RevenueRouter](RevenueRouter.md)). Whoever delivers an order is not paid by it.
- **Accepted currencies.** Each offer has one currency. The default is the community's **investment currency**, fixed at deploy. See [Currencies](#currencies).

One Marketplace is deployed per community (constructor `(manager, _revenueRouter, _communityId, _usdc, _paramController, _catalog)`). Code: `contracts/modules/Marketplace.sol`.

## 🏗️ Orders

```solidity
enum OrderStatus { NONE, ESCROWED, FULFILLED, DISPUTED, SETTLED, REFUNDED, CANCELLED }
```

| Field | Meaning |
| --- | --- |
| `offerId`, `buyer`, `amount`, `currency` | What was bought, by whom, and the payment in escrow |
| `status`, `createdAt` | State and creation time |
| `deliverBy` | Last moment to deliver. 0 for offers of a stock provider, which has its own cancellation rules |
| `deliveredBy`, `fulfilledAt` | Who marked the delivery and when |
| `claimWindow` | Seconds to claim, fixed when the order is created |
| `resourceId`, `startsAt`, `endsAt` | Resource of the stock provider and its dates, for example a housing reservation |
| `heldBy` | The disputes contract that holds a claimed order |
| `refundedBps` | Share returned to the buyer once the order is closed |

### Deadlines

| Setting in ParamController | Default | Range |
| --- | --- | --- |
| `STORE_DELIVERY_PERIOD` | 14 days | 1 to 90 days |
| `STORE_CLAIM_WINDOW` | 3 days | 1 to 30 days |

A new value applies to orders created from then on.

## ⚙️ Key Functions

| Function | Who can call it |
| --- | --- |
| `purchase(offerId, params, maxPrice)` | Anyone |
| `markOrderDelivered(orderId, positionTokenId)` | A holder of the offer's delivery position, or the authority with token id 0 |
| `cancelUndeliveredOrder(orderId)` | Anyone, after `deliverBy` |
| `settleOrder(orderId)` | Anyone, after the claim window |
| `fulfillFromProduct(resourceId)`, `cancelFromProduct(resourceId, refundBps)` | The stock provider of the order |
| `holdOrder(orderId)` | `COMMERCE_DISPUTES_HOLDER_ROLE` (13), held by CommerceDisputes |
| `onDisputeResolved(orderId, refundAmount)` | `COMMERCE_DISPUTES_RESOLVER_ROLE` (20), only the contract that holds the order |
| `proposeCurrency(currency)`, `removeCurrency(currency)` | `ADMIN` |
| `acceptCurrency(currency)` | Anyone, after the objection window |
| `setRevenueRouter(router)` | `ADMIN`. While a cohort is owed, every owed cohort must approve the exact address in [InvestorApproval](InvestorApproval.md) |
| `setInvestorApproval(approval)` | `ADMIN`, once, at deploy |
| `pause()`, `unpause()` | `ADMIN` |

### Buying

1. The buyer approves the offer's currency and calls `purchase`.
2. The Marketplace takes one unit from StoreCatalog and checks that the currency is accepted (`CurrencyNotAccepted`) and that the RevenueRouter supports it (`RoutingUnavailable`).
3. It takes the exact price into escrow. A price above `maxPrice` is refused (`PriceAboveMax`).

For housing, `params` is `abi.encode(uint64 checkIn, uint64 checkOut)`, and [HousingManager](HousingManager.md) gives the price and creates the reservation. For other offers, `params` is empty.

### Delivery and settlement

- `markOrderDelivered` moves the order from `ESCROWED` to `FULFILLED`. It is refused after `deliverBy` (`DeliveryPeriodExpired`) and before the first day of a stay (`DeliveryNotStarted`).
- The claim window starts at the delivery. For a stay, it starts on the first day and ends one claim window after the last day.
- `settleOrder` sends the whole payment to the RevenueRouter. Nothing calls it automatically. An order of a stock provider settles after its window even if nobody marked it delivered.

### Cancellation before delivery

- `cancelUndeliveredOrder` returns the full payment to the buyer when nobody delivered in time. The money goes to the buyer, whoever calls.
- `cancelFromProduct` is the way out of a reservation: the buyer recovers the share set by the housing rules, and the rest goes to the RevenueRouter.

### Claims

After the delivery, or from the first day of a stay, the buyer recovers money only with a claim in CommerceDisputes. It needs an arbitrator.

- `holdOrder` moves the order to `DISPUTED` while the claim is open.
- `onDisputeResolved` closes it with the amount to refund: nothing (`SETTLED`), everything (`REFUNDED`) or a part (`CANCELLED`). The rest goes to the RevenueRouter.
- A CommerceDisputes that was replaced keeps the resolver role to close the orders it holds.

### Views

`getOrder`, `canClaim`, `canSettle`, `acceptedCurrency`, `pendingCurrency`, `usdc` (the investment currency), `catalog`, `productResourceOrder`.

## Currencies

The community approves the currencies its store accepts (for example a stablecoin, a wrapped asset or its own token). Each offer is priced in exactly one of them; the default is the investment currency, which is always accepted.

- `proposeCurrency(currency)` (restricted): with no cohort owed, the currency is accepted at once. While any cohort is still owed, it opens an objection window in [InvestorApproval](InvestorApproval.md) of `CURRENCY_OBJECTION_WINDOW` (ParamController, default 7 days, 1 to 30 days) and emits `CurrencyProposed`.
- `acceptCurrency(currency)` (anyone, after the window): accepts it unless a majority of any one owed cohort objected. Silence passes. Emits `CurrencyAccepted`; a blocked currency is closed as rejected instead (`CurrencyRejected`) and needs a new proposal and window. A currency already pending cannot be proposed again.
- `removeCurrency(currency)` (restricted): stops accepting a currency (never the investment currency); open orders still settle.
- The RevenueRouter must also support a currency (`setSupportedToken`) before offers in it can sell.

Investor cohorts earn only from sales in the investment currency. Sales in other currencies go to workers and treasury. The investment terms must state that a community could move sales to another currency and reduce what investors recover.

## 🛡️ Security Features

- **The refund plus the routed amount always equals the payment**, and an order closes only once.
- **No purchase without a route**: money that could not be sent to the RevenueRouter later is never taken.
- **Reentrancy guards** on every function that moves money.
- **Pause**: blocks `purchase`, `cancelUndeliveredOrder`, `settleOrder`, `cancelFromProduct` and `onDisputeResolved`. Marking a delivery, opening a claim and the settings stay available. A pause extends no deadline.

## 🔗 Integration Points

- **StoreCatalog**: the Marketplace holds `STORE_CHECKOUT_CALLER_ROLE` (19) to take and restore units.
- **RevenueRouter**: the Marketplace holds `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (6) to route each sale, with the offer's `projectId`.
- **HousingManager**: the Marketplace holds `HOUSING_MARKETPLACE_CALLER_ROLE` (14) for `consume` and `onOrderSettled`.
- **InvestorApproval**: the Marketplace holds `INVESTOR_APPROVAL_OBJECTION_ROLE` (22) to open objection windows.
- **CommerceDisputes**: its `disputeReceiver` is the Marketplace.

See the [Access Role Matrix](../guides/Access-Role-Matrix.md).

## 📡 Events

`OrderCreated`, `OrderFulfilled`, `OrderHeld`, `OrderSettled`, `OrderRefunded`, `OrderCancelled`, `CurrencyProposed`, `CurrencyAccepted`, `CurrencyRejected`, `CurrencyRemoved`, `RevenueRouterUpdated`, `InvestorApprovalSet`.
