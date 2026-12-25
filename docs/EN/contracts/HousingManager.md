# HousingManager Contract

## 🎯 Purpose & Role

HousingManager manages **community-owned housing units and their reservations**. Housing is sold through the community storefront: a reservation is a [Marketplace](Marketplace.md) order, paid in the investment currency, so HousingManager itself moves no money and has no staking.

- **Units are created by governance** (`createUnit` is `restricted`) and **owned by the community**: the single ERC-1155 unit token is minted to the community treasury (a Safe). There is no host or third-party listing.
- **The offer is a `PROVIDER` offer** of [StoreCatalog](StoreCatalog.md), with this contract as `provider` and the unit as `productId`. The contract must be an approved stock provider; the deploy approves it.
- **Reservations are Marketplace orders.** The Marketplace calls `quote` and `consume`; HousingManager records the reservation and the order id.
- **Investing in a house** uses the same cohort flow as any project (see [InvestmentCohortManager](InvestmentCohortManager.md)); this contract has no investor function.
- One HousingManager is deployed per community (constructor `(manager, communityId)`, `communityId` is immutable).

Status: implemented (code: `contracts/modules/HousingManager.sol`). It implements `IModuleProduct`.

## 🏗️ Data Structures

```solidity
struct Unit {
    uint256 unitId;
    uint256 communityId;
    address owner;                  // the community treasury at creation time
    string metadataURI;
    uint256 basePrice;              // per night, in the investment currency
    uint256 capacity;
    bool active;
    uint256 cancellationPolicyBps;  // 0 = use the default tiers
}

struct Reservation {
    uint256 reservationId;
    uint256 unitId;
    uint256 orderId;                // Marketplace order id
    address guest;
    uint64 checkInDate;
    uint64 checkOutDate;
    uint256 totalPrice;
    ReservationStatus status;
    uint64 checkedInAt;
    uint64 checkedOutAt;
}

enum ReservationStatus { NONE, PENDING, CHECKED_IN, CHECKED_OUT, CANCELLED, REFUNDED }
```

Also: `unitOccupied[unitId][day]` (day-level occupancy, prevents double booking), `orderToReservation[orderId]`, `reservationMarketplace[reservationId]`, `communityTreasury`, `paramController`. Stays are 1 to 90 nights (`MIN_STAY_NIGHTS`, `MAX_STAY_NIGHTS`); nights are counted as occupied day buckets.

## ⚙️ Key Functions

### Units (restricted: governance, or the admin in Admin-managed mode)

- `setCommunityTreasury(treasury)`: sets the owner of every unit token. It cannot change once a unit exists (`UnitsExist`). Deploy wires it to the same treasury as the RevenueRouter.
- `createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps)`: mints exactly one ERC-1155 per unit to `communityTreasury` (`TreasuryNotSet` if unset). There is no `unitOwner` argument. `cancellationPolicyBps` is the unit's own refund (0 = default tiers) and cannot exceed 10,000, 100% (SHI-344).
- `updateUnit(unitId, active, basePrice)`: toggles availability or re-prices (`basePrice = 0` keeps the price).
- `setParamController(paramController)`: policy source for the cancellation refund (see below).

Fractional ownership and time-share tokens are **not supported** (one token per unit); they are outside the current scope.

### Marketplace integration (`IModuleProduct`)

- `quote(unitId, params, basePrice)`: `unit.basePrice * nights`; `params` is `abi.encode(uint64 checkIn, uint64 checkOut)`. The suggested `basePrice` is ignored.
- `consume(unitId, buyer, params, amountPaid, orderId)`: restricted to the Marketplace (`HOUSING_MARKETPLACE_CALLER_ROLE`), not callable while paused. Validates availability, marks the days occupied and creates a `PENDING` reservation linked to the order. Emits `ReservationCreated(reservationId, unitId, orderId, guest, checkIn, checkOut)`.
- `onOrderSettled(unitId, reservationId, outcome)`: restricted to the Marketplace. Outcome `2` (refunded) sets the reservation `REFUNDED`, frees the dates and emits `ReservationRefunded`; outcome `1` (paid) needs no action.

### Reservation lifecycle

- `checkIn(reservationId)`: guest only, `PENDING`, on or after the check-in date.
- `checkOut(reservationId)`: guest only, `CHECKED_IN`. It then calls `Marketplace.fulfillFromProduct`, which moves the order to `FULFILLED`. The claim window of a stay runs from its check-out date, not from this call; when it ends, anyone can call `settleOrder`, even if the guest never checked out. The call is tolerant on purpose: an order already marked delivered does not block the guest's check-out.
- `cancelReservation(reservationId)`: guest only, `PENDING`, before the check-in date, not callable while paused. It frees the dates and calls `Marketplace.cancelFromProduct(reservationId, refundBps)`, which refunds `refundBps` of the escrow to the guest and routes the rest to the RevenueRouter. Emits `ReservationCancelled(reservationId, refundAmount)` and, when the refund is non-zero, `ReservationRefunded`.

### Cancellation refund policy

`getCancellationRefundBps(reservationId)` resolves in this order:

1. **Community policy** (ParamController, keyed by `communityId`), when `paramController` is set and the cutoff is non-zero: `HOUSING_CANCEL_CUTOFF` is the number of seconds before check-in at or beyond which the refund is 100%; inside the cutoff the refund is `HOUSING_CANCEL_LATE_REFUND_BPS` (capped at 10000).
2. The unit's own `cancellationPolicyBps`, when greater than zero.
3. Default tiers: 7 or more days before check-in 100%, 3 to 7 days 50%, fewer than 3 days 0%.

After check-in time the refund is 0. The deploy flows (hardhat script and Manager wizard) call `setParamController` and `setCommunityTreasury`; the two ParamController keys are set by an authorized caller through `ParamController.setUint256`.

## 🛡️ Security Features

- **AccessManager gating**: unit management and the Marketplace callbacks are `restricted`; guest actions are checked against `reservation.guest`.
- **Double-booking protection** through day-level occupancy.
- **Pause (SHI-284)**: `pause()` blocks `consume`, `onOrderSettled` and `cancelReservation`; `pause`/`unpause` are `restricted` (ADMIN).
- **No funds in this contract**: escrow stays in the Marketplace, so there is nothing to withdraw here.

## 🔗 Integration Points

- **Marketplace**: `quote`, `consume`, `onOrderSettled`, and the product-initiated `fulfillFromProduct` / `cancelFromProduct`.
- **CommerceDisputes**: HousingManager is **not** a dispute receiver and has no dispute function. A guest claims the reservation's Marketplace order (`CommerceDisputes.claimOrder`) when an arbitrator is configured; see [CommerceDisputes](CommerceDisputes.md).
- **ParamController**: cancellation policy keys.
- **Roles**: `HOUSING_MARKETPLACE_CALLER_ROLE` for `consume`/`onOrderSettled`; ADMIN for the rest (see [Access Role Matrix](../guides/Access-Role-Matrix.md)).

> **Manager:** the housing screen shows the refund preview and a "Cancel reservation" action that calls `cancelReservation` (`apps/web/components/commerce/housing-panel.tsx`).

## 📡 Events

`UnitCreated`, `UnitUpdated`, `CommunityTreasurySet`, `ParamControllerSet`, `ReservationCreated`, `CheckedIn`, `CheckedOut`, `ReservationCancelled`, `ReservationRefunded`.
