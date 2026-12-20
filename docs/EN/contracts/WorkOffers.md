# WorkOffers Contract

WorkOffers pays for **one-off work from escrow**. The community treasury or a member publishes a task with its payment, one person takes it and delivers a normal engagement, the usual jury verifies it and the worker is paid. [Engagements](Engagements.md) verifies the work; this contract only holds the money and decides who receives it.

## Purpose & Role

- Whoever publishes an offer pays for it. The payment stays in this contract from that moment.
- One person works on each offer, with a deadline. If they do not deliver in time, the offer can be opened again.
- The jury of the engagement decides first. The side that lost can then take the work to an **external arbitrator**: the funder after an approval, the worker after a rejection.
- If that side does nothing, the jury's decision stands.
- The funder alone can never keep both the work and the money.

One WorkOffers is deployed per community. It is registered in [CommunityRegistry](CommunityRegistry.md) as an extension module under the key `keccak256("workOffers")`. Code: `contracts/modules/WorkOffers.sol`.

## Core Architecture

```solidity
constructor(address manager, uint256 _communityId, address _permissions, address _communityRegistry)

uint64  public constant ARBITRATION_TIMEOUT = 90 days;   // how long the arbitrator has to rule, from the dispute

uint256 public immutable communityId;
ICommunityRegistry public immutable communityRegistry;   // source of the current modules and treasury
ISBTPermissions public immutable permissions;            // who manages the treasury's offers

address public arbitrator;                               // for offers published from now on; 0 = nothing can be published
bytes   public arbitratorExtraData;

uint256 public lastOfferId;
mapping(address => uint256) public taskOf;               // the offer each worker holds, 0 = none
mapping(uint256 => mapping(address => bool)) public cannotTakeAgain;
```

### What an offer holds

| Field | Meaning |
| --- | --- |
| `terms.funder`, `terms.fromTreasury` | Who paid, and whether it was the community treasury |
| `terms.actionTypeId` | The ValuableAction the delivered engagement must have |
| `terms.currency`, `terms.amount` | The payment |
| `terms.deliveryPeriod` | Seconds to deliver, from when the task is taken (1 to 365 days) |
| `terms.reviewPeriod` | Seconds to go to the arbitrator, from when the review starts |
| `terms.engagements`, `terms.arbitrator`, `terms.arbitratorExtraData` | The contracts that decide about this offer |
| `terms.descriptionURI` | Link to the description of the task |
| `status` | See the life of an offer below |
| `chosenWorker` | The only one who can take it; zero = any member |
| `worker`, `deadline`, `engagementsBefore`, `engagementId` | Who holds it, until when, the last engagement id when it was taken, and the delivered engagement |
| `approved`, `reviewEnds`, `disputedAt`, `disputeId` | What the jury finally decided, the end of the review, and the dispute |

## The Life of an Offer

```mermaid
stateDiagram-v2
    [*] --> OPEN: publish
    OPEN --> TAKEN: take
    OPEN --> REFUNDED: cancel
    TAKEN --> OPEN: giveBack, or reopen after the deadline
    TAKEN --> REFUNDED: cancel after the deadline
    TAKEN --> DELIVERED: deliver
    DELIVERED --> REVIEW: startReview, jury approved
    DELIVERED --> REJECTED: startReview, jury rejected
    REVIEW --> PAID: accept, or settle after the review
    REVIEW --> DISPUTED: object
    REJECTED --> DISPUTED: disputeRejection
    REJECTED --> OPEN: reopen after the review
    REJECTED --> REFUNDED: cancel after the review
    DISPUTED --> RULED_WORKER: rule for the worker
    DISPUTED --> RULED_FUNDER: rule for the funder
    DISPUTED --> PAID: settle without a ruling, jury approved
    DISPUTED --> REFUNDED: settle without a ruling, jury rejected
    RULED_WORKER --> PAID: settle
    RULED_FUNDER --> REFUNDED: settle
    PAID --> [*]
    REFUNDED --> [*]
```

1. **Publish.** The funder approves the currency for WorkOffers and calls `publish`. The contract must receive exactly the amount.
2. **Take.** Any member can take an open offer. If a worker was chosen, only that address can take it, member or not. The time to deliver starts now.
3. **Deliver.** The worker submits an engagement in `Engagements` and links it with `deliver` before the deadline. It must be theirs, have the offer's action type and have been submitted after the task was taken.
4. **Verify.** The jury of the engagement decides. The worker can appeal a rejection as in any engagement.
5. **Review.** Once the decision is final (`Engagements.isFinal`), anyone calls `startReview`. The review period starts. A rejection because the jury never voted counts as a rejection.
6. **Close.** The funder accepts, the review period ends, or the arbitrator rules. Anyone can then call `settle`.

### The arbitrator

| Situation | Who can go to the arbitrator | If they do nothing |
| --- | --- | --- |
| The jury approved (`REVIEW`) | The funder, with `object` | Anyone settles and the worker is paid |
| The jury rejected (`REJECTED`) | The worker, with `disputeRejection` | Anyone can reopen the offer, and the funder can cancel it |

Both need evidence, must arrive before `reviewEnds` and open the dispute in the same transaction. Whoever calls pays the arbitration fee in native currency; any excess is returned.

| Ruling | Result |
| --- | --- |
| `1` | The worker is paid |
| `2` | The money goes back |
| Any other value | The jury's decision stands |
| None within `ARBITRATION_TIMEOUT` | The jury's decision stands, also if a ruling arrives later |

`rule` only records the result. `settle` moves the money. A ruling for the funder closes the offer; it does not open again.

`setArbitrator(arbitrator, extraData)` chooses the arbitrator. The limit is a safety net for an arbitrator that never answers; the normal duration depends on the court chosen in `extraData`, so choose one with short periods. With Kleros, some courts resolve in about a week, and the general one can take several weeks with appeals.

## Key Functions & Logic

| Function | Who | Purpose |
| --- | --- | --- |
| `publish(actionTypeId, currency, amount, deliveryPeriod, chosenWorker, descriptionURI)` | The community treasury or a member; `whenNotPaused` | Publishes the task and puts the payment in escrow. Returns the `offerId`. |
| `chooseWorker(offerId, worker, positionTokenId)` | Whoever manages the offer | Chooses who can take an open offer (zero = any member). It also lets someone who gave it back, missed the deadline or was rejected take it again. Nobody can choose themselves or the funder. |
| `take(offerId)` | A member, or the chosen worker; `whenNotPaused` | Takes an open offer. |
| `giveBack(offerId)` | The worker | Opens the offer again, also after the deadline. |
| `deliver(offerId, engagementId)` | The worker, before the deadline | Links the engagement and frees the worker to take another task. |
| `startReview(offerId)` | Anyone, once the jury's decision is final | Starts the review period. |
| `accept(offerId, positionTokenId)` | Whoever manages the offer | Pays the worker now. Only for approved work. |
| `object(offerId, evidenceURI, positionTokenId)` | Whoever manages the offer; payable | Takes approved work to the arbitrator. |
| `disputeRejection(offerId, evidenceURI)` | The worker; payable | Takes a final rejection to the arbitrator. |
| `submitEvidence(offerId, evidenceURI, positionTokenId)` | The worker, or whoever manages the offer | Adds evidence while the dispute is open. |
| `rule(disputeId, ruling)` | The offer's arbitrator | Records the ruling. |
| `settle(offerId)` | Anyone | Sends the money after a ruling, an unanswered review of approved work or a silent arbitrator. |
| `reopen(offerId)` | Anyone | Opens the offer again after a missed deadline, or after a rejection that the worker did not dispute in time. |
| `cancel(offerId, positionTokenId)` | Whoever manages the offer | Returns the whole payment while the offer is open, and in the same two cases as `reopen`. |
| `setArbitrator(arbitrator, extraData)` | ADMIN (Timelock in governance mode) | Arbitrator for offers published from now on. |
| `pause()` / `unpause()` | ADMIN | Stops and restores `publish` and `take`. |

Views: `getOffer(offerId)`, `arbitrationCost(offerId)`, `taskOf(worker)`, `cannotTakeAgain(offerId, worker)`, `lastOfferId()`, `arbitrator()`, `arbitratorExtraData()`.

### Who manages an offer

- **A member's offer:** only that member. `positionTokenId` is ignored.
- **A treasury offer:** the holder of the position or credential that governance chose in SBTPermissions for that function, passing their token id, or the community authority with `0`. Nobody can manage an offer they are working on.

Governance sets the position with `SBTPermissions.setRequirements(target, selectors, kind, id)`, where the target is WorkOffers and the selectors are those of `chooseWorker`, `accept`, `object`, `submitEvidence` and `cancel`. Without a position only the authority can act. In a governance-managed community a vote can take longer than the review period, so without a position nobody may object in time.

### Events

| Event | When |
| --- | --- |
| `ArbitratorUpdated` | The arbitrator for new offers changes |
| `OfferPublished` | An offer is published, with all its terms |
| `WorkerChosen` | The chosen worker of an open offer changes |
| `OfferTaken`, `OfferGivenBack`, `OfferDelivered` | The worker takes, gives back or delivers the task |
| `OfferReopened` | A failed task opens again |
| `ReviewStarted` | The review starts, with the jury's decision and its end |
| `OfferDisputed`, `OfferRuled` | The dispute opens, and the arbitrator rules |
| `OfferClosed` | The money leaves. `how` is `ACCEPTED`, `SILENCE`, `RULING`, `ARBITRATOR_SILENT` or `CANCELLED` |

The contract also emits `DisputeRequest`, `Ruling` and `Evidence` for the arbitrator, and `Paused` / `Unpaused`.

## Parameter

`WORK_OFFER_REVIEW_PERIOD` in [ParamController](ParamController.md): seconds that the losing side has to go to the arbitrator. From 1 to 30 days; `0` or unset means 7 days. A change applies only to offers published after it.

## What Is Fixed and What Is Read Live

| Fixed in the offer when it is published | Read live |
| --- | --- |
| Funder, action type, currency, amount, delivery period and description | Whether the publisher is a member or the treasury, and whether a worker is a member (only to publish or take) |
| Review period | Allowed currencies and active action types (only to publish) |
| The Engagements contract | The current Engagements contract, only to take: an open offer tied to a replaced one cannot be taken (`EngagementsReplaced`) |
| The arbitrator and its `extraData` | The current treasury, which receives every refund of a treasury offer |

Nothing that closes an offer depends on membership, allowed currencies or the review parameter.

## Safety Rules

- The contract holds at least the sum of the unsettled offers of each currency. Each offer pays out once.
- Only currencies allowed by the [TreasuryAdapter](TreasuryAdapter.md) are accepted. A token that charges a fee on transfer is refused (`UnexpectedTransfer`).
- A person holds one taken task at a time. The place is freed when the task is delivered, given back, reopened or cancelled.
- An engagement serves one offer only.
- The funder cannot take their own offer.
- Whoever gave back, missed the deadline or was rejected cannot take the same offer again unless they are chosen again.
- A pause never stops deliveries, reviews, disputes, rulings, settlements or refunds.
- Refunds of treasury offers go to the current treasury. Refunds of members' offers go to the member.
- The state changes before the money moves, and every function that moves money is `nonReentrant`.

## Integration Points

- **CommunityRegistry:** gives the current treasury, TreasuryAdapter, CredentialManager, Engagements and ParamController.
- **Engagements:** verifies the work (`getEngagement`, `isFinal`, `lastEngagementId`). It does not know about offers.
- **TreasuryAdapter:** the deploy registers `WorkOffers.publish` as an allowed treasury call, so the Safe can approve the currency and publish. With a window spending limit on, funding an offer uses **twice its amount** of the limit, because the approval and the transfer are both counted.
- **SBTPermissions:** positions that manage the treasury's offers.
- **Arbitrator:** any contract that implements `IArbitratorV2` (ERC-792 style). No provider is built in.
- **Deploy:** `CoordinationLayerFactory` creates the contract in the wizard. `WORK_OFFERS_ARBITRATOR` sets the arbitrator in the scripts; see the [redeploy checklist](../guides/Base-Sepolia-Redeploy-Checklist.md). Roles are in the [Access Role Matrix](../guides/Access-Role-Matrix.md).
- **Indexer:** `GET /communities/:communityId/work-offers` lists the offers and `GET /communities/:communityId/work-offers/:moduleAddress/:offerId` returns one with its history.

## Operating Notes

- **Replacing Engagements.** Keep the roles of the old contract until all the work already taken is decided. Without them no jury can be drawn, the work ends rejected and the worker is left with only the arbitrator. Cancel the open offers tied to the old contract and publish them again.
- **Two managers who renew each other's deadline.** Two people who manage treasury offers can choose each other again and again, so the treasury never gets a moment to cancel. End their positions to stop it. After the next missed deadline the authority can cancel the offer.
- **Changing the arbitrator.** Published offers keep theirs. Point `setArbitrator` at a contract that answers `arbitrationCost`: the contract does not check it, and without an answer nobody can open a dispute on the offers published with it.
- **Sending the transactions.** Nothing tells the contract that a jury decided. Someone has to send `startReview`, `settle` and `reopen`. Anyone can.

## Accepted Limits

- A funder who is also a verifier can be drawn for the jury. With few verifiers there may be no appeal panel. The worker can still go to the arbitrator.
- The arbitration fee is paid by the person who calls, also for treasury offers. The treasury guard does not let the Safe send native currency.
- A worker paid by a ruling after a rejection receives only the money. The engagement stays rejected, without an SBT or a membership reward.
- A contract wallet that cannot receive ERC-721 tokens can never be approved, because the approval mints the SBT.
- If a token refuses the recipient, that offer waits and can be retried. Other offers are not affected.
- If the action type is deactivated after someone took the task, they can no longer submit an engagement, and the offer opens again unpaid.
- Cooldowns and limits of open engagements still apply to the worker, and can stop them from submitting in time.
