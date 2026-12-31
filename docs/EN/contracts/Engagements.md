# Engagements Contract

The Engagements contract is the heart of Shift DeSoc's work verification system. It manages the complete lifecycle of one-shot engagement submissions, from initial submission through M-of-N juror verification to final resolution and appeals. This contract orchestrates the interaction between participants, verifiers, and the broader ecosystem.

## 🎯 Purpose & Role

The Engagements contract serves as the **central verification engine** for one-shot work that:

- Receives and validates engagement submissions from community members
- Coordinates with VerifierManager for M-of-N juror selection from the verifier roster (VerifierPowerToken1155)
- Manages the voting process (public aggregate counts, per-juror votes recorded and emitted in `EngagementVerified`)
- Handles appeals of rejected engagements with a fresh juror panel
- Mints the typed engagement SBT and the action's MembershipToken reward on approval, and lets jurors claim a verification credit for outcomes they got right

Think of it as a **jury for work** where community members submit evidence, and verifiers drawn from the community roster evaluate and vote on it. Engagement juries and appeals are about work verification only: commerce disputes between a buyer and the community are not judged by these jurors (see the commerce disputes docs).

> **Note**: Engagements handles one-shot work verification only. For credentials, use CredentialManager. For ongoing positions, use PositionManager.

## 🏗️ Core Architecture

### Engagement Types (via EngagementSubtype)

The system supports three engagement subtypes:

```solidity
enum EngagementSubtype {
    WORK,        // One-shot task completion (deliverables)
    ROLE,        // Certified past role (minted when Position closes with SUCCESS)
    CREDENTIAL   // Course/training completion (handled by CredentialManager)
}
```

### Vote Visibility

Each engagement keeps public aggregate counters and per-juror records:

```solidity
uint32 approvalsCount;      // Total approvals
uint32 rejectionsCount;     // Total rejections
mapping(address => bool) hasVoted;  // Whether juror participated (read with hasJurorVoted)
mapping(address => bool) votes;     // Individual decisions (true=approve, false=reject)
```

Individual votes are **not secret**: every vote is emitted in `EngagementVerified(engagementId, verifier, approve)` (and `AppealVoted` for appeals), so indexers and the Manager can show who voted what. The `votes` mapping itself is internal, and `hasJurorVoted(engagementId, juror)` exposes participation on-chain. This is what allows verifier accuracy to be measured against the final outcome (see Verification credits and sanctions).

### Engagement Lifecycle States

```solidity
enum EngagementStatus {
    Pending,     // Submitted, awaiting verification
    Approved,    // Verified and accepted
    Rejected,    // Verified and denied
}
```

The submitter is stored as `participant`.

## ⚙️ Key Functions & Logic

### Engagement Submission

#### `submit(uint256 typeId, string calldata evidenceCID)` (payable)

**Purpose**: Participants submit evidence of completed work for verification, and pay the draw of its jury.

**Detailed Process**:

1. **Validation Phase**:

   ```solidity
   // Ensure evidence is provided
   if (bytes(evidenceCID).length == 0) revert EmptyEvidence();

   // Check action type exists, is active and belongs to this community
   Types.ValuableAction memory action = actionRegistry.getValuableAction(typeId);
   if (!actionRegistry.isValuableActionActive(typeId)) {
       revert ActionNotActive();
   }
   if (actionRegistry.communityByActionId(typeId) != communityId) {
       revert ActionCommunityMismatch();
   }

   // Check the participant isn't in cooldown (set after an approval only)
   uint64 nextAllowed = participantCooldowns[msg.sender][typeId];
   if (block.timestamp < nextAllowed) revert CooldownActive();

   // Check max concurrent engagements for this action type
   uint256 currentConcurrent = activeEngagementCounts[msg.sender][typeId];
   if (currentConcurrent >= action.maxConcurrent) {
       revert TooManyConcurrent();
   }
   ```

2. **Engagement Creation**:

   ```solidity
   engagementId = ++lastEngagementId;
   engagement.typeId = typeId;
   engagement.participant = msg.sender;
   engagement.evidenceCID = evidenceCID;
   engagement.status = Types.EngagementStatus.Pending;
   engagement.verifyDeadline = uint64(block.timestamp + action.verifyWindow);
   ```

   Anyone can submit; there is no founder or moderator gate on submission.

   `verifyDeadline` limits how long the work waits for its jury. It starts again when the jury is assigned.

3. **The draw is requested and paid**: `submit` is payable. In the same transaction it fixes the candidates in VerifierManager, requests one random number from [JuryRandomness](JuryRandomness.md) and pays it in the network's native currency with what the caller sent. Nobody needs LINK.

   - What was sent above the price goes back to the caller. A contract wallet that cannot receive it must send the exact price (`RefundFailed` otherwise).
   - With too little payment it reverts with `InsufficientPayment(required)`. `juryPrice(typeId, gasPrice)` gives the price before sending.
   - With too few verifiers, or too many for the size of the panel, it reverts and nobody pays.
   - It emits `EngagementSubmitted` and `JuryRequested(engagementId, 0, requestId, randomness, price)`. The engagement stays `Pending` with no jurors.

4. **The jury is assigned** (`assignJury`, only JuryRandomness): when the number arrives, VerifierManager draws the jury and `JurorsAssigned` is emitted. The time to vote starts at this moment. Nobody sends this transaction: the random number provider does.

   If the assignment fails, the number stays stored and anyone can call `JuryRandomness.finishAssignment(requestId)`. If the number never arrives, `resolveExpired` closes the work as rejected after its time, and the participant can appeal by paying another draw. See [JuryRandomness](JuryRandomness.md#when-something-is-late-or-fails).

### Verification Process

#### `verify(uint256 engagementId, bool approve)`

**Purpose**: Assigned jurors evaluate evidence and cast their votes.

**Rules**: only an assigned juror (never the participant), once each, before `verifyDeadline`, and only while the engagement is unresolved. The quorum is the action's `jurorsMin` when the work was submitted, stored as `approvalsRequired`. A later update of the action only applies to work submitted after it. `approvalsRequired` approvals approve it; `jurors.length - approvalsRequired + 1` rejections reject it.

```solidity
uint32 requiredApprovals = engagement.approvalsRequired;
uint32 requiredRejections = uint32(engagement.jurors.length) - requiredApprovals + 1;
if (engagement.approvalsCount >= requiredApprovals) {
    _resolveEngagement(engagementId, Types.EngagementStatus.Approved);
} else if (engagement.rejectionsCount >= requiredRejections) {
    _resolveEngagement(engagementId, Types.EngagementStatus.Rejected);
}
```

`resolveExpired(engagementId)` (permissionless) rejects a pending engagement whose deadline has passed and records silent jurors (see Verification timeout and non-participation).

### Engagement Resolution

#### `_resolveEngagement(uint256 engagementId, Types.EngagementStatus status)`

**Purpose**: Finalizes the engagement decision.

**Resolution Process**:

1. **Status Update**: mark the engagement resolved, store `resolvedAt`
2. **Approval effects** (`_applyApprovalEffects`, shared with a successful appeal):

   ```solidity
   // Cooldown after approval only, from the ValuableAction configuration
   if (valuableAction.cooldownPeriod > 0) {
       participantCooldowns[participant][typeId] = uint64(block.timestamp + valuableAction.cooldownPeriod);
   }

   // MembershipToken reward (governance weight). A holdings-cap rejection never blocks resolution:
   // it emits MembershipRewardSkipped instead. The action sets whole tokens; the mint uses the token's 18 decimals.
   _mintReward(engagementId, participant, membershipTokenReward, reason);

   // Typed SBT through the registry (kind derived from the action category)
   engagementSbtId[engagementId] = actionRegistry.issueVerifiedEngagement(participant, subtype, bytes32(typeId), metadata);
   ```

3. **Cleanup**: release the participant's concurrent counter, emit `EngagementResolved`.

Rejection triggers no cooldown. The registry's pause switch (`issuancePaused`) covers verified engagements too, because the mint goes through `issueVerifiedEngagement`.

## 🔄 Appeals System

### Appeal Submission

#### `submitAppeal(uint256 engagementId, string calldata reason)` (payable)

**Purpose**: Allows the participant to contest a rejected engagement. The participant pays the draw of the appeal jury in the same transaction, as in `submit`.

**Rules**: participant only, engagement must be `Rejected`, reason not empty, one appeal per engagement, within `APPEAL_WINDOW` (7 days from `resolvedAt`). Every rejection can be appealed; there is no per-action revocability toggle. The details are in "Appeal resolution" below.

### Appeal Resolution

Appeals use the same M-of-N voting with a fresh juror panel that excludes the participant and every original juror, and the outcome is final (no appeals of appeals). See "Appeal resolution (SHI-131)" below.

## 🛡️ Security & Anti-Gaming Features

### Cooldown System

```solidity
mapping(address => mapping(uint256 => uint64)) public participantCooldowns;
```

**Purpose**: Prevents spam submissions and ensures quality over quantity.

**Mechanism**: After an engagement is **approved** (including by a successful appeal), the participant must wait the action's `cooldownPeriod` before submitting another engagement of the same type. A rejection does not start a cooldown, so a rejected participant can resubmit or appeal.

### Deadline Enforcement

```solidity
if (block.timestamp > engagement.verifyDeadline)
    revert VerificationDeadlinePassed();
```

**Purpose**: Prevents stale engagements from accumulating and ensures timely resolution.

### Access Control

- **Juror Verification**: Only assigned jurors can vote on specific engagements
- **Participant Authentication**: Only the engagement submitter can appeal

## 📊 Data Architecture & Storage

### Event-Driven Architecture

All major state changes emit events for:

- Real-time UI updates
- Analytics and monitoring
- Integration with external systems
- Audit trail maintenance

## 🔍 Integration Points

### VerifierManager Integration

```solidity
// When submitting: fix the candidates of the jury, or of the appeal panel (id 2**128 + appealId)
IVerifierManager(verifierManager).freezeJury(selectionId, panelSize, excluded)
// When the random number arrives: draw from those candidates
IVerifierManager(verifierManager).drawJury(selectionId, number)
// Incorrect-vote report after the outcome is final
IVerifierManager(verifierManager).reportFraud(selectionId, offenders, evidenceCID)
```

There is no performance-update callback. Whether selection is weighted is decided by the community parameter `USE_VPT_WEIGHTING`, read when the work or the appeal is submitted.

### JuryRandomness Integration

```solidity
// When submitting: price and request, with the exact payment
IJuryRandomness(juryRandomness).price(callbackGas)
IJuryRandomness(juryRandomness).request{value: price}(selectionId, callbackGas)
// JuryRandomness calls back with the number (ENGAGEMENTS_JURY_ASSIGNER_ROLE)
assignJury(selectionId, number)
```

`juryCallbackGas(candidates, panelSize)` computes the gas the answer needs. With no provider set, `submit` and `submitAppeal` revert with `JuryRandomnessUnavailable`.

### ValuableActionRegistry Integration

- Fetches verification parameters (`panelSize`, `jurorsMin`, `verifyWindow`, `cooldownPeriod`, `maxConcurrent`); `evidenceSpecCID` is not read on-chain
- Validates action type is active and properly configured
- Retrieves reward parameters (`membershipTokenReward`)
- Issues Engagement SBTs via `issueVerifiedEngagement()` (the Engagements-only path)

### Current Integrations

- **ValuableActionSBT**: Soulbound typed tokens minted through the registry on approved engagements
- **MembershipTokenERC20Votes**: Mints governance tokens based on ValuableAction rewards
- **VerifierManager**: Juror selection from the verifier roster and incorrect-vote reports
- **ValuableActionRegistry**: Coordinates SBT issuance with the proper subtype

### Related Manager Contracts

- **CredentialManager**: Handles CREDENTIAL subtype engagements (course completions)
- **PositionManager**: Handles ROLE subtype (minted when positions close successfully)
- **InvestmentCohortManager**: Handles Investment SBT issuance (separate from work verification)
- **[WorkOffers](WorkOffers.md)**: Pays one-off work from escrow when the engagement delivered for an offer is finally approved. It reads `getEngagement`, `isFinal` and `lastEngagementId`; Engagements does not know about offers. When Engagements is replaced, the old contract must keep its roles until the work already taken is decided

## 📈 Economic Model

### Participant Incentives

- **MembershipTokens**: governance weight from the action's `membershipTokenReward`, in whole tokens: `10` mints `10e18` units, which are 10 votes. The contract does not store what each engagement gave: read it from the events, with amounts in units with 18 decimals
  - Given: `MembershipTokenMinted(recipient, amount, minter, reason)` of the MembershipToken, where `minter` is this contract. The reason is `ValuableAction #<action> completion - Engagement #<engagement>` for approved work and `Verification credit - Engagement #<engagement>` for a juror
  - Refused: `MembershipRewardSkipped(engagementId, participant, amount)` of this contract
- **Typed SBT**: soulbound record of the engagement (`CREDENTIAL` kind for a CREDENTIAL-category action, `WORK` for every other category; Engagements never mints `ROLE` tokens)
- **Cooldown Management**: balances quality vs. quantity per action type

> **Planned ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279)):** cumulative engagement-worker reputation (WORK points per community) is specified but not implemented. It is a separate system, independent of verifier incentives.

### Verifier Incentives

See "Verification credits and sanctions": a juror whose vote matches the final outcome can claim one verification credit, and jurors who voted against the final outcome are reported to governance without any automatic slash.

> **Verifier accuracy reputation:** cumulative accuracy (votes cast versus matches with the final outcome) is not stored on-chain; the indexer computes it and the Manager shows it. It is independent of engagement-worker reputation ([SHI-279](https://linear.app/phantom-cortex/issue/SHI-279)).

## 🎛️ Configuration & Governance

### Governance Controls

All restricted functions are gated by the AccessManager (`ADMIN`, i.e. governance):

- `updateContracts(verifierManager, valuableActionSBT)` (zero address keeps the current value; `actionRegistry` and `communityId` are immutable)
- `setVerificationAction(actionId)` to designate the ValuableAction that credits verifiers (0 disables)
- `setJuryRandomness(newRandomness)` to change the source of random numbers (event `JuryRandomnessSet`). Numbers already requested arrive through the contract they used, while it keeps its role

There are no "emergency parameter adjustments" in this contract; verification parameters live in each ValuableAction and in ParamController.

---

The Engagements contract represents the operational core of Shift DeSoc's one-shot work verification system, implementing M-of-N voting with appeals and explicit, governance-decided consequences for incorrect verification.

## Appeal resolution (SHI-131)

- **Who/when**: only the participant, once per engagement, for a `Rejected` engagement (including one rejected by `resolveExpired`), within `APPEAL_WINDOW` (7 days from `resolvedAt`). Approved/Pending engagements are not appealable.
- **Panel**: `submitAppeal` is payable: it requests the random number of a **fresh panel** of the action's `panelSize`, like `submit` (`JuryRequested` with the `appealId`). The panel excludes the participant and every original juror, and is stored under `2^128 + appealId`, so it never collides with engagement ids. The panel size, the quorum (`jurorsMin`, stored as `approvalsRequired`) and the time to vote (`verifyWindow`) are the ones of the action when the appeal is submitted. The time to vote starts when the panel is assigned (`AppealJurorsAssigned`).
- **Votes**: `voteAppeal(appealId, approve)` (assigned appeal jurors only, one vote each, `AppealVoted`). `approvalsRequired` approvals resolve the appeal as `Approved`; `panel - approvalsRequired + 1` rejections resolve it as `Rejected`. `resolveExpiredAppeal` closes an appeal past its deadline as `Rejected`.
- **No panel assigned**: if the number never arrives, anyone can call `resolveExpiredAppeal` once more than `APPEAL_WINDOW` (7 days) has passed since the appeal's `createdAt`. The appeal closes as `Rejected`, the original rejection stands and the outcome is final. Before that it reverts with `AppealPanelNotDrawn`. The panel can still be assigned after the 7 days while nobody has closed the appeal; once assigned, only its voting deadline applies. This closure is not a rejection by quorum, and no appeal juror is reported because there are none. With too few verifiers for a new panel, `submitAppeal` reverts: the appeal is not created and can be submitted again within the 7 days.
- **Outcome**: a win moves the engagement `Rejected -> Approved` with the same effects as a normal approval (membership reward, cooldown, typed SBT; shared `_applyApprovalEffects`), emits `EngagementResolved(Approved)` then `AppealResolved(appealId, Approved)`. A loss is final (`AppealResolved(.., Rejected)`). Double resolution reverts.
- **Original jurors**: the incorrect-vote report is no longer made at first resolution. It happens in `finalizeVerification` once the outcome is final, so jurors who were right after an overturned verdict are never reported (see below).
- **Roles**: Engagements holds `VERIFIER_MANAGER_CALLER_ROLE` (15) to fix and draw the panel and `JURY_RANDOMNESS_CALLER_ROLE` (23) to request the number; JuryRandomness holds `ENGAGEMENTS_JURY_ASSIGNER_ROLE` (24) to assign it. See the [Access Role Matrix](../guides/Access-Role-Matrix.md).
- **Read**: `getAppeal(appealId)`, `appealOf(engagementId)`.

## Verification timeout and non-participation (SHI-133)

- **Non-participation** = an assigned juror who never voted by `verifyDeadline`. When `resolveExpired` closes an engagement, every silent juror gets `nonParticipationCount[juror]++` and the engagement emits `JurorsNonParticipation(engagementId, jurors)` (indexed as decision `NO_VOTE`). Quorum resolutions do not record anyone: jurors who had no chance to vote are not penalised. The record is visibility for governance review; there is no automatic penalty (incorrect voting is handled by `finalizeVerification`).
- **Partial approvals at expiry** are reflected in the record (`approvalsCount`/`rejectionsCount` in `EngagementResolved`) but not in the outcome: without quorum the engagement is `Rejected` and the participant may appeal (SHI-131).
- **The panel is only set by `assignJury`**, which checks that it has at least the approvals required.

## Outcomes are final

An engagement is verified or rejected; an approval cannot be revoked. Positions are closed and credentials revoked through their own modules.

- `engagementSbtId(engagementId)` exposes the SBT minted at approval.

## Verification credits and sanctions (SHI-297, SHI-298)

- **`isFinal(engagementId)`**: true once the outcome cannot change: an approved engagement, or a rejected one whose appeal window passed without an appeal or whose appeal was resolved.
- **`setVerificationAction(actionId)`** (`ADMIN`): governance designates one existing ValuableAction (active and not a CREDENTIAL-category action, since the credit is a WORK SBT) as the "verify engagements" action; `0` turns it off. Event `VerificationActionSet`.
- **`claimVerificationCredit(engagementId)`**: once the outcome is final, a juror (first panel or appeal panel) whose recorded vote matches the final outcome claims **exactly one** credit per engagement. The credit issues a WORK SBT (through `issueVerifiedEngagement`) and the action's `membershipTokenReward` (skipped with `MembershipRewardSkipped` if the holdings cap rejects the mint). Credits per juror per 30-day epoch are capped by the community parameter `MAX_PANELS_PER_EPOCH` (default 10 when unset). Event `VerificationCreditClaimed`. Credits are recognition: paying verifiers in money is done by governance giving them a POSITION through PositionManager, which the RevenueRouter already pays.
- **`finalizeVerification(engagementId)`** (permissionless, once the outcome is final): jurors whose vote differs from the final outcome are counted in `incorrectVoteCount` and reported to `VerifierManager.reportFraud` (event `FraudReportOutcome`). A rejection that no panel reached by quorum (deadline expiry) is not an offence and reports nobody. A failed report is stored and can be retried with `retryFraudReport(selectionId)`. The report is informational: **sanction without staking** is decided by governance, which can `removeVerifier` or `banVerifiers` in VerifierElection.
- **In the Manager**: the engagement detail has both actions. It reads from the contract whether the connected wallet can claim and whether the verification can be closed, and says why when it cannot: credits off, outcome not final, not a juror, no vote, vote against the final outcome, limit of the period reached, issue of SBTs paused (`issuancePaused`), already claimed or already closed. Before it offers the claim it simulates it, so a missing permission or a contract wallet that does not take SBTs also shows as not available. None of this stops closing. If the contract cannot be read, it offers neither.
- Verifier incentives and engagement-worker reputation (SHI-279, planned) are independent systems.
