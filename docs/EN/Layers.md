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
- `PROVISION_TREASURY_SAFE` creates the community's AccessManager and treasury Safe in one transaction, before the stack is deployed (an EOA treasury needs the explicit EOA-treasury flag).
- `CONFIGURE_ACCESS_PERMISSIONS` calls `CommunityRegistry.bootstrapCommunity` (registers the community, initializes the ParamController policy and wires the module addresses in one transaction), then installs the treasury guard with one signature of the Safe, then sends one `BootstrapCoordinator.multicall` with the access roles, the runtime, the members, the initial state and the connections between modules. In `Admin-managed` mode that same transaction also closes the authority.
- `FINALIZE_AUTHORITY_MODE` either performs the Timelock handoff with one transaction (`Governance-managed`) or only checks that the deployer is the acting admin (`Admin-managed`).

In total, 10 signatures in `Admin-managed` mode and 11 in `Governance-managed` mode; see [BootstrapCoordinator](contracts/BootstrapCoordinator.md).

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
| **SBTPermissions** | Which position or credential lets a member call a function, next to the community's AccessManager |

### CommunityRegistry

Central registry managing community lifecycle, metadata, and module wiring.

**Key Functions**:
- `registerCommunity(...)` / `bootstrapCommunity(...)` → communityId
- `updateCommunityMetadataURI(communityId, newMetadataURI)`
- `setModuleAddress(communityId, moduleKey, address)` / `setModuleAddresses(communityId, ModuleAddresses)` — Configure module wiring (the registry has no generic `execute` and no `setModules`)
- `hasCommunityRole(communityId, roleId, account)` → whether the account holds the role in the AccessManager of the community
- `getCommunityModules(communityId)` → the full per-community module inventory

**State**:
```solidity
struct Community {
    string name;
    string description;
    string metadataURI;
    bool active;
    uint256 createdAt;
    // module addresses: accessManager, membershipToken, governor, timelock,
    // countingMultiChoice, requestHub, draftsManager, engagementsManager,
    // valuableActionRegistry, verifier* modules, valuableActionSBT, positionManager,
    // credentialManager, cohortRegistry, investmentCohortManager, revenueRouter,
    // treasuryVault (Safe), treasuryAdapter, paramController, commerceDisputes,
    // marketplace, storeCatalog, sbtPermissions, positionSanctions, housingManager,
    // projectFactory
    uint256 parentCommunityId;
}
```

### RequestHub

On-chain discussion forum where community members post needs/ideas and collaborate on solutions. Each hub serves the one community set in its constructor, and takes requests only while CommunityRegistry lists it for that community.

**Key Functions**:
- `createRequest(communityId, title, cid, tags)` → requestId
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
- Revenue policy (`investorShareCapBps`, the most of a sale committed to investor cohorts, and `workShareBps`, the positions' part of the rest); the investor objection window for a new store currency
- Store windows: delivery period, claim window and claim answer period
- Review period of work offers
- Holdings cap policy for the membership token

**Access**: All mutations require timelock execution.

### SBTPermissions

One per community, next to its AccessManager. Governance decides which position type or credential lets a member call a function, so daily work (running the catalog, delivering an order, answering a claim, sanctioning a position) does not need a proposal each time, while privileged policy stays with the AccessManager.

**Key Functions**:
```solidity
function setRequirements(address target, bytes4[] selectors, RequirementKind kind, bytes32 id)   // restricted: kind POSITION (position type) or CREDENTIAL (course)
function passes(address caller, address target, bytes4 selector, uint256 tokenId) → bool         // the caller's own SBT satisfies the function's requirement
function permits(address caller, address target, uint256 tokenId, RequirementKind kind, bytes32 id) → bool
```

**Properties**:
- The caller passes the id of their own SBT; it must belong to the caller, to this community, and not be ended or revoked.
- A module that uses it asks SBTPermissions first and falls back to its AccessManager, so the AccessManager admin is never locked out. With no requirement set, only the AccessManager applies.
- A module closed in its AccessManager (an emergency) is closed to SBT holders as well.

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
| **VerifierManager** | Candidates and draw of each M-of-N jury; emits `FraudReported` for governance follow-up (no on-chain reputation score) |
| **JuryRandomness** | Random number of each jury, from Chainlink VRF, paid by whoever submits the work or the appeal |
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
    uint32 membershipTokenReward;   // Whole governance tokens minted on completion (must be > 0)
    ActionCategory category;        // High-level category
    bytes32 roleTypeId;             // Default position type (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // Default points for position assignments
    VerifierPolicy verifierPolicy;
    bytes32 metadataSchemaId;       // Metadata schema identifier
    uint32 jurorsMin;               // M (minimum approvals)
    uint32 panelSize;               // N (total jurors)
    uint32 verifyWindow;            // Time to vote, from when the jury is assigned (at least 1 hour)
    uint32 cooldownPeriod;          // Time between engagements (must be > 0)
    uint32 maxConcurrent;
    address proposer;               // Who proposed the action
    string evidenceSpecCID;         // IPFS evidence requirements (must be non-empty)
    string titleTemplate;
}
```

A member proposes an action with `proposeValuableAction` (pending, capped per proposer, with expiry); governance activates it with `activateFromGovernance`. There is no per-action "no vote needed" path.

### Engagements

One-shot work verification with M-of-N juror voting.

**Lifecycle**: `Submit and pay the draw → Random number → Jury assigned → Voting → Resolution → SBT Minting`

**Key Functions**:
- `submit(typeId, evidenceCID)` (payable) → engagementId. Requests and pays the random number of the jury
- `assignJury(selectionId, number)`: JuryRandomness assigns the jury when the number arrives
- `verify(engagementId, approve)` — Juror voting
- `resolveExpired(engagementId)` — Terminal resolution when the verify window passes
- `submitAppeal(engagementId, reason)` (payable) → appealId — Worker appeal
- `resolveExpiredAppeal(appealId)`: anyone closes an appeal past its voting deadline, or one whose panel was not assigned within 7 days of being submitted; the rejection stands
- `voteAppeal(appealId, approve)` — Appeal jurors (engagement juries and appeals are the only community jury; commerce disputes do not use community jurors, see Layer 5)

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
- Fixes the candidates of each panel when the work or the appeal is submitted (`freezeJury`), and draws from them when the random number arrives (`drawJury`)
- Configurable weighting (uniform vs power-proportional)
- Reports jurors who voted against the final outcome with `FraudReported`; governance decides any sanction in VerifierElection

**[JuryRandomness](./contracts/JuryRandomness.md)**:
- Requests one random number per work and per appeal, in the network's native currency
- Stores the number first. If the jury cannot be assigned, anyone finishes it later with `finishAssignment`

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

**Purpose**: Cohort-based revenue distribution and Safe-based treasury custody. Investment is revenue-based financing: a return target is a target, not a guarantee; risk is total, and capital comes back only from revenue as sales happen.

### Components

| Contract | Role |
|----------|------|
| **CohortRegistry** | Investment cohort accounting: share of sales, return target, raised, released and recovered |
| **RevenueRouter** | Pull-based accounting: investor cohorts first, then worker positions and treasury |
| **TreasuryAdapter** | Treasury policy and Safe-ready payload builders (holds no funds) |
| **TreasuryPolicyGuard** | Safe transaction and module guard that enforces the adapter policy at execution time |
| **InvestmentCohortManager** | Investment rounds: escrow, tranches released by milestones, investor objections and the jury |
| **PositionSanctions** | Suspends a position's revenue share until governance lifts the sanction |
| **InvestorApproval** | Investor consent, counted per cohort, to replace the contracts that pay them and objections to a new store currency |

### PositionSanctions

One per community. When a holder acts against the community, the holder of the coordination position (as configured in SBTPermissions) or the AccessManager authority sanctions the position token and it is suspended at once: no notice, grace period or duration. Nobody sanctions their own position.

**Key Functions**:
```solidity
function sanction(uint256 positionTokenId, bytes reason, uint256 tokenId)   // coordination position (SBTPermissions) or authority
function lift(uint256 positionTokenId)                                      // authority only: the appeal is a governance proposal
function isSuspended(uint256 positionTokenId) → bool
```

**Properties**:
- Only the position's share of revenue stops. While suspended it goes to the community treasury, never to other positions.
- Investors, investments and amounts already earned are untouched: the RevenueRouter keeps those claimable.
- The sanction ends when governance lifts it or the position is revoked. Compensation, if any, is an ordinary treasury spend proposal.

### CohortRegistry

Tracks investment cohorts for one community (the community is fixed per deployment). A cohort is one raise round.

**Cohort Structure**:
```solidity
enum Status { OPEN, COLLECTING, ENDED, FAILED }

struct Cohort {
    uint256 projectId;     // ProjectFactory project, 0 = the whole venture
    uint16 shareBps;       // share of sales declared for a fully raised target
    uint16 targetRoiBps;   // return target over invested capital (>= 10000), not a guarantee
    Status status;
    bool releasesStopped;  // unreleased money went back to investors
    address manager;       // cohort manager that created it
    bytes32 termsHash;
    uint256 targetAmount;  // nobody invests above it
    uint256 minAmount;     // below it at the deadline the round fails
    uint256 raised;
    uint256 released;      // money already delivered to the community
    uint256 recovered;     // paid to investors so far
}
```

**Shares**: while a round is open its whole `shareBps` is reserved; after close the share is proportional to what was raised (`shareBps * raised / targetAmount`), and the cohort collects only on what was released (`shareBps * released / targetAmount`). The investor cap (`INVESTOR_SHARE_CAP_BPS`) applies per sale: the general cohorts plus the cohorts of that sale's project.

**Key Functions** (`restricted`; the writers are also checked by exact address: the cohort manager and the RevenueRouter):
```solidity
function createCohort(projectId, shareBps, targetRoiBps, targetAmount, minAmount, termsHash) → cohortId   // cohort manager
function addInvestment / closeRound / failRound / release / stopReleases                                 // cohort manager
function markRecovered(cohortId, amount)                                                                 // RevenueRouter
function payableNow(cohortId) / owedTotal(cohortId) / owedTo(cohortId, investor) / collecting(projectId)
function setRevenueRouter(addr) / setCohortManager(addr)   // after the first setting, only with InvestorApproval.isApproved
```

There is no manual activation switch: a cohort ends when it recovers its target, and a funded cohort that is still owed cannot be deactivated.

### RevenueRouter

Deterministic, pull-based accounting. It does not push payouts: it advances accrual indices and holders claim.

**Distribution Order** (`routeRevenue(token, amount, projectId)`):
1. **Investor cohorts**: only when the token is the immutable investment currency. Each collecting cohort, general or of the sale's `projectId`, takes its share of the sale, capped at what it may be paid now.
2. **Work and treasury**: the rest is split by `workShareBps`: that part goes to positions by points (these claims are the worker salaries) and the remainder to the treasury. With no registered positions, or for a suspended position, the work part goes to the treasury.

**Key Functions**:
```solidity
function routeRevenue(address token, uint256 amount, uint256 projectId)  // restricted (the Marketplace in a deployed community)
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

Investment rounds. One round is one cohort with one or more milestones.

**Key Functions**:
```solidity
function createRound(RoundTerms t) → cohortId        // restricted: share, return target, target, minimum, deadline, objection window, tranches, due dates, milestone hashes
function invest(cohortId, amount, acceptedTermsHash, metadata) → tokenId   // money held in escrow; INVESTMENT SBT minted now with weight = amount
function closeRound(cohortId)                        // anyone, once the target is reached or the deadline passed
function withdraw(cohortId)                          // investor takes back money still in escrow
function submitMilestone(cohortId, evidenceHash)     // restricted
function objectMilestone(cohortId)                   // investor; a majority of the money raised opens a dispute
function requestArbitration(cohortId)                // payable: anyone (usually an objector) pays the arbitration fee, within 30 days of the objection (ARBITRATION_REQUEST_PERIOD)
function rule(disputeId, ruling)                     // the arbitrator only (ERC-792)
function finalizeMilestone(cohortId)                 // anyone, after the objection window
function setArbitrator(arbitrator, extraData)        // restricted
```

- **Escrow**: invested money stays in the manager until the round closes. Below the minimum at the deadline the round fails and investors withdraw everything. At close, tranche 0 goes to the Safe and the cohort starts collecting.
- **Milestones**: the community submits each milestone with its evidence. Without a majority objection in the window, anyone finalizes it and the next tranche is released. With a majority objection, an objector takes it to the arbitrator and pays; no ruling within 90 days of the request (`ARBITRATION_TIMEOUT`) counts for the community; a ruling for the investors, or a milestone not submitted by its due date, stops releases and investors withdraw what was not released. Capital already released is never refundable.
- **Jury**: a round with milestones needs an arbitrator. Kleros V2 is not yet live on Base, so the arbitrator a community configures today is not an external jury and must be described that way in the investment terms.

**Workflow**: `Round → Escrow → Close (tranche 0) → Milestones (tranches) → Sales → Investors first → Claims → Cohort ends at its target`

---

## Layer 5: Commerce & Housing

**Purpose**: The community's own store, housing reservations and one-off paid work. There are no third-party sellers and no seller commission: every store sale is paid in an accepted currency (the investment currency or one added through `proposeCurrency`) and routed entirely through the RevenueRouter.

### Components

| Contract | Role |
|----------|------|
| **StoreCatalog** | What the community sells: offers, prices, stock and allowed stock providers (holds no money) |
| **Marketplace** | Checkout with escrow: purchase, delivery, cancellation, settlement and the claim window |
| **CommerceDisputes** | Claims and disputes of orders, with an optional external arbitrator (ERC-792 / `IArbitrableV2` compatible) |
| **HousingManager** | Community-owned housing units and reservations, a stock provider behind the same checkout |
| **ProjectFactory** | Registry of community projects, with a goal and links; cohorts and store offers point to a project |
| **WorkOffers** | One-off work paid from escrow: one worker per offer, verified by the engagement jury |

Each module has one responsibility: the catalog holds no money, CommerceDisputes holds no money, the Marketplace holds the escrow of the store, and WorkOffers holds the escrow of work offers. Module-to-module calls (`takeUnit`, `restoreUnit`, `holdOrder`, `onDisputeResolved`) are `restricted` functions whose role is granted to the calling module in the AccessManager.

### StoreCatalog

Holds the offers of one community. Day-to-day management belongs to the holders of the store manager position (SBTPermissions); the AccessManager authority can always do the same, and alone sets policy.

**Offer fields**: stock type (`COUNTED`, `UNLIMITED` or `PROVIDER`), provider and product id (provider offers), base price (always above zero), stock, optional `projectId`, `currency` (0 = the investment currency), the position type that delivers the offer and a metadata URI.

**Key Functions**:
```solidity
function createOffer(OfferParams p, uint256 positionTokenId) → offerId          // store manager position or authority
function updateOffer(offerId, active, basePrice, positionTokenId)               // store manager position or authority
function addStock(offerId, units, positionTokenId) / removeStock(...)           // store manager position or authority, counted offers
function setStockProvider(provider, allowed)                                    // restricted
function setCommunityActive(bool) / pause() / unpause()                         // restricted
function takeUnit(offerId) / restoreUnit(offerId)                               // restricted: granted to the Marketplace
```

### Marketplace

Checkout for every offer of the store. One payment token: USDC (`usdc()`).

**Order Lifecycle**:
1. Buyer purchases with `purchase(offerId, params, maxPrice)`; the Marketplace takes a unit from the catalog and escrows the USDC. A purchase is refused if the RevenueRouter cannot route USDC.
2. For provider offers (housing), the provider's `consume` creates the reservation.
3. A holder of the offer's delivery position marks the order delivered (`markOrderDelivered`), which records who delivered and starts the claim window (3 days by default).
4. If nobody delivers within the delivery period (14 days by default) anyone can cancel the order and the buyer recovers everything (`cancelUndeliveredOrder`).
5. During the window the buyer may claim (CommerceDisputes), if the community has an arbitrator configured.
6. After the windows anyone can settle (`settleOrder`); the amount is routed through the RevenueRouter.

**Key Functions**:
```solidity
function purchase(offerId, params, maxPrice) → orderId
function markOrderDelivered(orderId, positionTokenId)       // delivery position (SBTPermissions) or authority
function cancelUndeliveredOrder(orderId)                    // anyone, after the delivery period; pays the buyer
function settleOrder(orderId)                               // permissionless after the windows
function holdOrder(orderId) / onDisputeResolved(orderId, refundAmount)   // restricted: granted to CommerceDisputes
```

**Stock**: a full refund or a cancellation before delivery returns the unit to stock; a partial refund leaves it sold.

### CommerceDisputes

Claims and disputes of orders, separate from work verification. Commerce disputes are not judged by community jurors (the community is the seller). Governance may plug in an external arbitrator that implements the ERC-792 style interface (`IArbitratorV2`/`IArbitrableV2`, with ERC-1497 evidence); no provider is built in or recommended, and on Base a gateway or proxy that implements the interface is needed. Without an arbitrator no order can be claimed and the store says so before the purchase.

**Claim flow**: the buyer claims an amount with evidence. The community, through a holder of the position governance chose in SBTPermissions (or the authority), accepts, offers a smaller amount or sends the claim to the jury. The buyer accepts the offer or sends it to the jury. A silent community pays the claim and a silent buyer takes the offer. Whoever rejects the agreement pays the arbitration: the buyer who refuses an offer, the community that sends the claim. Answer deadlines are 3 days by default and are governance settings (between 1 and 30 days).

**Rulings**: the jury picks one of the two amounts: `1` the buyer's claim, `2` the community's offer (zero without one). A refusal to rule leaves what silence would have.

**Key Functions**:
```solidity
function claimOrder(orderId, amount, evidenceURI)                                 // buyer; needs an arbitrator
function acceptClaim(orderId, positionTokenId)                                    // community: position (SBTPermissions) or authority
function offerClaim(orderId, offer, positionTokenId)                              // community
function sendClaimToJury(orderId, evidenceURI, positionTokenId) payable           // community pays the arbitration
function acceptClaimOffer(orderId) / rejectClaimOffer(orderId, evidenceURI) payable   // buyer
function closeExpiredClaim(orderId)                                               // anyone, after the deadline
function setArbitrator(address arbitrator, bytes extraData)                       // restricted
function rule(arbitratorDisputeId, ruling)                                        // called by the arbitrator
function finalizeDispute(disputeId, outcome) / cancelDispute(disputeId)           // governance fallback, after the 90-day arbitration timeout
```

**Integration**: a claim holds the order in the Marketplace (`holdOrder`); the resolution calls `onDisputeResolved` on it, which executes the refund and routes the rest.

### HousingManager

Community-owned housing inventory and reservations implementing the ModuleProduct interface. Units are created by governance or the admin and are owned by the community (the single unit token is minted to the community treasury Safe). Reservations are paid in USDC through the Marketplace, so HousingManager moves no stablecoin directly. It is a stock provider: the authority allows it in the catalog (`setStockProvider`) and each housing offer points at a unit.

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

**Claim window**: for housing orders the window runs from the start date of the reservation until 3 days after its end, whether or not check-in or check-out were marked; a stay nobody marked counts as done on the reserved date.

**Reservation Lifecycle**: `PENDING → CHECKED_IN → CHECKED_OUT`, or `PENDING → CANCELLED` (guest cancellation before check-in) and `REFUNDED`.

**Cancellation Policy**: a guest cancellation before check-in is refunded by the first rule that applies:
1. The community policy in ParamController, when `HOUSING_CANCEL_CUTOFF` is not zero: a full refund up to that many seconds before check-in, and `HOUSING_CANCEL_LATE_REFUND_BPS` after it.
2. The unit's own `cancellationPolicyBps`, when it is greater than zero.
3. The default tiers: 100% with 7 days or more to check-in, 50% with 3 days or more, and nothing with less.

Fractional ownership or timeshare is not supported: each unit mints exactly one token.

### ProjectFactory

Registry that gives visibility to community projects and investment opportunities.

**Key Functions** (all `restricted`: governance or the admin):
```solidity
function create(cid, token1155, goal, links, initialStatus) → projectId
function updateProject(id, cid, token1155, goal, links)
function setProjectStatus(id, next)   // Draft -> Active | Cancelled, Active -> Completed | Cancelled
```

A project stores a metadata CID, an optional ERC-1155 collection, a `goal` and up to 8 links. Cohorts and store offers point to a project, not the other way around. It is a registry: it does not custody funds, run a fundraising flow, or validate milestones. Investing in a project goes through an investment round in Layer 4 that declares the project.

### WorkOffers

One-off work paid from escrow. The treasury or a member publishes a task with its payment; one worker takes it and delivers an engagement; the jury in `Engagements` verifies it. It is registered as an extension module, not as a fixed module. See [WorkOffers](./contracts/WorkOffers.md).

**Offer lifecycle**: `OPEN → TAKEN → DELIVERED → REVIEW or REJECTED → PAID or REFUNDED`, with a dispute before the closing when the losing side goes to the external arbitrator.

**Key Functions**:
```solidity
function publish(actionTypeId, currency, amount, deliveryPeriod, chosenWorker, descriptionURI) → offerId   // treasury or member
function chooseWorker(offerId, worker, positionTokenId)                 // funder; treasury offers: position (SBTPermissions) or authority
function take(offerId) / giveBack(offerId) / deliver(offerId, engagementId)   // worker
function startReview(offerId) / reopen(offerId) / settle(offerId)       // anyone, when due
function accept(offerId, positionTokenId) / cancel(offerId, positionTokenId)   // funder, as in chooseWorker
function object(offerId, evidenceURI, positionTokenId) payable          // funder, after an approval
function disputeRejection(offerId, evidenceURI) payable                 // worker, after a final rejection
function rule(disputeId, ruling)                                        // the offer's arbitrator
function setArbitrator(arbitrator, extraData) / pause() / unpause()     // restricted
```

---

## Cross-Layer Integration Summary

```
┌─────────────────────────────────────────────────────────────────────┐
│  Layer 5: Commerce        │ Store, Housing, Disputes, Work Offers  │
├───────────────────────────┼─────────────────────────────────────────┤
│  Layer 4: Economic        │ RevenueRouter, Cohorts, Sanctions      │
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
- Verification → Commerce: The jury's final decision settles work offers
- Economic → All: RevenueRouter accrues to the treasury, worker positions and investor cohorts, which claim
- Commerce → Economic: Settlements route through RevenueRouter
