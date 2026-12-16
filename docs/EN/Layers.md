# Shift System Layers

This document provides a comprehensive reference for the five architectural layers of the Shift DeSoc protocol. Each layer builds upon the previous, creating a complete system for community governance, work verification, and economic coordination.

## Staging Policy (Base Sepolia)

Shift is currently operated in a staging-first mode on Base Sepolia.

- No legacy support is required on Base Sepolia.
- No incremental migration paths are required on Base Sepolia.
- When core architecture or contract behavior changes, the expected process is full redeploy of the stack and discard of previous staged deployments.
- New implementations should prioritize clean, secure target-state design over backward compatibility with prior staged deployments.

This policy applies only to the staging environment (Base Sepolia). Production rollout policy can differ and must be defined separately.

### Staging Deploy Sequence (Manager Wizard)

For Base Sepolia staging, community deployment follows one shared state machine with a mode-specific final authority outcome:

1. `PRECHECKS`
2. `PROVISION_TREASURY_SAFE`
3. `DEPLOY_STACK`
4. `CONFIGURE_ACCESS_PERMISSIONS`
5. `FINALIZE_AUTHORITY_MODE`
6. `VERIFY_DEPLOYMENT`

Completion is blocked unless the selected authority mode is confirmed and verification checks pass.

Authority modes:
- `Admin-managed`: the deployer keeps the admin surface after deploy to make staging validation and QA practical without repeatedly routing privileged operations through Governor -> Timelock.
- `Governance-managed`: the deployer hands admin control to Timelock, preserving the canonical Governor -> Timelock execution path.

Expected ADMIN_ROLE holders after `FINALIZE_AUTHORITY_MODE` (verified by `VERIFY_DEPLOYMENT` with explicit positive and negative checks):

| Holder | `Admin-managed` | `Governance-managed` |
| --- | --- | --- |
| Deployer (staging admin) | holds ADMIN (positive) | does NOT hold ADMIN (negative) |
| Timelock | does NOT hold ADMIN (negative) | holds ADMIN (positive) |
| Bootstrap coordinator | does NOT hold ADMIN (negative; deploy-time helper, revoked in both modes) | does NOT hold ADMIN (negative) |

Step semantics are strict in staging:
- `DEPLOY_STACK` deploys per-community bytecode only (governance, verification, economic, commerce, coordination) via shared layer factories.
- `PROVISION_TREASURY_SAFE` creates the community treasury Safe before the stack is deployed (an EOA treasury needs the explicit EOA-treasury flag).
- `CONFIGURE_ACCESS_PERMISSIONS` calls `CommunityRegistry.bootstrapCommunity` (registers the community, initializes the ParamController policy and wires the module addresses in one transaction), then `BootstrapCoordinator.bootstrapAccessAndRuntime` (access roles and runtime initialization in one coordinator transaction).
- `FINALIZE_AUTHORITY_MODE` either performs the Timelock handoff (`Governance-managed`) or leaves the deployer in place as acting admin (`Admin-managed`).

---

## Layer 1: Community Coordination

**Purpose**: Foundation for community coordination, discussion, and collaborative decision-making before formal governance.

### Components

| Contract | Role |
|----------|------|
| **CommunityRegistry** | Single source of truth for community metadata, parameters, and module addresses |
| **RequestHub** | On-chain discussion forum for community needs and ideas |
| **DraftsManager** | Collaborative proposal development with versioning and review |
| **ParamController** | Dynamic parameter management with governance control |

### CommunityRegistry

Central registry managing community lifecycle, metadata, and module wiring.

**Key Functions**:
- `registerCommunity(...)` / `bootstrapCommunity(...)` → communityId
- `updateCommunityMetadataURI(communityId, newMetadataURI)`
- `setModuleAddress(communityId, moduleKey, address)` / `setModuleAddresses(communityId, ModuleAddresses)` — Configure module wiring (the registry has no generic `execute` and no `setModules`)
- `grantCommunityRole(communityId, user, role)` / `revokeCommunityRole(...)` — Assign community roles
- `getCommunityModules(communityId)` → the full per-community module inventory

**State**:
```solidity
struct Community {
    string name;
    string description;
    string metadataURI;
    bool active;
    uint256 createdAt;
    // module addresses: accessManager, membershipToken, governor, timelock, requestHub,
    // draftsManager, engagementsManager, valuableActionRegistry, verifier* modules,
    // valuableActionSBT, positionManager, credentialManager, cohortRegistry,
    // investmentCohortManager, revenueRouter, treasuryVault (Safe), treasuryAdapter,
    // communityToken, paramController, commerceDisputes, marketplace, housingManager,
    // projectFactory
    uint256 parentCommunityId;
    uint256[] allyCommunityIds;
}
```

### RequestHub

On-chain discussion forum where community members post needs/ideas and collaborate on solutions.

**Key Functions**:
- `createRequest(title, cid, tags)` → requestId
- `postComment(requestId, parentId, cid)` → commentId
- `setRequestStatus(requestId, status)` — Moderator-gated

**Status Flow**: `OPEN_DEBATE → FROZEN → ARCHIVED`

### DraftsManager

Multi-contributor proposal development with versioning before formal governance submission.

**Key Functions**:
- `createDraft(requestId, actions, cid)` → draftId
- `addContributor(draftId, contributor)` — Collaborative editing
- `snapshotVersion(draftId, newVersionCID)` — Immutable versioning
- `escalateToProposal(draftId, multiChoice, numOptions, description)` → proposalId

**Draft Lifecycle**: `DRAFTING → REVIEW → ESCALATED → WON/LOST`

### ParamController

Governance-controlled parameter oracle for all system configuration.

**Key Parameters**:
- Governance timing (debate window, vote window, execution delay)
- Verification settings (panel size, minimum approvals)
- Revenue policy (`minTreasuryBps`, `minPositionsBps`, spillover target and split); the investor pool is whatever remains after those two
- Fee configurations and limits (for example the community token redemption fee)
- Holdings cap policy for the membership token

**Access**: All mutations require timelock execution.

**Workflow**: `Community Need → Discussion → Collaborative Draft → Review → Escalation to Governance`

---

## Layer 2: Democratic Governance

**Purpose**: Multi-choice democratic governance with timelock protection and nuanced decision-making.

### Components

| Contract | Role |
|----------|------|
| **ShiftGovernor** | OpenZeppelin Governor with multi-choice voting extensions |
| **MembershipTokenERC20Votes** | Pure merit-based governance tokens |
| **TimelockController** | Execution delays and emergency override protection |

### ShiftGovernor

Governance orchestrator supporting both binary and multi-choice proposals.

**Key Functions**:
```solidity
// Binary proposal (standard OpenZeppelin)
function propose(targets, values, calldatas, description) → proposalId

// Multi-choice proposal (Shift innovation)
function proposeMultiChoice(targets[][], values[][], calldatas[][], description) → proposalId  // one action bundle per option (2..10); only the winning bundle executes

// Voting
function castVote(proposalId, support)
function castVoteMultiChoice(proposalId, weights[], reason)

// Execution flow
function queue(targets, values, calldatas, descriptionHash)
function execute(targets, values, calldatas, descriptionHash)
```

**Configuration**:
| Parameter | Default | Purpose |
|-----------|---------|---------|
| Voting Delay | 1 day | Prevents flash governance attacks |
| Voting Period | 5 days | Time for community participation |
| Proposal threshold | 0 | Any member holding voting power may propose |
| Quorum | 51% | Share of the total voting supply at the snapshot that must take part (For + Abstain; Against does not count toward quorum). Existing communities change it through the Governor's own `updateQuorumNumerator` via a proposal |

### Multi-choice voting (inside ShiftGovernor)

Weighted preference distribution across multiple proposal options, one action bundle per option; only the winning bundle executes.

**Vote Distribution**:
- Voters distribute weight across options (must sum to exactly 100%)
- Example: 60% Option A, 40% Option B
- Supports nuanced preference expression vs binary yes/no

### MembershipTokenERC20Votes

**Core Principle**: "Governance power is EARNED, not bought"

**Token Properties**:
- Minted only when Engagements are approved for ValuableAction completion
- Cannot be purchased with ETH/USDC
- No staking rewards or airdrops
- Full ERC20Votes delegation capabilities (delegated power counts in full at vote time)
- Historical snapshots prevent vote manipulation
- Holdings cap (33% by default, `ParamController`): a mint or transfer that would leave a holder above the cap reverts (`HoldingCapExceeded`). The cap limits holdings only, not delegated votes, and it only applies once the community has a minimum number of members (default 4). Supply is capped at 100M tokens

**Key Functions**:
```solidity
function mint(to, amount, reason) external restricted   // AccessManager-gated, not an OpenZeppelin role check
function delegate(delegatee) public
function getPastVotes(account, blockNumber) → uint256
```

**Workflow**: `Draft Escalation → Proposal Creation → Voting Period → Timelock Delay → Execution`

---

## Layer 3: Verification & Reputation

**Purpose**: Democratic work verification replacing economic bonding with community-elected verifiers.

### Components

| Contract | Role |
|----------|------|
| **ValuableActionRegistry** | Policy and definition layer for all valuable actions |
| **Engagements** | One-shot work submission and M-of-N verification |
| **CredentialManager** | Credential-type-scoped credential applications; also issues the Community Member credential |
| **MembershipInvites** | Invitation path to membership: a member invites a wallet, the invitee accepts, the Community Member credential is issued |
| **PositionManager** | Position lifecycle with ROLE SBT on success |
| **VerifierPowerToken1155** | Non-transferable verifier power per community |
| **VerifierElection** | Governance-controlled verifier set management |
| **VerifierManager** | M-of-N juror selection; emits `FraudReported` for governance follow-up (no on-chain reputation score) |
| **ValuableActionSBT** | Soulbound tokens with 5 types (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT) |

### ValuableActionRegistry

Canonical policy layer defining all valuable actions and coordinating SBT issuance.

**Key Functions**:
```solidity
// Issuance functions (called by manager contracts)
// (the community is fixed per registry deployment; all are `restricted`)
function issueEngagement(to, subtype, actionTypeId, metadata) → tokenId
function issuePosition(to, positionTypeId, points, metadata) → tokenId
function issueInvestment(to, cohortId, weight, metadata) → tokenId
function issueRoleFromPosition(to, roleTypeId, points, issuedAt, endedAt, closeOutcome, metadata) → tokenId

// Position lifecycle
function closePositionToken(tokenId, outcome)
```

**ValuableAction Configuration**:
```solidity
// contracts/libs/Types.sol (abridged)
struct ValuableAction {
    uint32 membershipTokenReward;   // Governance tokens minted on completion (must be > 0)
    ActionCategory category;        // High-level category
    bytes32 roleTypeId;             // Default position type (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // Default points for position assignments
    VerifierPolicy verifierPolicy;
    uint32 jurorsMin;               // M (minimum approvals)
    uint32 panelSize;               // N (total jurors)
    uint32 verifyWindow;            // Time limit for verification
    uint32 cooldownPeriod;          // Time between engagements (must be > 0)
    uint32 maxConcurrent;
    bool revocable;                 // Can governance revoke
    string evidenceSpecCID;         // IPFS evidence requirements (must be non-empty)
    // ... plus stored-but-inert fields, see below
}
```

Several fields are stored and emitted but no contract reads them: `communityTokenReward`, `investorSBTReward`, `verifierRewardWeight`, `slashVerifierBps` (validated only as <= 10000), `evidenceTypes`, `proposalThreshold`, `automationRules`, `activationDelay`, `deprecationWarning`. They have no on-chain effect today. The community token is always backed 1:1, so it can never be a reward minted from nothing; worker pay comes from position points in the RevenueRouter. See [ValuableActionRegistry](./contracts/ValuableActionRegistry.md).

A member proposes an action with `proposeValuableAction` (pending, capped per proposer, with expiry); governance activates it with `activateFromGovernance`. There is no per-action "no vote needed" path.

### Engagements

One-shot work verification with M-of-N juror voting.

**Lifecycle**: `Submit → Juror Selection → Voting → Resolution → SBT Minting`

**Key Functions**:
- `submit(typeId, evidenceCID)` → engagementId
- `selectJurors(engagementId)` — Draws the panel
- `verify(engagementId, approve)` — Juror voting
- `resolveExpired(engagementId)` — Terminal resolution when the verify window passes
- `submitAppeal(engagementId, reason)` → appealId — Worker appeal
- `voteAppeal(appealId, approve)` / `resolveExpiredAppeal(appealId)` — Appeal jurors (engagement juries and appeals are the only community jury; commerce disputes do not use community jurors, see Layer 5)

**Privacy Model**: Dual-layer (public aggregates + internal individual votes)

### CredentialManager

Credential applications scoped to a credential type (a course). The community is fixed per deployment, so no function takes a `communityId`.

**Key Functions**:
```solidity
function defineCourse(bytes32 courseId, address verifier, bool active)       // restricted (AccessManager)
function setCourseVerifier(bytes32 courseId, address newVerifier)           // restricted
function applyForCredential(bytes32 courseId, bytes evidence) → appId
function approveApplication(uint256 appId) → tokenId  // course verifier for its own course, else the approver role
function rejectApplication(uint256 appId, bytes reason)
function revokeCredential(uint256 tokenId, bytes32 courseId, bytes reason)  // restricted
```

**Lifecycle**: `Define Credential Type → Apply → Course Verifier (or approver role) Approves → CREDENTIAL SBT Minted`. The per-course `verifier` (a teacher or an auto-grading contract) can approve applications for its own course only; the general approver role is the fallback. Position approval is separate and needs the ADMIN-gated path.

### PositionManager

Manages ongoing roles with Position SBTs and revenue participation.

**Key Functions**:
```solidity
function definePositionType(bytes32 roleTypeId, uint32 points, bool active)   // restricted
function applyForPosition(bytes32 roleTypeId, bytes evidence) → appId
function approveApplication(uint256 appId, bytes metadata) → positionTokenId  // restricted (ADMIN); registers with RevenueRouter
function closePosition(uint256 positionTokenId, CloseOutcome outcome, bytes evidenceOrMetadata) → roleTokenId  // restricted; SUCCESS mints ROLE SBT
```

**Close Outcomes**:
| Outcome | Result |
|---------|--------|
| `SUCCESS` | ROLE Engagement SBT minted (certified history) |
| `NEUTRAL` | No SBT (there is no manual ROLE mint path outside `closePosition`) |
| `NEGATIVE` | No SBT (misconduct/removal) |

### Verifier Power System (VPS)

Replaces economic staking with governance-controlled verifier elections.

**VerifierPowerToken1155**:
- ERC-1155 where token ID = community ID
- Non-transferable (transfers disabled)
- Mint/burn power is restricted to the authority path (AccessManager; the Timelock in `Governance-managed` communities)

**VerifierElection**:
- Manages verifier rosters per community
- Bans/unbans with reason CIDs
- Synchronizes with VPT balances

**VerifierManager**:
- Selects M-of-N panels from eligible verifiers
- Configurable weighting (uniform vs power-proportional)
- Reports fraud to VerifierElection

### ValuableActionSBT

Soulbound tokens representing all verified contributions.

**Token Types**:
```solidity
enum TokenKind {
    WORK,        // One-shot work completion
    ROLE,        // Certified past role (from Position closure)
    CREDENTIAL,  // Training or certification completion
    POSITION,    // Active ongoing role
    INVESTMENT   // Investment cohort membership
}
```

**Properties**:
- Non-transferable (ERC721 transfers revert)
- WorkerPoints with time-based decay
- Governance can revoke for misconduct

**Workflow**: `Work Definition → Engagement Submission → Verifier Selection → M-of-N Voting → SBT Minting → Rewards`

---

## Layer 4: Economic Engine

**Purpose**: Cohort-based revenue distribution and Safe-based treasury custody. Investor recovery targets are targets, not guarantees: risk is total, and capital comes back only from revenue as sales happen.

### Components

| Contract | Role |
|----------|------|
| **CommunityToken** | Community currency, always backed 1:1 by a stablecoin (USDC on Base); reserve-only |
| **CohortRegistry** | Investment cohort accounting with a recovery target |
| **RevenueRouter** | Pull-based waterfall: treasury, worker positions, investor cohorts |
| **TreasuryAdapter** | Treasury policy and Safe-ready payload builders (holds no funds) |
| **TreasuryPolicyGuard** | Safe transaction and module guard that enforces the adapter policy at execution time |
| **InvestmentCohortManager** | Investor entry (`invest`), and staged-release plans with escrow and milestones |

### CommunityToken

Community currency ALWAYS backed 1:1 by a stablecoin. `decimals()` equals the backing token's decimals. The token holds only the reserve: `USDC.balanceOf(token) >= totalSupply()`.

**Key Functions**:
```solidity
function mint(uint256 usdcAmount) → tokensAmount        // deposit USDC, get tokens 1:1
function redeem(uint256 tokenAmount) → usdcAmount       // burn tokens, get USDC minus the redemption fee
function mintTo(address to, uint256 amount)             // restricted; the caller funds a 1:1 USDC deposit
function getBackingRatio() → ratio                      // basis points, 10000 = 100%
```

**Properties**:
- The redemption fee (`FEE_ON_WITHDRAW` in ParamController, capped at 10%) is paid to `treasury`, which must be the community Safe.
- Every mint, including the restricted `mintTo`, is paid by a 1:1 deposit, so the token can never be minted from nothing (for example as a reward).
- `pause()` stops `mint`, `redeem` and `mintTo`. It does not freeze transfers: payouts and Marketplace payments keep working.
- There is no treasury pot inside the token. The Safe obtains USDC by redeeming the community tokens it receives from the RevenueRouter.

### CohortRegistry

Tracks investment cohorts for one community (the community is fixed per deployment).

**Cohort Structure**:
```solidity
struct Cohort {
    uint256 id;
    uint256 communityId;
    uint16 targetRoiBps;      // recovery target in bps of invested capital, e.g. 15000 = 150% (not a guarantee)
    uint64 createdAt;
    uint64 startAt;           // optional (stored; not enforced on entry)
    uint64 endAt;             // optional expiry (0 = none)
    uint32 priorityWeight;    // > 0
    uint256 investedTotal;
    uint256 recoveredTotal;
    bool active;              // deactivated automatically once the recovery target is reached
    bytes32 termsHash;        // immutable hash of the cohort terms
}
```

**Key Functions** (all `restricted`, wired through AccessManager roles):
```solidity
function createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active) → cohortId
function addInvestment(cohortId, investor, amount, tokenId)   // investment recorder only
function markRecovered(cohortId, amount)                      // RevenueRouter only
function setCohortActive(cohortId, active)
function getActiveCohorts() → uint256[]
```

### RevenueRouter

Deterministic, pull-based waterfall. It does not push payouts: it advances accrual indices and holders claim.

**Distribution Order** (`routeRevenue(token, amount)`, optionally with a `cohortTag`):
1. **Treasury base**: `minTreasuryBps` of the amount accrues to the community treasury.
2. **Worker positions**: `minPositionsBps` of the amount is shared by position points (these claims are the worker salaries).
3. **Investor cohorts**: the remainder goes to active cohorts pro rata to their unrecovered amount (times `priorityWeight` when the community uses the weighted scheme). A cohort never receives more than its unrecovered amount. A `cohortTag` gives that cohort first claim on the investor share.
4. **Spillover**: what cohorts cannot absorb (and positions payouts with no registered positions) goes to positions, to the treasury, or is split, per the policy `spilloverTarget`.

The investor share is not a configurable bps value; it is what remains after the treasury and positions minimums.

**Key Functions**:
```solidity
function routeRevenue(address token, uint256 amount)                     // restricted (the Marketplace in a deployed community)
function routeRevenue(address token, uint256 amount, uint256 cohortTag)  // restricted
function registerPosition(uint256 tokenId) / unregisterPosition(uint256 tokenId)   // restricted (PositionManager)
function claimPosition(uint256 tokenId, address token, address to)       // POSITION SBT owner
function claimInvestment(uint256 tokenId, address token, address to)     // INVESTMENT SBT owner
function withdrawTreasury(address token, uint256 amount, address to)     // only the community treasury (Safe)
```

`withdrawTreasury` can only spend the treasury accrual (`treasuryAccrual(token)`), so it cannot touch worker or investor entitlements, which are accounted separately and leave only through `claimPosition` and `claimInvestment`. See [RevenueRouter](./contracts/RevenueRouter.md).

### TreasuryAdapter and the Safe

The community treasury is a Safe (`treasuryVault` in the CommunityRegistry). `TreasuryAdapter` holds static policy and builds Safe-ready payloads; it never holds funds and executes nothing (its builders are `view`).

**Policy it holds**:
| Rule | Behavior |
|------|----------|
| Tokens | Allow-list of spendable tokens |
| Destinations | Allow-list of recipient addresses |
| Registered calls | Allow-list of `(target, selector)` pairs the Safe may call |
| Per-transaction cap | Optional per-token `capBps` of the Safe balance; off by default |

There is no weekly rate limit and no 10% default. Spending is enforced at execution by `TreasuryPolicyGuard` (a Safe transaction and module guard); `validateSpend` on the adapter is advisory. Governance spends through a proposal: the Timelock (the Safe's owner) executes a payload built with `buildSafeExecTx`. Converting treasury USDC to off-chain spending is an off-chain process that is outside the contracts. See [Safe Treasury](./guides/Safe-Treasury.md), [TreasuryAdapter](./contracts/TreasuryAdapter.md) and the [emergency runbook](./guides/Treasury-Emergency-Runbook.md).

### InvestmentCohortManager

Investor entry and staged release.

**Key Functions**:
```solidity
function createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active) → cohortId   // restricted
function setCohortActive(cohortId, active)                                                          // restricted
function invest(cohortId, amount, acceptedTermsHash, metadata) → tokenId   // investor pays straight to the Safe; INVESTMENT SBT with weight = amount
function createPlan(PlanTerms) / commit(planId, amount, acceptedTermsHash) / closeCommitments(planId)
function submitMilestone / voteMilestone / attest / finalizeMilestone / releaseTranche
function enableRefund(planId) / claimRefund(planId)
```

- **Direct entry (`invest`)**: the investor pays USDC straight to the community Safe and receives an INVESTMENT SBT whose weight equals the amount. There is no withdrawal: capital is recovered only from the revenue waterfall. `acceptedTermsHash` must equal the cohort terms hash (the plain risk statement).
- **Staged release (plans)**: committed capital is held in escrow by the manager; tranche 0 is released when commitments close and each later tranche is released after its milestone is validated by investors, an attestor, or both. After a failed milestone or once the plan deadline has passed, governance can enable refunds of the unreleased balance; capital already released is never refundable.

**Workflow**: `Sale → Treasury Base + Worker Positions + Investor Cohorts → Claims → Recovery Tracking → Cohort Auto-Deactivation`

---

## Layer 5: Commerce & Housing

**Purpose**: The community's own storefront and housing reservations. There are no third-party sellers and no seller commission: every sale is paid in the community token and routed entirely through the RevenueRouter waterfall.

### Components

| Contract | Role |
|----------|------|
| **Marketplace** | Community storefront with escrow; offers are created by governance or by the admin in Admin-managed mode |
| **CommerceDisputes** | Optional external-arbitrator hook for buyer disputes (ERC-792 / `IArbitrableV2` compatible) |
| **HousingManager** | Community-owned housing units and reservations, paid through the Marketplace |
| **ProjectFactory** | Registry of community projects, linked to a cohort, a goal and links |

### Marketplace

Canonical commerce surface supporting goods, services, and module-driven products. One payment token per marketplace: the community token.

**Offer Kinds**: `GENERIC`, `HOUSING`

**Offer creation**: `createOffer` is `restricted`: a governance proposal, or the admin in `Admin-managed` mode. The `operator` of an offer only fulfils and settles orders; it is never a payee.

**Order Lifecycle**:
1. Buyer purchases (`purchase`, or `purchaseWithBacking`, which mints community tokens from USDC and pays in one call)
2. Marketplace escrows the payment
3. For HOUSING: the offer's product module (`HousingManager.consume`) creates the reservation
4. The operator marks the order fulfilled (`markOrderFulfilled`), which starts the 3-day dispute window
5. During the window the buyer may take the offer's refund policy (`claimPolicyRefund`) or open a dispute (`openOrderDispute`)
6. After the window anyone can settle (`settleOrder`); the amount is routed through the RevenueRouter

**Key Functions**:
```solidity
function createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI) → offerId  // restricted
function setRefundPolicy(offerId, refundBps, feePayer, buyerFeeShareBps)       // restricted
function purchase(offerId, params) → orderId
function purchaseWithBacking(offerId, params, maxBackingAmount) → orderId
function markOrderFulfilled(orderId)                                           // offer operator
function settleOrder(orderId)                                                  // permissionless after the dispute window
function claimPolicyRefund(orderId)                                            // buyer
function openOrderDispute(orderId, evidenceURI) payable                        // buyer; needs an arbitrator
```

**Refund policy**: each offer has a refund policy (`refundBps`, who pays the arbitration fee). With no arbitrator set, the refund policy is the only remedy.

### CommerceDisputes

Dispute hook for commerce, separate from work verification. Commerce disputes are not judged by community jurors (conflict of interest). Governance may plug in an external arbitrator that implements the ERC-792 style interface (`IArbitratorV2`/`IArbitrableV2`, with ERC-1497 evidence); no provider is built in or recommended, and on Base a gateway or proxy that implements the interface is needed.

**Outcomes**:
- `REFUND_BUYER`: full escrow returned to the buyer
- `PAY_SELLER`: full amount routed through the RevenueRouter (the payee is the community, not the operator)
- `POLICY`: the arbitrator refused to rule; the offer refund policy applies

**Key Functions**:
```solidity
function setDisputeReceiver(address receiver) / setArbitrator(address arbitrator, bytes extraData)   // restricted
function openDispute(disputeType, relatedId, buyer, seller, amount, evidenceURI) payable             // restricted (Marketplace); creates the dispute at the arbitrator
function rule(arbitratorDisputeId, ruling)                                                           // called by the arbitrator
function finalizeDispute(disputeId, outcome)                                                         // governance fallback, only after the 30-day arbitration timeout
```

**Integration**: resolution calls `IDisputeReceiver.onDisputeResolved()` on the Marketplace, which executes the refund or settlement.

### HousingManager

Community-owned housing inventory and reservations implementing the ModuleProduct interface. Units are created by governance or the admin and are owned by the community (the single unit token is minted to the community treasury Safe). Reservations are paid in community tokens through the Marketplace, so HousingManager moves no stablecoin directly.

**Unit Management**:
```solidity
function createUnit(metadataURI, basePrice, capacity, cancellationPolicyBps) → unitId   // restricted
function updateUnit(unitId, active, basePrice)                                           // restricted
```

**ModuleProduct Interface**:
```solidity
function quote(productId, params, basePrice) → finalPrice
function consume(productId, buyer, params, amountPaid, orderId) → reservationId
function onOrderSettled(productId, resourceId, outcome)
```

**Reservation Lifecycle**: `PENDING → CHECKED_IN → CHECKED_OUT`, or `PENDING → CANCELLED` (guest cancellation before check-in) and `REFUNDED`.

**Cancellation Policy**: guest cancellation refunds follow the unit's `cancellationPolicyBps` when set, otherwise the community default tiers (cutoff and late refund percentage, read from ParamController via `HOUSING_CANCEL_CUTOFF` and `HOUSING_CANCEL_LATE_REFUND_BPS`).

Fractional ownership or timeshare is not supported: each unit mints exactly one token.

### ProjectFactory

Registry that gives visibility to community projects and investment opportunities.

**Key Functions** (all `restricted`: governance or the admin):
```solidity
function create(cid, token1155, cohortId, goal, links, initialStatus) → projectId
function updateProject(id, cid, token1155, cohortId, goal, links)
function setProjectStatus(id, next)   // Draft -> Active | Cancelled, Active -> Completed | Cancelled
```

A project stores a metadata CID, an optional ERC-1155 collection, an optional linked `cohortId`, a `goal` and up to 8 links. It is a registry: it does not custody funds, run a fundraising flow, or validate milestones. Investing in a project goes through the cohort flow in Layer 4.

---

## Cross-Layer Integration Summary

```
┌─────────────────────────────────────────────────────────────────────┐
│  Layer 5: Commerce        │ Marketplace, HousingManager, Disputes  │
├───────────────────────────┼─────────────────────────────────────────┤
│  Layer 4: Economic        │ CommunityToken, RevenueRouter, Cohorts │
├───────────────────────────┼─────────────────────────────────────────┤
│  Layer 3: Verification    │ Engagements, VPS, SBTs, Managers       │
├───────────────────────────┼─────────────────────────────────────────┤
│  Layer 2: Governance      │ Governor, Counting, MembershipToken    │
├───────────────────────────┼─────────────────────────────────────────┤
│  Layer 1: Coordination    │ Registry, RequestHub, Drafts, Params   │
└─────────────────────────────────────────────────────────────────────┘
```

**Data Flows**:
- Coordination → Governance: Drafts escalate to proposals
- Governance → All Layers: Timelock executes parameter changes
- Verification → Governance: Approved engagements mint MembershipTokens
- Verification → Economic: Positions register with RevenueRouter
- Economic → All: RevenueRouter accrues to the treasury, worker positions and investor cohorts, which claim
- Commerce → Economic: Settlements route through RevenueRouter
