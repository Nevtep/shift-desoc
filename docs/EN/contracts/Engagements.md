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
    WORK,        // One-shot task completion (bounties, deliverables)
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
    Revoked      // Governance override (for revocable types)
}
```

The submitter is stored as `participant`.

## ⚙️ Key Functions & Logic

### Engagement Submission

#### `submit(uint256 typeId, string calldata evidenceCID)`

**Purpose**: Participants submit evidence of completed work for verification.

**Detailed Process**:

1. **Validation Phase**:

   ```solidity
   // Ensure evidence is provided
   if (bytes(evidenceCID).length == 0) revert InvalidInput("Evidence CID cannot be empty");

   // Check action type exists, is active and belongs to this community
   Types.ValuableAction memory action = actionRegistry.getValuableAction(typeId);
   if (!actionRegistry.isValuableActionActive(typeId)) {
       revert InvalidInput("Action type is not active");
   }
   if (actionRegistry.communityByActionId(typeId) != communityId) {
       revert InvalidInput("Action type community mismatch");
   }

   // Check the participant isn't in cooldown (set after an approval only)
   uint64 nextAllowed = participantCooldowns[msg.sender][typeId];
   if (block.timestamp < nextAllowed) revert InvalidInput("Participant is in cooldown period");

   // Check max concurrent engagements for this action type
   uint256 currentConcurrent = activeEngagementCounts[msg.sender][typeId];
   if (currentConcurrent >= action.maxConcurrent) {
       revert InvalidInput("Too many concurrent engagements for this action type");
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

3. **Committed seed block** (SHI-190): `submit` does not draw the jury. It stores `jurySeedBlock = block.number + JUROR_SEED_DELAY` (2) and emits `JurySeedCommitted(engagementId, seedBlock)`. The engagement stays `Pending` with no jurors.

4. **Jury draw** (`selectJurors(engagementId)`, permissionless): once `block.number > jurySeedBlock`, anyone can call it. The seed is `keccak256(blockhash(jurySeedBlock), engagementId, communityId)` and is passed to `VerifierManager.selectJurors`, which excludes the participant and applies the community weighting. The verification window (`verifyDeadline`) restarts at this moment and `JurorsAssigned` is emitted.

   - The submitter cannot know `blockhash(jurySeedBlock)` when submitting, and the caller of `selectJurors` cannot change it, so nobody can predict or retry their way into a convenient jury.
   - If the seed block is more than 256 blocks old its hash is unavailable; the call re-arms the commitment (new `JurySeedCommitted`) instead of drawing.
   - Residual trust: the L2 sequencer/proposer that produces the seed block. A VRF would remove it at a per-request cost; the commit-on-future-block scheme costs one extra transaction and no external dependency.

### Verification Process

#### `verify(uint256 engagementId, bool approve)`

**Purpose**: Assigned jurors evaluate evidence and cast their votes.

**Rules**: only an assigned juror (never the participant), once each, before `verifyDeadline`, and only while the engagement is unresolved. The quorum comes from the action: `jurorsMin` approvals approve it; `panelSize - jurorsMin + 1` rejections reject it.

```solidity
uint32 requiredApprovals = action.jurorsMin;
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
   // it emits MembershipRewardSkipped instead.
   try MembershipTokenERC20Votes(membershipToken).mint(participant, membershipTokenReward, reason) {} catch {}

   // Typed SBT through the registry (kind derived from the action category)
   engagementSbtId[engagementId] = actionRegistry.issueVerifiedEngagement(participant, subtype, bytes32(typeId), metadata);
   ```

3. **Cleanup**: remove from the pending list, release the participant's concurrent counter, emit `EngagementResolved`.

Rejection triggers no cooldown. The registry's pause switch (`issuancePaused`) covers verified engagements too, because the mint goes through `issueVerifiedEngagement`.

## 🔄 Appeals System

### Appeal Submission

#### `submitAppeal(uint256 engagementId, string calldata reason)`

**Purpose**: Allows the participant to contest a rejected engagement.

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
    revert InvalidInput("Verification deadline passed");
```

**Purpose**: Prevents stale engagements from accumulating and ensures timely resolution.

### Access Control

- **Juror Verification**: Only assigned jurors can vote on specific engagements
- **Participant Authentication**: Only the engagement submitter can appeal
- **Governance Override**: Restricted `revoke` (AccessManager `ADMIN`) for approved engagements of revocable action types

## 📊 Data Architecture & Storage

### Efficient Indexing

```solidity
mapping(uint256 => uint256[]) public engagementsByParticipant; // keyed by uint256(uint160(participant))
mapping(uint256 => uint256[]) public pendingEngagements;       // typeId => pending ids
```

### Event-Driven Architecture

All major state changes emit events for:

- Real-time UI updates
- Analytics and monitoring
- Integration with external systems
- Audit trail maintenance

## 🔍 Integration Points

### VerifierManager Integration

```solidity
// Jury draw (permissionless selectJurors on Engagements; the participant is excluded)
IVerifierManager(verifierManager).selectJurors(engagementId, panelSize, seed, false, participant)
// Appeal panel
IVerifierManager(verifierManager).selectJurorsExcluding(2**128 + appealId, panelSize, seed, false, excluded)
// Incorrect-vote report after the outcome is final
IVerifierManager(verifierManager).reportFraud(selectionId, offenders, evidenceCID)
```

There is no performance-update callback. Whether selection is weighted is decided by the community parameter `USE_VPT_WEIGHTING`.

### ValuableActionRegistry Integration

- Fetches verification parameters (`panelSize`, `jurorsMin`, `verifyWindow`, `cooldownPeriod`, `maxConcurrent`, `revocable`); `evidenceSpecCID` is not read on-chain
- Validates action type is active and properly configured
- Retrieves reward parameters (`membershipTokenReward`; the `communityTokenReward` field is stored but not consumed here)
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

## 📈 Economic Model

### Participant Incentives

- **MembershipTokens**: governance weight from the action's `membershipTokenReward`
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
- `revoke(engagementId)` for approved engagements of revocable action types
- `setVerificationAction(actionId)` to designate the ValuableAction that credits verifiers (0 disables)

There are no "emergency parameter adjustments" in this contract; verification parameters live in each ValuableAction and in ParamController.

---

The Engagements contract represents the operational core of Shift DeSoc's one-shot work verification system, implementing M-of-N voting with appeals and explicit, governance-decided consequences for incorrect verification.

## Appeal resolution (SHI-131)

- **Who/when**: only the participant, once per engagement, for a `Rejected` engagement (including one rejected by `resolveExpired`), within `APPEAL_WINDOW` (7 days from `resolvedAt`). Revoked/Approved/Pending engagements are not appealable.
- **Panel**: `submitAppeal` commits a seed block like the original jury (SHI-190); the permissionless `selectAppealJurors(appealId)` draws a **fresh panel** of the action's `panelSize` through `VerifierManager.selectJurorsExcluding`, excluding the participant and every original juror (stored under `2^128 + appealId` so it never collides with engagement ids). Quorum is the action's `jurorsMin`; the voting window is the action's `verifyWindow`, starting at the draw. Emits `AppealJurorsAssigned`.
- **Votes**: `voteAppeal(appealId, approve)` (assigned appeal jurors only, one vote each, `AppealVoted`). `jurorsMin` approvals resolve the appeal as `Approved`; `panel - jurorsMin + 1` rejections resolve it as `Rejected`. `resolveExpiredAppeal` closes an appeal past its deadline as `Rejected`.
- **Outcome**: a win moves the engagement `Rejected -> Approved` with the same effects as a normal approval (membership reward, cooldown, typed SBT; shared `_applyApprovalEffects`), emits `EngagementResolved(Approved)` then `AppealResolved(appealId, Approved)`. A loss is final (`AppealResolved(.., Rejected)`). Double resolution reverts.
- **Original jurors**: the incorrect-vote report is no longer made at first resolution. It happens in `finalizeVerification` once the outcome is final, so jurors who were right after an overturned verdict are never reported (see below).
- **Wiring**: `selectJurorsExcluding(uint256,uint256,uint256,bool,address[])` must be granted to `VERIFIER_MANAGER_CALLER_ROLE`; it is listed in `apps/web/lib/deploy/access-matrix.json`, which the deploy scripts and the wizard consume.
- **Read**: `getAppeal(appealId)`, `appealOf(engagementId)`.

## Verification timeout and non-participation (SHI-133)

- **Non-participation** = an assigned juror who never voted by `verifyDeadline`. When `resolveExpired` closes an engagement, every silent juror gets `nonParticipationCount[juror]++` and the engagement emits `JurorsNonParticipation(engagementId, jurors)` (indexed as decision `NO_VOTE`). Quorum resolutions do not record anyone: jurors who had no chance to vote are not penalised. The record is visibility for governance review; there is no automatic penalty (incorrect voting is handled by `finalizeVerification`).
- **Partial approvals at expiry** are reflected in the record (`approvalsCount`/`rejectionsCount` in `EngagementResolved`) but not in the outcome: without quorum the engagement is `Rejected` and the participant may appeal (SHI-131).
- **`assignJurors` removed**: it had no caller and a replaced panel smaller than `jurorsMin` would underflow `verify`. The panel is only set by `selectJurors`, which enforces `jurorsMin`.

## Revocation side effects (SHI-54)

`revoke(engagementId)` (restricted to AccessManager `ADMIN`, i.e. governance) has explicit behavior:

- Only an `Approved`, resolved engagement of a `revocable` action type can be revoked (otherwise it reverts; it no longer silently does nothing). Revocation is terminal.
- Status becomes `Revoked`; the typed engagement SBT stays soulbound but is **closed** (`setEndedAt`) so consumers can tell it no longer counts. If closing fails the revocation still succeeds and `EngagementRevocationEffects.sbtClosed` is false.
- The cooldown set at approval is **kept** (a revoked engagement cannot be farmed again immediately); active-engagement counters were released at approval and are untouched.
- Membership tokens already minted are **not** clawed back automatically (they may be delegated or spent). `EngagementRevocationEffects(engagementId, participant, sbtTokenId, sbtClosed, membershipRewardIssued)` reports the amount so governance can decide a separate `MembershipToken.emergencyBurn`.
- `engagementSbtId(engagementId)` exposes the SBT minted at approval.

## Verification credits and sanctions (SHI-297, SHI-298)

- **`isFinal(engagementId)`**: true once the outcome cannot change: an approved engagement, or a rejected one whose appeal window passed without an appeal or whose appeal was resolved.
- **`setVerificationAction(actionId)`** (`ADMIN`): governance designates one existing ValuableAction (active and not a CREDENTIAL-category action, since the credit is a WORK SBT) as the "verify engagements" action; `0` turns it off. Event `VerificationActionSet`.
- **`claimVerificationCredit(engagementId)`**: once the outcome is final, a juror (first panel or appeal panel) whose recorded vote matches the final outcome claims **exactly one** credit per engagement. The credit issues a WORK SBT (through `issueVerifiedEngagement`) and the action's `membershipTokenReward` (skipped with `MembershipRewardSkipped` if the holdings cap rejects the mint). Credits per juror per 30-day epoch are capped by the community parameter `MAX_PANELS_PER_EPOCH` (default 10 when unset). Event `VerificationCreditClaimed`. Credits are recognition: paying verifiers in money is done by governance giving them a POSITION through PositionManager, which the RevenueRouter already pays. The community token is never a reward.
- **`finalizeVerification(engagementId)`** (permissionless, once the outcome is final): jurors whose vote differs from the final outcome are counted in `incorrectVoteCount` and reported to `VerifierManager.reportFraud` (event `FraudReportOutcome`). A rejection that no panel reached by quorum (deadline expiry) is not an offence and reports nobody. A failed report is stored and can be retried with `retryFraudReport(selectionId)`. The report is informational: **sanction without staking** is decided by governance, which can `removeVerifier` or `banVerifiers` in VerifierElection.
- Verifier incentives and engagement-worker reputation (SHI-279, planned) are independent systems.
