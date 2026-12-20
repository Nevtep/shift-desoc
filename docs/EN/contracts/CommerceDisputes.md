# CommerceDisputes Contract

## 🎯 Purpose & Role

**CommerceDisputes** handles the claim of a buyer about an order of the community store (housing reservations are store orders too). It is separate from [Engagements](Engagements.md), which verifies work.

The buyer says how much they want back. The community answers, and an external arbitrator decides only if the two sides do not agree. Community jurors never judge a claim: the community is the seller, so it cannot also be the judge.

- **The arbitrator is optional.** The authority sets one with `setArbitrator`. It must implement `IArbitratorV2` (ERC-792 style). No provider is built into the contract.
- **Without an arbitrator no order can be claimed.** The buyer then has no remedy after the delivery, and the store says so before the purchase. The refund of an order that nobody delivered does not need an arbitrator; see [Marketplace](Marketplace.md).
- **The money stays in the Marketplace** until the claim is closed. This contract only holds native currency to pay arbitration.

One CommerceDisputes is deployed per community (constructor `(manager, _communityId, _permissions, _paramController)`). Code: `contracts/modules/CommerceDisputes.sol`.

## How a Claim Works

```mermaid
sequenceDiagram
    participant B as Buyer
    participant CD as CommerceDisputes
    participant M as Marketplace
    participant C as Community
    participant A as Arbitrator

    B->>CD: claimOrder(orderId, amount, evidenceURI)
    CD->>M: holdOrder(orderId)
    alt The community accepts
        C->>CD: acceptClaim
    else The community offers less
        C->>CD: offerClaim
        B->>CD: acceptClaimOffer, or rejectClaimOffer with the fee
    else The community disagrees
        C->>CD: sendClaimToJury with the fee
    end
    opt Sent to the arbitrator
        A->>CD: rule(disputeId, ruling)
    end
    CD->>M: onDisputeResolved(orderId, refundAmount)
```

1. The buyer claims all or part of the payment, with evidence, inside the claim window. An order has **one claim**.
2. The community has `STORE_CLAIM_ANSWER_PERIOD` to answer: 3 days by default, 1 to 30 days. It accepts, offers a smaller amount or sends the claim to the arbitrator.
3. After an offer, the buyer has the same time to accept it or to send the claim to the arbitrator.
4. If a side stays silent, anyone closes the claim with `closeExpiredClaim`. A silent community pays the claim. A silent buyer takes the offer.

### Who pays the arbitrator

Whoever sends the claim to the arbitrator pays the whole fee, in the network's native currency.

- The community pays with the value it sends and, if that is not enough, with the balance of this contract.
- The buyer pays the full fee in the same transaction (`FeeUnderpaid` otherwise).
- The excess goes back to the sender.

## Rulings

The arbitrator chooses one of the two amounts and never another one.

| Ruling | Outcome | Refund to the buyer |
| --- | --- | --- |
| `1` | `REFUND_BUYER` | The claimed amount |
| `2` | `PAY_SELLER` | The community's offer, or nothing if there was none |
| Any other | `REFUSED` | The community's offer, or the claimed amount if there was none |

`rule` accepts only the arbitrator the dispute was created with (`NotArbitrator`, `DisputeNotFound`), and never fails because of an unknown ruling. Appeals, if any, happen inside the external court.

### If the arbitrator does not rule

- `finalizeDispute(disputeId, outcome)`: the authority decides, only after `ARBITRATION_TIMEOUT`, 90 days from the dispute (`ArbitrationInProgress` before).
- `cancelDispute(disputeId)`: the authority cancels the dispute. The claim opens again, with a new deadline for the side that had to answer.

## ⚙️ Key Functions

| Function | Who can call it |
| --- | --- |
| `claimOrder(orderId, amount, evidenceURI)` | The buyer |
| `acceptClaim(orderId, positionTokenId)`, `offerClaim(orderId, offer, positionTokenId)`, `sendClaimToJury(orderId, evidenceURI, positionTokenId)` | Position or credential chosen in [SBTPermissions](SBTPermissions.md), or the authority. Never the buyer of the order |
| `acceptClaimOffer(orderId)`, `rejectClaimOffer(orderId, evidenceURI)` | The buyer |
| `closeExpiredClaim(orderId)` | Anyone, after the deadline |
| `rule(arbitratorDisputeId, ruling)` | The arbitrator of the dispute |
| `submitEvidence(disputeId, evidenceURI)` | The buyer, whoever delivered the order and whoever answered for the community |
| `submitCommunityEvidence(disputeId, evidenceURI)` | `ADMIN` |
| `finalizeDispute(disputeId, outcome)`, `cancelDispute(disputeId)` | `ADMIN` |
| `fundArbitration()` | Anyone. Adds native currency for the fees of the community |
| `withdrawNative(to, amount)` | `ADMIN` |
| `setArbitrator(newArbitrator, extraData)`, `setDisputeTemplate(templateId, templateUri)`, `setDisputeReceiver(receiver)` | `ADMIN` |
| `pause()`, `unpause()` | `ADMIN` |
| `getClaim`, `getDispute`, `hasActiveDispute`, `arbitrationCost`, `openClaims` | Views |

### Settings

- `setArbitrator`: the zero address disables claims. Disputes already open keep their arbitrator. `extraData` belongs to the arbitrator, for example the court and the number of jurors. The usual duration depends on that court, so choose one with short periods. With Kleros, some courts resolve in about a week, and the general one can take several weeks with appeals.
- `setDisputeReceiver`: the Marketplace. It cannot change while claims are open (`OpenClaims`), because their money is in the current one.
- `setDisputeTemplate`: the text the arbitrator shows to its jurors.

## 🛡️ Security Features

- Nobody answers their own claim (`OwnClaim`).
- The buyer cannot claim more than the order paid.
- **Pause**: blocks `rule`, `finalizeDispute` and `cancelDispute`. Claims and answers stay available. A ruling sent during a pause fails, and whether it is sent again depends on the arbitrator. The pause of the Marketplace also stops a claim from closing.

## 🔗 Integration and Deployment

- **Roles**: this contract holds two roles of the Marketplace: `COMMERCE_DISPUTES_HOLDER_ROLE` (13) for `holdOrder` and `COMMERCE_DISPUTES_RESOLVER_ROLE` (20) for `onDisputeResolved`. When it is replaced, the old one loses the role 13 and keeps the role 20 until its claims are closed. See the [Access Role Matrix](../guides/Access-Role-Matrix.md).
- **Deploy scripts**: they set the Marketplace as `disputeReceiver`. They set an arbitrator when `COMMERCE_ARBITRATOR` has an address, with empty `extraData`.
- **Deploy wizard of the Manager**: it sets an arbitrator only when the admin gives one.
- **Later**: the authority sets or changes it with `setArbitrator`.

```typescript
// The authority plugs an arbitrator and funds the fees the community may pay
await commerceDisputes.setDisputeTemplate(templateId, "ipfs://<dispute-template>");
await commerceDisputes.setArbitrator(arbitratorAddress, extraData);
await commerceDisputes.fundArbitration({ value: parseEther("0.05") });

// The buyer claims part of an order, then refuses the community's offer
await commerceDisputes.claimOrder(orderId, amount, "ipfs://<evidence>");
await commerceDisputes.rejectClaimOffer(orderId, "ipfs://<evidence>", {
  value: await commerceDisputes.arbitrationCost(),
});
```

## 📡 Events

- Claims: `OrderClaimed`, `OrderClaimOffered`, `OrderClaimClosed`, `OrderDisputeCancelled`.
- Disputes: `DisputeOpened`, `DisputeResolved`, `DisputeCancelled`, and the standard `DisputeRequest`, `Dispute`, `Ruling`, `Evidence` and `MetaEvidence`.
- Settings and funds: `DisputeReceiverUpdated`, `ArbitratorUpdated`, `DisputeTemplateUpdated`, `ArbitrationFunded`, `NativeWithdrawn`.

The indexer does not project the settings and funds events, nor `Dispute`. Read the current arbitrator from the contract.
