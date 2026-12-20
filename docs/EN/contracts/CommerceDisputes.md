# CommerceDisputes Contract

## 🎯 Purpose & Role

**CommerceDisputes** handles disputes between a buyer and the community about a Marketplace order (housing reservations are Marketplace orders too). It is deployed once per community (constructor `(manager, communityId)`, `communityId` is immutable) and is separate from [Engagements](Engagements.md), which verifies work.

Commerce disputes are **not judged by community jurors**: the community is the seller, so it cannot also be the judge. The contract offers two layers instead:

1. **Cancellation before delivery**: the only refund a buyer takes alone. After delivery there is only the claim, which needs a configured arbitrator. See [Marketplace](Marketplace.md).
2. **Optional external arbitrator**: governance (or the admin in Admin-managed mode) plugs an arbitrator that implements the ERC-792 style `IArbitratorV2` interface with `setArbitrator`. Rulings come back through the `IArbitrableV2.rule` callback and evidence uses ERC-1497 events. **No provider is hardcoded**, integrated or recommended in the contract. Appeal rounds, if any, live inside the external court; Shift builds none.

Without an arbitrator, no dispute can be opened and a buyer has no remedy after delivery; the store says so before the purchase.

Status: implemented (code: `contracts/modules/CommerceDisputes.sol`). The internal jury (`setJuryConfig`, `requestJury`, `drawJury`, `castVote`) was removed.

## 🏗️ Data Structures

```solidity
enum DisputeType { MARKETPLACE_ORDER, HOUSING_RESERVATION }

enum DisputeOutcome { NONE, REFUND_BUYER, PAY_SELLER, REFUSED }

enum DisputeStatus { OPEN, RESOLVED, CANCELLED }

struct DisputeRecord {
    uint256 disputeId;
    DisputeType disputeType;
    uint256 relatedId;          // orderId for MARKETPLACE_ORDER
    address buyer;
    address seller;             // the offer operator
    uint256 amount;             // escrowed amount in dispute
    string evidenceURI;
    DisputeOutcome outcome;
    DisputeStatus status;
    uint64 createdAt;
    uint64 resolvedAt;
    address arbitrator;         // arbitrator used FOR THIS dispute
    uint256 arbitratorDisputeId;
}
```

Other state: `disputeReceiver` (the Marketplace), `arbitrator` and `arbitratorExtraData`, `disputeTemplateId` / `disputeTemplateUri`, `activeDisputeFor[type][relatedId]` (one open dispute per resource), `ARBITRATION_TIMEOUT = 90 days`.

Today only the Marketplace opens disputes (it holds the caller role); `HousingManager` is not a dispute receiver. A housing reservation is disputed through its Marketplace order.

## ⚙️ Key Functions

### Opening a dispute

```solidity
function openDispute(
    DisputeType disputeType,
    uint256 relatedId,
    address buyer,
    address seller,
    uint256 amount,
    string calldata evidenceURI
) external payable restricted nonReentrant returns (uint256 disputeId)
```

There is **no `communityId` argument**: the contract is scoped to its own community. Only the account holding `COMMERCE_DISPUTES_CALLER_ROLE` (the Marketplace) can call it; buyers go through `Marketplace.openOrderDispute`. The function reverts `NoArbitrator` without an arbitrator and `DisputeAlreadyExists` for a resource that already has an open dispute. It creates the dispute at the arbitrator (`createDispute(2, extraData)`, two choices), emits `DisputeOpened`, `DisputeRequest`, `Dispute` and the first `Evidence`, pays the arbitration fee from `msg.value` first and then from the contract's native balance, and returns any excess to the buyer.

### Rulings

The arbitrator calls `rule(arbitratorDisputeId, ruling)` (the `IArbitrableV2` callback; only the arbitrator the dispute was created with, else `NotArbitrator` / `DisputeNotFound`). It never reverts for an out-of-range ruling:

| Ruling | Outcome | Marketplace effect |
| --- | --- | --- |
| `1` | `REFUND_BUYER` (receiver code `1`) | Full escrow back to the buyer. |
| `2` | `PAY_SELLER` (receiver code `2`) | Whole amount routed to the RevenueRouter: the community is paid, not an individual seller. |
| `0` or any other | `REFUSED` (the jury declined to rule) | The buyer gets the community's offer if there was one, otherwise the claimed amount. |

Each resolution sets the dispute `RESOLVED`, emits `DisputeResolved`, and calls `IDisputeReceiver.onDisputeResolved(disputeId, code)`. Receivers must implement both callbacks of `IDisputeReceiver`: `onDisputeResolved` and `onDisputeCancelled`. A dispute cannot be resolved while no receiver is set (`NoReceiver`).

### Governance escape hatches (restricted)

- `finalizeDispute(disputeId, outcome)`: only after `ARBITRATION_TIMEOUT` (90 days from creation) so it cannot pre-empt the arbitrator (`ArbitrationInProgress` before). `outcome` cannot be `NONE`.
- `cancelDispute(disputeId)`: cancels an open dispute and calls `onDisputeCancelled`; the Marketplace puts the order back to `FULFILLED` with a fresh dispute window.

### Evidence (ERC-1497)

- `submitEvidence(disputeId, evidenceURI)`: the buyer or the operator, while the dispute is open.
- `submitCommunityEvidence(disputeId, evidenceURI)` (restricted): governance/admin on behalf of the community.
- `setDisputeTemplate(templateId, templateUri)` (restricted): template used in `DisputeRequest` and `MetaEvidence`.

### Configuration and funding (restricted)

- `setDisputeReceiver(receiver)`: must be the Marketplace.
- `setArbitrator(arbitrator, extraData)`: `address(0)` disables the hook. Disputes already open keep the arbitrator they were created with. `extraData` is arbitrator specific. The limit is a safety net for an arbitrator that never answers; the normal duration depends on the court chosen in `extraData`, so choose one with short periods. With Kleros, some courts resolve in about a week, and the general one can take several weeks with appeals.
- `arbitrationCost()`: view, native cost at the current arbitrator (reverts `NoArbitrator` if none).
- `fundArbitration()` and the `receive` function top up the native balance that pays the arbitration fee when the offer policy says `COMMUNITY` or `SPLIT`. `withdrawNative(to, amount)` (restricted) takes back balance that is not needed.

## 🛡️ Security Features

- `openDispute` is role-gated; `rule` is accepted only from the dispute's own arbitrator.
- **Pause (SHI-284)**: `pause()` blocks `rule`, `finalizeDispute` and `cancelDispute`, so no outcome is applied while paused (a `rule` call made during a pause reverts, so whether and how the ruling is delivered again after `unpause()` depends on the arbitrator). Opening disputes and submitting evidence are not paused. `pause` and `unpause` are `restricted` (ADMIN). The Marketplace pause also blocks `onDisputeResolved`.
- Funds never sit here: the escrow stays in the Marketplace until an outcome is applied.
- Fee accounting only touches native currency; the contract never holds the buyer's order funds.

## 🔗 Integration and Deployment

- **Marketplace**: the only opener and the dispute receiver.
- **Roles**: the Marketplace holds `COMMERCE_DISPUTES_CALLER_ROLE`; every other function above is ADMIN (see [Access Role Matrix](../guides/Access-Role-Matrix.md)).
- **Deploy**: `scripts/hardhat/community-deploy-lib.ts` calls `setDisputeReceiver(marketplace)`. No deploy path sets an arbitrator: governance chooses one with `setArbitrator`.

> **Deploy wizard:** the Manager deploy wizard calls `setDisputeReceiver(marketplace)` when needed, and `setArbitrator` only when the admin provides an arbitrator; with no arbitrator there are no claims.

> **Indexer:** the indexer projects `DisputeOpened`, `DisputeRequest`, `Ruling`, `Evidence`, `MetaEvidence`, `DisputeResolved` and `DisputeCancelled`; the removed jury events are not projected. `ArbitratorUpdated` is not projected (the current arbitrator is readable on chain).

## 🎛️ Configuration Example

```typescript
// Governance or the admin wires the module (restricted functions)
await commerceDisputes.setDisputeReceiver(marketplaceAddress);

// Optional: plug an ERC-792 style arbitrator
await commerceDisputes.setDisputeTemplate(templateId, "ipfs://<dispute-template>");
await commerceDisputes.setArbitrator(arbitratorAddress, extraData);

// Optional: fund the arbitration fee for offers whose policy says COMMUNITY or SPLIT
await commerceDisputes.fundArbitration({ value: parseEther("0.05") });

// Buyer side (through the Marketplace, payable with the buyer's fee share)
await marketplace.openOrderDispute(orderId, "ipfs://<evidence>", { value: fee });
```

## 🔍 Business Value

- **Buyers** get an independent ruling when a court is configured; without one they can only cancel before delivery, and are told so before buying.
- **The community** is protected from judging its own case and keeps a bounded governance fallback (timeout finalization, cancellation).
- **Neutrality**: the hook follows the market standard instead of a custom interface, so a community can change arbitrator without a contract change.
