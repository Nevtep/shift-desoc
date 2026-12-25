# Shift DeSoc System Architecture

This document provides a high-level overview of Shift DeSoc's system architecture, component interactions, and data flow patterns for both technical and business stakeholders.

## 🏗️ System Overview

**Shift DeSoc is meta-governance technology** - a flexible infrastructure that enables communities to model any organizational structure they choose. Rather than imposing a specific governance model, Shift provides the building blocks (governance protocols, work verification systems, and economic mechanisms) that communities can configure to implement their unique decision-making processes, value definitions, and coordination patterns.

Shift should be understood as **DAO infrastructure**, not a platform that communities must depend on operationally. Any community can deploy the contracts, self-host its own frontend and indexing stack, and operate without relying on Shift-hosted tooling after deployment.

Shift implements a **modular, blockchain-native architecture** designed for scalability, security, and upgradability. The platform consists of interconnected smart contracts that manage governance, work verification, and economic incentives.

### Core Design Principles

1. **Modularity**: Independent contracts that can be upgraded separately
2. **Composability**: Standard interfaces enable ecosystem integration
3. **Security**: Multi-layer security with economic incentives and timelock protection
4. **Scalability**: Layer 2 deployment with efficient gas usage patterns
5. **Transparency**: All operations verifiable on-chain with rich event logs

### Canonical Truth Model

- **Blockchain is the source of truth**: contract state, event logs, module wiring, and authority boundaries are canonical on-chain.
- **Indexer is a convenience layer**: the Ponder/GraphQL stack exists to make Manager and other admin tooling easier to build and faster to query, not to replace chain authority.
- **Self-hosting is first-class**: communities may replace Shift-provided web or indexer tooling entirely as long as they preserve the contract interfaces and on-chain authority model.

## Manager App: Community Overview Hub

The Manager route `/communities/[communityId]` is the canonical community-scoped overview entrypoint.

- **Strict route scoping**: all tabs and CTAs are built under `/communities/<id>/...`; no legacy query-param routing (`?communityId=`) is used from this screen.
- **Hybrid truth model**:
    - Activity previews (Requests, Drafts, Proposals) are indexer-backed, bounded to latest `N=3`, and filtered by route `communityId`.
    - Configuration surfaces (module pointers, parameter summary subset) remain on-chain authoritative, read from `CommunityRegistry`/`ParamController` wiring.
- **Tooling independence**: the Manager UI is a reference admin surface over canonical on-chain state, not a required control plane for deployed communities.
- **Canonical module inventory (Mar 2026)**: for new deployments, `CommunityRegistry.getCommunityModules(communityId)` stores the complete per-community contract inventory (governance, verification, economic, commerce, and access modules), enabling cross-device recovery and complete manager module summaries without legacy run-state dependence.
- **Honest health signaling**: Overview exposes `synced|lagging|error|unknown` indexer states. Indexer degradation never hides chain-backed config sections; unavailable values are rendered explicitly as `unavailable`/`missing`.
- **Authority-safe UX**: privileged actions (such as `Edit parameters`) are gated and default disabled when authority signals are uncertain.
- **Capability signaling**: all six section tabs remain visible; unavailable sections are disabled and marked `Coming soon`.

## Manager App: Valuable Action Admin (Feature 012)

- Canonical route surface: `/community/[id]/valuable-actions` for catalog, detail, admin controls, and readiness paneling.
- Projection-first read model: indexer exposes community-scoped Valuable Action lifecycle projection from existing `ValuableActionRegistry` events (`Created`, `Updated`, `Activated`, `Deactivated`) with no ABI/event changes.
- Authority honesty: admin operations are fail-closed and always resolved as one of `direct_write`, `governance_required`, or `blocked`.
- Boundary safety: all route payloads and operation payloads are validated against active `communityId`; cross-community action IDs are hard-blocked.
- Readiness transparency: projection health is surfaced as `healthy | lagging | unavailable`, and admin mutations are gated when readiness is unavailable.

## 🎯 Stage & Roadmap

- **Current stage (staging/test)**: Active on Base Sepolia; Base mainnet is the launch target. ParamController remains the policy source, no staking is used for verifiers, the community treasury is a Safe whose policy is held by TreasuryAdapter and enforced by TreasuryPolicyGuard (allow-lists always apply; spend limits are optional and off by default), and staging deployments may choose either `Admin-managed` or `Governance-managed` post-deploy authority.
- **Access control posture (Jul 2026)**: Deploy-complete wires per-function roles across verification, economic, and commerce modules. In `Governance-managed` communities, Timelock holds AccessManager admin and privileged mutations execute through governance. In `Admin-managed` staging communities, the deployer may temporarily retain the admin surface as the acting authority for QA and contract validation.
- **Manager deploy state contract (Jul 2026)**: Staging deployments execute `PRECHECKS -> PROVISION_TREASURY_SAFE -> DEPLOY_STACK -> CONFIGURE_ACCESS_PERMISSIONS -> FINALIZE_AUTHORITY_MODE -> VERIFY_DEPLOYMENT`; completion is blocked unless the selected authority mode and verification checks both pass.
    - `DEPLOY_STACK`: bytecode deployment only through layer factories.
    - `CONFIGURE_ACCESS_PERMISSIONS`: registry + policy + module wiring + runtime role grants.
    - `FINALIZE_AUTHORITY_MODE`: either hand admin rights to Timelock (`Governance-managed`) or leave the deployer in place as acting admin (`Admin-managed`).
- **Achieved milestones**:
    - **Q3 2025**: Alpha contract suite and research completed; staging deployment to Base Sepolia.
    - **Q4 2025**: Marketing site live and basic admin tool shipped.
- **Upcoming milestones**:
    - **Q1 2026 (slipped, not yet reached; no mainnet deployment exists)**: MVP on Base mainnet with contract infrastructure deployed, admin web tool in place, and Shift community formed to steer app development through Q2–Q3 2026.
    - **Q4 2026**: Integrate first early adopters and expand app workstreams guided by the Shift community.

**Contract suite (libraries/interfaces excluded):**
- **Core Infrastructure**: CommunityRegistry, ParamController, BootstrapCoordinator, ShiftAccessManager, SBTPermissions
- **Governance**: ShiftGovernor (native multi-choice counting), TimelockController, MembershipTokenERC20Votes
- **Verification & Reputation**: VerifierPowerToken1155, VerifierElection, VerifierManager, JuryRandomness, ValuableActionRegistry, Engagements, ValuableActionSBT, CredentialManager, MembershipInvites, PositionManager
- **Economic Layer**: PositionSanctions, CohortRegistry, RevenueRouter, TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper, InvestmentCohortManager
- **Commerce & Coordination Modules**: RequestHub, DraftsManager, StoreCatalog, Marketplace, CommerceDisputes, HousingManager, ProjectFactory, WorkOffers

For step-by-step lifecycle walkthroughs, see [Flows](./Flows.md).

## 🔗 Complete System Architecture

### **Layer 1: Community Coordination Infrastructure**

```
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│                                  COMMUNITY LAYER                                           │
├─────────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────┐  ┌─────────────────┐  ┌─────────────────┐  ┌─────────────────────────┐ │
│ │CommunityRegistry │◄─┤   RequestHub    ├──┤ DraftsManager   ├──┤   ParamController      │ │
│ │- Metadata        │  │- Discussions    │  │- Proposals      │  │- Dynamic Parameters    │ │
│ │- Parameters      │  │- Moderation     │  │- Collaboration  │  │- Governance Control    │ │
│ │- Module Registry │  │- Tagging        │  │- Version Ctrl   │  │- Emergency Override    │ │
│ │- Cross-Community │  │- Event Stream   │  │- Escalation     │  │- Clean-Slate Staging   │ │
│ └──────────────────┘  └─────────────────┘  └─────────────────┘  └─────────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Purpose**: Foundation for community coordination, discussion, and collaborative decision-making before formal governance.

**Core Components**:
- **CommunityRegistry**: Single source of truth for community metadata, parameters, and module addresses
- **RequestHub**: On-chain discussion forum for community needs and ideas
- **DraftsManager**: Collaborative proposal development with versioning and review
- **ParamController**: Dynamic parameter management with governance control

**Draft Authoring Surfaces (Web App)**:
- **Guided composer (default)**: The draft creation UI starts in guided mode and converts human-readable choices into deterministic ABI calldata for Timelock execution.
- **Locked safety presets**: High-risk parameters for common governance actions are preconfigured in curated presets so non-technical operators can compose valid actions without manual bytes32 editing.
- **Expert composer (explicit route)**: Raw ABI editing remains available on dedicated expert routes for advanced operators who need full function-level control.
- **Invariant alignment**: Both guided and expert modes emit the same action bundle payload consumed by DraftsManager, preserving governance/timelock authority boundaries.

📖 **Detailed Documentation**:
- [CommunityRegistry](./contracts/CommunityRegistry.md) - Complete technical specification
- [RequestHub](./contracts/RequestHub.md) - Discussion and moderation system
- [DraftsManager](./contracts/DraftsManager.md) - Collaborative workflow details
- [ParamController](./contracts/ParamController.md) - Parameter management

**Key Workflow**: `Community Need → Discussion → Collaborative Draft → Review → Escalation to Governance`

### **Layer 2: Democratic Governance Engine**

```
┌─────────────────────────────────────────────────────────────────────────────────────────────┐
│                                 GOVERNANCE LAYER                                            │
├─────────────────────────────────────────────────────────────────────────────────────────────┤
│ ┌──────────────────┐  ┌───────────────────┐ ┌──────────────────┐  ┌───────────────────────┐ │
│ │  ShiftGovernor   │◄─┤  (no counter)     ├─┤MembershipToken   │◄─┤    TimelockController │ │
│ │- Binary Voting   │  │- Multi-choice     │ │- Base Eligibility│  │- Execution Delays     │ │
│ │- Multi-choice    │  │- Weight Distrib   │ │- Delegation      │  │- Emergency Actions    │ │
│ │- Proposal Queue  │  │- Result Calc      │ │- Holdings Cap    │  │- Upgrade Protection   │ │
│ │- Integration Hub │  │- Events/Logs      │ │- Voting History  │  │- Role Management      │ │
│ └──────────────────┘  └───────────────────┘ └──────────────────┘  └───────────────────────┘ │
└─────────────────────────────────────────────────────────────────────────────────────────────┘
```

**Purpose**: Multi-choice democratic governance with timelock protection and nuanced decision-making.

**Core Components**:
- **ShiftGovernor**: OpenZeppelin Governor with multi-choice voting extensions
- **MembershipTokenERC20Votes**: Pure merit-based governance tokens
- **TimelockController**: Execution delays and emergency override protection

📖 **Detailed Documentation**:
- [ShiftGovernor](./contracts/ShiftGovernor.md) - Governance engine specification
### **Multi-Community Architecture (Forward-Looking)**

These phases describe possible community/federation evolution. They are conceptual and not yet deployed; any shared services must stay governance-controlled and respect timelock/ParamController authority.

- **Phase 1: Isolated communities (current staging)** — Each community runs its own full contract suite with no cross-community dependencies. Simpler operations and clearer blast radius.
- **Phase 2: Federated coordination (future concept)** — Optional shared discovery, lightweight reputation bridging, and inter-community marketplaces. Execution remains community-scoped; any shared indexers or hubs are read-only aids, not control planes.
- **Phase 3: Ecosystem network (future concept)** — Optional regional hubs and shared services (e.g., cross-community reputation views, resource exchanges) gated by governance. No shared execution-layer treasury or verifier control without explicit, timelocked decisions.

**Guidelines for future federation:**
- Keep work verification, treasury control, and parameter changes community-local unless a timelocked governance action delegates specific powers.
- Prefer shared data planes (indexers, reputation views) over shared execution. If shared execution emerges, document authority boundaries and timelock flows.
- Maintain ParamController as the single source of policy per community; avoid shadow config in shared layers.

**Projects and investment.** A project is registered in `ProjectFactory` (a registry with a goal and links). Fundraising goes through investment rounds in `InvestmentCohortManager`: investors pay into the round's escrow, receive an INVESTMENT SBT, and the money reaches the community Safe in tranches as milestones are met. A round may declare a project; its cohort is then paid only from that project's sales and from general sales. See the cohort section below.

## **CohortRegistry: Investment Cohort Management**

The CohortRegistry (one per community) tracks investment cohorts. A cohort is one raise round with immutable terms: a **share of sales** and a **return target**. This is revenue-based financing: the target is not a guaranteed return, investment risk is total, and capital is recovered only from revenue as sales happen.

```solidity
// contracts/modules/CohortRegistry.sol (abridged)
enum Status { OPEN, COLLECTING, ENDED, FAILED }

struct Cohort {
    uint256 projectId;     // ProjectFactory project, 0 = the whole venture
    uint16 shareBps;       // share of sales declared for a fully raised target
    uint16 targetRoiBps;   // return target over invested capital (>= 10000), not a guarantee
    Status status;
    bool releasesStopped;  // unreleased money went back to investors
    address manager;
    bytes32 termsHash;     // hash of the round terms (the plain risk statement)
    uint256 targetAmount;
    uint256 minAmount;
    uint256 raised;
    uint256 released;      // money already delivered to the community
    uint256 recovered;     // paid to investors so far
}

function createCohort(uint256 projectId, uint16 shareBps, uint16 targetRoiBps, uint256 targetAmount,
                      uint256 minAmount, bytes32 termsHash) external restricted returns (uint256 cohortId);
function markRecovered(uint256 cohortId, uint256 amount) external restricted;   // RevenueRouter only
function payableNow(uint256 cohortId) external view returns (uint256);
function owedTotal(uint256 cohortId) external view returns (uint256);
function collecting(uint256 projectId) external view returns (uint256[] memory);
```

Writes are gated by AccessManager roles and by exact address: only the configured cohort manager records rounds and investments, and only the configured RevenueRouter marks recovery. After the first setting, replacing either address needs `InvestorApproval.isApproved`: the approval of every cohort that is still owed, counted by the money each investor put in. A cohort's share is reserved in full while its round is open, is proportional to the money raised after close, and is collected only on the money released. The investor cap (`INVESTOR_SHARE_CAP_BPS`) applies per sale. Investors claim their share from the RevenueRouter (`claimInvestment`).

Details: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [InvestorApproval](./contracts/InvestorApproval.md), [Cohort-Based Investment Guide](./guides/Cohort-Based-Investment-Guide.md).

### **Investor Entry and the INVESTMENT SBT**

Investors enter through `InvestmentCohortManager`, never by minting an SBT directly:

- **`createRound(RoundTerms)`** (the authority path: a governance proposal, or the admin in `Admin-managed` mode): project, share, return target, target and minimum amounts, deadline, objection window, tranches (tranche 0 is released at close), due dates and milestone hashes. A round with milestones needs an arbitrator.
- **`invest(cohortId, amount, acceptedTermsHash, metadata)`**: the money is held in the round's escrow and an INVESTMENT SBT is minted at once with `weight` equal to the amount. `acceptedTermsHash` must equal the round `termsHash`.
- **`closeRound`** (anyone, at the target or after the deadline): below the minimum the round fails and investors `withdraw` everything; otherwise tranche 0 goes to the Safe and the cohort starts collecting.
- **Milestones** (`submitMilestone`, `objectMilestone`, `requestArbitration`, `rule`, `finalizeMilestone`): without a majority objection in the window the next tranche is released; with one, an objector takes the milestone to an ERC-792 arbitrator and pays. A ruling for the investors, or a milestone not submitted by its due date, stops releases and lets investors withdraw what was not released. Released capital is never refundable. Until Kleros V2 is live on Base, the configured arbitrator is not an external jury.

```solidity
// ValuableActionRegistry (restricted; called by InvestmentCohortManager)
function issueInvestment(address to, uint256 cohortId, uint128 weight, bytes calldata metadata)
    external returns (uint256 tokenId);   // mints a TokenKind.INVESTMENT SBT
```

The INVESTMENT token is one of the five typed tokens of `ValuableActionSBT` (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT). See [Layers](./Layers.md#layer-4-economic-engine) for the full economic layer.
## **ValuableAction Registry: Community Value Definition Engine**

The ValuableAction Registry is the democratic system where communities define **what work is valuable** by creating specific Valuable Actions ("Acciones Valorables") that contributors can complete. Valuable Actions are **community-configured instruments** that define how verified contributions translate into governance power (MembershipTokens) and reputation (SBTs). Worker pay is not minted per action: it comes from POSITION points claimed through the RevenueRouter (see [The Store, Payments and Worker Pay](#the-store-payments-and-worker-pay)).

### **Core ValuableAction Structure**

```solidity
// contracts/libs/Types.sol (abridged; see the ValuableActionRegistry reference for every field)
struct ValuableAction {
    uint32 membershipTokenReward;   // Whole MembershipTokens minted on completion (must be > 0)
    ActionCategory category;        // High-level category
    bytes32 roleTypeId;             // Default position type (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // Default points for position assignments
    VerifierPolicy verifierPolicy;  // NONE | FIXED | ROLE_BASED | JURY | MULTISIG
    bytes32 metadataSchemaId;       // Metadata schema identifier
    uint32 jurorsMin;               // M (minimum approvals, must be > 0)
    uint32 panelSize;               // N (total jurors, must be >= jurorsMin)
    uint32 verifyWindow;            // Time to vote, from when the jury is assigned (at least 1 hour)
    uint32 cooldownPeriod;          // Minimum time between engagements of this type (must be > 0)
    uint32 maxConcurrent;           // Maximum active engagements per person
    address proposer;               // Who proposed the action
    string evidenceSpecCID;         // IPFS: evidence requirements (must be non-empty)
    string titleTemplate;
}
```

> **Verifier incentives (implemented):** governance can designate a "verify engagements" valuable action that jurors who matched the final outcome claim (`claimVerificationCredit`); sanction without staking is `removeVerifier` or `banVerifiers` by governance, and `finalizeVerification` reports jurors whose vote differed from the final outcome (informational, no automatic slash). Cumulative verifier accuracy is computed by the indexer and shown in the Manager.

### **Proposal and Activation**

Every action goes through a pending state; there is no per-action "no vote needed" path and no `requiresGovernanceApproval` or `founderVerified` flag in the struct.

```solidity
// contracts/modules/ValuableActionRegistry.sol
// Any member (member SBT, not MembershipToken) proposes; per-proposer pending cap and expiry come from ParamController.
function proposeValuableAction(Types.ValuableAction calldata params) external returns (uint256 valuableActionId);

// Authority path (admin, bootstrap or governance): explicit proposal reference, no cap, no expiry.
function proposeValuableActionByAuthority(Types.ValuableAction calldata params, bytes32 proposalRef) external restricted returns (uint256);

// Governance activates the pending action with one proposal.
function activateFromGovernance(uint256 valuableActionId, bytes32 proposalRef) external restricted;
```

The proposal reference of a member proposal is derived on-chain as `keccak256(abi.encode(block.chainid, address(this), id))`, so no member can pre-empt another proposer. Issuance of the resulting SBTs (`issueEngagement`, `issuePosition`, `issueInvestment`, `issueRoleFromPosition`) is `restricted` and limited to authorized issuance modules.

### **Founder Whitelist (Bootstrap)**

The bootstrap founder mechanism in the contracts is intentionally small. There is no founder application, endorsement, stake or expiry flow on-chain. `ValuableActionRegistry` (one registry per community) keeps a flat whitelist:

```solidity
// contracts/modules/ValuableActionRegistry.sol
function addFounder(address founder) external restricted;      // authority-gated (AccessManager)
function founderWhitelist(address founder) external view returns (bool);
function getCommunityFounders() external view returns (address[] memory);
```

Founders are added by the authority holder during bootstrap (the BootstrapCoordinator while it holds temporary admin, then the community's governance path). Membership itself is a separate concept: it is the Community Member credential (issued by `CredentialManager`, with invitations through `MembershipInvites`), not the founder whitelist.

### **VPT Integration Benefits**

#### **Community Sovereignty**

- **Democratic Control**: Communities elect their own verifiers based on local trust and expertise
- **Cultural Alignment**: Verifiers understand community values and context
- **Accountability**: Underperforming verifiers can be replaced through governance
- **Accessibility**: No financial barriers to becoming a verifier (no bonds required)

#### **Quality Assurance**

- **Merit-Based Selection**: Communities choose verifiers based on qualifications, not wealth
- **Elections**: Governance can open a new election at any time to renew the roster
- **Fraud Reporting**: Jurors in the minority are reported through `FraudReported` events that governance can act on (no on-chain accuracy score)
- **Fraud Prevention**: Community oversight and reporting mechanisms

#### **Economic Sustainability**

- **No Capital Requirements**: Removes economic barriers that exclude qualified but less wealthy participants
- **Community Investment**: Verifiers are community members with stake in success
- **Reduced Costs**: No need to manage bonds, slashing, or economic penalties
- **Democratic Legitimacy**: Decisions backed by community consensus, not economic power

### **Data Flow: Complete Economic Lifecycle**

```
┌───────────────┐     ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│  Community    │────▶│  Identify       │────▶│  Collaborative   │────▶│  Democratic     │
│  Discussion   │     │  Need/Project   │     │  Proposal Dev    │     │  Decision      │
└───────────────┘     └─────────────────┘     └──────────────────┘     └─────────────────┘
        │                        │                        │                        │
        ▼                        ▼                        ▼                        ▼
┌───────────────┐     ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
│RequestHub     │     │Problem/Solution │     │DraftsManager     │     │ShiftGovernor    │
│Events & Tags  │     │Definition       │     │Version Control   │     │Multi-Choice Vote│
└───────────────┘     └─────────────────┘     └──────────────────┘     └─────────────────┘
                                                        │                        │
                                                        ▼                        ▼
                ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
                │   Approved      │◄────┤   Governance     │────▶│  Timelock       │
                │   Work Plan     │     │   Approval       │     │  Execution      │
                └─────────────────┘     └──────────────────┘     └─────────────────┘
                        │                                                  │
                        ▼                                                  ▼
                ┌─────────────────┐     ┌──────────────────┐     ┌─────────────────┐
                │Workers Submit   │────▶│  M-of-N Peer     │────▶│SBT Minting &    │
                │Engagements      │     │  Verification    │     │Revenue Sharing  │
                └─────────────────┘     └──────────────────┘     └─────────────────┘
```

## **Access Pattern: AccessManager and the SBT Permission Module**

Every Shift module that changes state on behalf of a community follows one pattern: the function is `restricted`, and who may call it is decided by the community's **AccessManager**, never by an address stored in the module. There are no owners and no per-module admin wallets.

- **One AccessManager per community.** Each function is bound to a role and each role is granted to accounts or to other modules. The map from restricted function to role lives in one file, the [Access Role Matrix](./guides/Access-Role-Matrix.md), which the deploy scripts, the Manager and the tests all read.
- **Module-to-module calls use roles too.** When one module calls another (the Marketplace taking a unit from the StoreCatalog, CommerceDisputes holding an order in the Marketplace, PositionSanctions suspending a position in the RevenueRouter), the caller module is granted the role of that function. "Only this contract may call it" means a restricted function plus a role granted to that contract, so governance can see and change it.
- **The authority.** In Governance-managed communities the Timelock holds the AccessManager admin role and every privileged call is a governance proposal; in Admin-managed staging communities the deployer acts as admin. The AccessManager admin is never locked out of any function.

### SBTPermissions: Who May Act Day to Day

Some actions are daily work, not governance: managing the catalog, delivering an order, answering a claim, sanctioning a position. Sending each of them through a proposal would make the community unable to run. **SBTPermissions** (one per community, next to its AccessManager) lets governance say that the holders of a position type, or of a credential, may call a function.

```solidity
// contracts/modules/SBTPermissions.sol (abridged)
function setRequirements(address target, bytes4[] selectors, RequirementKind kind, bytes32 id) external restricted;
function passes(address caller, address target, bytes4 selector, uint256 tokenId) external view returns (bool);
function permits(address caller, address target, uint256 tokenId, RequirementKind kind, bytes32 id) external view returns (bool);
```

- **Configured by governance.** `setRequirements` is itself restricted: for each (target module, function selector) governance sets one requirement, a position type (`POSITION`) or a credential (`CREDENTIAL`, a course). `NONE` clears it.
- **The caller proves it.** The caller passes the id of their own SBT (`positionTokenId`). The check passes when the SBT belongs to the caller, to the same community, and is not ended or revoked. If the module is closed in its AccessManager (an emergency), SBT holders are closed out too.
- **AccessManager is the fallback.** A module built on `SBTPermissioned` first asks `passes`; when it fails, the module asks its AccessManager as for any restricted function. With no requirement set, only the AccessManager applies. The two systems never conflict: SBTPermissions can only add callers, never remove the authority.
- **Data-driven requirements.** Some requirements come from the data and not from the function: each offer in the StoreCatalog names the position type that delivers it, and the Marketplace checks that position through `permits` when someone calls `markOrderDelivered`.

Where it applies today: StoreCatalog (`createOffer`, `updateOffer`, `addStock`, `removeStock`), Marketplace (`markOrderDelivered`), CommerceDisputes (`acceptClaim`, `offerClaim`, `sendClaimToJury`), PositionSanctions (`sanction`) and WorkOffers, for the treasury's offers (`chooseWorker`, `accept`, `object`, `submitEvidence`, `cancel`). The functions that move policy (refund policies, stock providers, opening and closing the store, `lift`) stay with the AccessManager authority.

## **One-Off Work: WorkOffers**

[WorkOffers](./contracts/WorkOffers.md) pays for single tasks from escrow. The treasury or a member publishes a task with its payment, one worker takes it and delivers an engagement, and the jury in `Engagements` verifies it. The side that loses can take the work to an external arbitrator. The contract is an extension module of the CommunityRegistry (key `workOffers`) and does not change `Engagements`.

It is separate from the worker pay below: the money comes from the funder of each offer, not from the revenue pool.

## **The Store, Payments and Worker Pay**

Shift has no salary-period contract, no `CommunityVault` and no community currency. The community store sells in **USDC** (`Marketplace.usdc()`) and worker pay is a pull-based pool inside the `RevenueRouter`.

### **Store Modules: One Responsibility Each**

| Module | Responsibility | Holds money |
|---|---|---|
| StoreCatalog | Offers, prices, stock and the allowed stock providers. `takeUnit` and `restoreUnit` are restricted to the Marketplace. | No |
| Marketplace | Checkout: purchase, escrow, delivery, cancellation, settlement and the claim window. Routes settled money to the RevenueRouter. | Escrow only |
| CommerceDisputes | Claims and disputes of orders. Holds a claimed order in the Marketplace (`holdOrder`) and tells it what to refund (`onDisputeResolved`). | No |
| HousingManager | A stock provider: units, availability and housing prices behind the same checkout. | No |
| PositionSanctions | Suspends a position's revenue share until governance lifts the sanction. | No |

```solidity
// contracts/modules/Marketplace.sol (abridged)
function purchase(uint256 offerId, bytes calldata params, uint256 maxPrice) external returns (uint256 orderId);
function markOrderDelivered(uint256 orderId, uint256 positionTokenId) external;      // delivery position (SBTPermissions) or authority
function cancelUndeliveredOrder(uint256 orderId) external;                           // anyone, after the delivery period; pays the buyer
function settleOrder(uint256 orderId) external;                                      // anyone, after the windows
```

- **Everything belongs to the community.** Every offer is the community's; there are no third-party sellers, no seller payouts and no platform fee. The Marketplace never pays a person: refunds go to the buyer and everything else is routed to the RevenueRouter.
- **Money lives in one place.** The catalog holds no money and CommerceDisputes holds none either; the Marketplace holds escrow, and an order leaves it only by refund to the buyer or routing to the RevenueRouter.
- **Stock providers.** An offer can declare a stock provider (`IModuleProduct`) instead of a counter. The catalog only accepts providers the authority has allowed (`setStockProvider`), and a provider's `consume` runs inside `purchase`.
- **Windows come from ParamController.** The delivery period (14 days by default), the claim window and the claim answer period (3 days by default, at least 1 day) are community parameters, not constants of the offer.

### **Worker Pay: Position Points in the RevenueRouter**

Workers are paid through POSITION SBTs. When `PositionManager.approveApplication` issues a POSITION token it registers it with the RevenueRouter (`registerPosition`), which records its points. Every `routeRevenue` call accrues the positions share of the revenue to a per-token index; the holder pulls it with `claimPosition(tokenId, token, to)`. Closing a position (`closePosition`) unregisters it, and a `SUCCESS` close mints a ROLE SBT as certified history.

```solidity
// contracts/modules/RevenueRouter.sol (abridged)
function claimPosition(uint256 tokenId, address token, address to) external;   // POSITION SBT owner only
function getClaimablePosition(uint256 tokenId, address token) external view returns (uint256);
function withdrawTreasury(address token, uint256 amount, address to) external; // community treasury (Safe) only
```

Treasury money and worker money are accounted separately. `withdrawTreasury` is limited to `treasuryAccrual(token)`, so it cannot touch worker or investor entitlements, which leave only through `claimPosition` and `claimInvestment`. See the [RevenueRouter reference](./contracts/RevenueRouter.md).

### **Treasury: Safe and TreasuryAdapter**

The community treasury is a Safe, not a Shift contract (the replacement for the earlier `TreasuryController` idea). The Safe receives USDC from the router's treasury share (`withdrawTreasury`), and spends it through governance proposals executed by the Timelock. `TreasuryAdapter` holds the policy (token, destination and call allow-lists, optional per-transaction caps) and builds Safe-ready payloads; `TreasuryPolicyGuard` enforces the policy on the Safe at execution time. There is no on-chain runway, burn-rate or dynamic treasury share: the treasury receives what investors and positions do not take, per the `workShareBps` policy value read by the router. See [Safe Treasury](./guides/Safe-Treasury.md) and [TreasuryAdapter](./contracts/TreasuryAdapter.md).

> **Off-ramp.** Turning treasury USDC into real-world spending (proposal, adapter validation, Safe execution, transfer to an operator's off-ramp account) happens outside the contracts. Custody, KYC and terms vary by provider and need legal review; no provider is built in or recommended.

### Data Flow Architecture

```
┌───────────┐     ┌─────────────┐     ┌──────────────┐     ┌─────────────┐
│  Worker   │────▶│ Submit      │────▶│ Juror        │────▶│ Engagement  │
│           │     │ Engagement  │     │ Selection    │     │ Resolution  │
└───────────┘     └─────────────┘     └──────────────┘     └─────────────┘
                         │                     │                    │
                         ▼                     ▼                    ▼
                  ┌─────────────┐     ┌──────────────┐     ┌─────────────┐
                  │ValuableAction│     │VPS System    │     │SBT Minting  │
                  │Registry      │     │              │     │& Membership │
                  └─────────────┘     └──────────────┘     └─────────────┘
```

## 🔄 Core Workflows

### 1. Governance Proposal Flow

```mermaid
graph TD
    A[Community Member Creates Proposal] --> B{Binary or Multi-Choice?}
    B -->|Binary| C[Standard Governor Proposal]
    B -->|Multi-Choice| D[ShiftGovernor Multi-Choice Proposal]

    C --> E[Voting Period Opens]
    D --> F[Multi-Option Voting Period]

    E --> G[Standard Vote Counting]
    F --> H[Weighted Preference Counting]

    G --> I{Proposal Passes?}
    H --> J[Winning Option Determined]

    I -->|Yes| K[Queue in Timelock]
    I -->|No| L[Proposal Rejected]
    J --> K

    K --> M[Timelock Delay Period]
    M --> N[Execute Proposal]

    L --> O[End]
    N --> O
```

### 2. Complete Community Coordination Flow

```mermaid
graph TD
    A[Community Need Identified] --> B[RequestHub Discussion]
    B --> C[Collaborative Solution Development]
    C --> D[DraftsManager Proposal Creation]

    D --> E[Multi-Contributor Collaboration]
    E --> F[Community Review & Feedback]
    F --> G[Draft Finalization]
    G --> H[Escalation to Governance]

    H --> I[ShiftGovernor Multi-Choice Vote]
    I --> J[Democratic Decision]
    J --> K[Timelock Execution]
    K --> L[Work Authorization]

    L --> M[Engagement Submission]
    M --> N[M-of-N Verification]
    N --> O[SBT & Revenue Distribution]
    O --> P[Community Impact Measurement]

    P --> Q{Success Metrics Met?}
    Q -->|Yes| R[Reputation Enhancement]
    Q -->|No| S[Process Improvement]

    R --> T[Cross-Community Profile View]
    S --> U[Parameter Adjustment]
    T --> V[End - Ecosystem Growth]
    U --> V
```

### 3. Revenue Distribution Flow

```mermaid
graph TD
    A[Buyer pays an offer in an accepted currency] --> B[Marketplace escrow, delivery and claim window]
    B --> C[settleOrder after the window]
    C --> D[RevenueRouter.routeRevenue token, amount, projectId]

    D --> G[Investor cohorts first: investment currency only, each its share, capped by INVESTOR_SHARE_CAP_BPS]
    D --> R[The rest]
    R --> F[Positions: WORK_SHARE_BPS of the rest, by points]
    R --> E[Treasury: the remainder, and the work part when no position is registered]

    F --> I[Workers claimPosition by POSITION SBT points]
    G --> J[Investors claimInvestment by INVESTMENT SBT weight]
    E --> K[Safe withdrawTreasury, spent through governance]

    J --> L[Cohort ends at its return target]
```

### 4. Cross-Community Reputation Flow

> **Cross-community profile (implemented as a read model):** the indexer serves a wallet's reputation across communities (`GET /wallets/:address/reputation`, `GET /wallets/:address/sbts`) and the Manager shows it on the public profile page (`/profile/[address]`). On-chain SBTs and WORK tokens are readable from any community, but there is no on-chain aggregated score, no reputation porting and no starting-reputation transfer in the contracts.

```mermaid
graph TD
    A[Worker builds history in Community A] --> B[ValuableActionSBT tokens are publicly readable on-chain]
    B --> C[Worker joins Community B]
    C --> D[Anyone can verify the history in Community A]
    D --> E[Aggregated profile view in the indexer and Manager]
```
### 3. Governance-Elected Verifier Lifecycle

```mermaid
graph TD
    A[Community Creates Election] --> B[Candidates Apply for Verifier Role]
    B --> C[Community Members Vote on Candidates]

    C --> D[Elected Verifiers Receive VPT1155 Tokens]
    D --> E[Available for Juror Selection]
    E --> F[Selected for Engagements Panel]

    F --> G[Review Evidence & Vote]
    G --> H[Claim Resolution]
    H --> I[Governance Reviews Fraud Reports]

    I --> J{Verifier Conduct Acceptable?}
    J -->|Yes| K[Continue Service]
    J -->|No| L[Community Can Revoke/Replace]

    K --> E
    L --> M[Election for Replacement]
    M --> B
```

## 📊 Data Architecture

### On-Chain State Management

#### Governance State

```solidity
// Proposal tracking
mapping(uint256 => ProposalCore) proposals;
mapping(uint256 => uint8) numOptions;           // Multi-choice configuration
mapping(uint256 => ProposalVote) proposalVotes; // Vote tallying

// Voting power snapshots
mapping(address => Checkpoint[]) checkpoints;   // Historical voting power
mapping(uint256 => uint256) totalSupplyHistory; // Token supply snapshots
```

#### Verification State

```solidity
// Engagement lifecycle
mapping(uint256 => Engagement) engagements;     // All submitted engagements
mapping(uint256 => Appeal) appeals;             // Appeal tracking
mapping(address => mapping(uint256 => uint64)) workerCooldowns; // Rate limiting

// Verifier management
mapping(address => Verifier) verifiers;         // Verifier profiles
address[] activeVerifiers;                      // Selection pool
mapping(uint256 => JurorSelection) selections;  // Panel assignments
```

#### Economic State

```solidity
// Tokens
//   USDC: the one payment token of the store, held in the Marketplace escrow until settlement
//   MembershipTokenERC20Votes: ERC20Votes governance power (holdings cap from ParamController)
//   ValuableActionSBT: typed soulbound tokens (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT)

// RevenueRouter: pull-based accounting (one router per community)
mapping(address => uint256) _treasuryAccrual;                          // treasury share per token
mapping(address => uint256) _positionsIndex;                           // accrued per position point, per token
mapping(uint256 => uint32)  positionPoints;                            // POSITION tokenId => points
mapping(uint256 => mapping(address => uint256)) positionIndexPaid;     // tokenId => token => index snapshot
mapping(uint256 => mapping(address => uint256)) positionOwed;          // settled, unclaimed amount
mapping(uint256 => mapping(address => uint256)) cohortIndex;           // cohortId => token => index
mapping(uint256 => mapping(address => uint256)) cohortIndexPaid;       // INVESTMENT tokenId => token => index snapshot

// CohortRegistry
mapping(uint256 => Cohort) cohorts;                                    // terms, invested and recovered totals
mapping(uint256 => uint256) investmentByToken;                         // INVESTMENT tokenId => amount (claim weight)
```

Cross-community reputation is not stored on-chain: each community keeps its own registry and tokens, and cross-community views are an indexer and Manager read model (the wallet reputation route and the public profile page).

## 🏗️ Advanced Economic Architecture

### **Cohort-Based Revenue Distribution Engine**

The RevenueRouter is deterministic, **pull-based** accounting. A sale routes a token amount and the offer's `projectId` through the policy read from ParamController (`getRevenuePolicy(communityId)` returns `investorShareCapBps` and `workShareBps`). Nothing is pushed to workers or investors: the router advances accrual indices and each holder claims. Investor returns are recovery from sales up to a return target, not a guaranteed yield.

```solidity
// contracts/modules/RevenueRouter.sol (abridged)
function routeRevenue(address token, uint256 amount, uint256 projectId) external restricted;

// 1. investors first, only when token == investmentToken (immutable):
//    each collecting cohort (general, or of projectId) takes its share of the sale,
//    capped at what it may be paid now; the cap per sale is investorShareCapBps
// 2. the rest: workShareBps to positions by points, the remainder to the treasury;
//    with no registered positions (or a suspended one) the work part goes to the treasury
```

- Sales in a currency other than the investment currency pay no cohort; there is no swap. Policy defaults and keys are listed in the [ParamController reference](./contracts/ParamController.md).
- The community spends treasury accrual through `withdrawTreasury`, callable only by the community treasury (the Safe). That function can only draw on `treasuryAccrual(token)`, so it never touches worker or investor entitlements.
- When a cohort reaches its return target it ends, and its share goes back to work and treasury.

See the [RevenueRouter reference](./contracts/RevenueRouter.md) and the [Cohort-Based Investment Guide](./guides/Cohort-Based-Investment-Guide.md).

### **Treasury: Safe and TreasuryAdapter**

The treasury is a Safe whose owner is the community Timelock once governance is in charge. It replaces the earlier dynamic treasury-share controller: there is no runway estimate, burn-rate average or scheduled change of the treasury share on-chain. The treasury receives what investors and positions do not take; the split is the `workShareBps` policy value, changed by governance like any other parameter.

- **`TreasuryAdapter`** holds static policy (allowed tokens, destinations and registered calls, optional per-token `capBps`) and builds Safe-ready payloads. It never holds funds and its builders are `view`.
- **`TreasuryPolicyGuard`** is the Safe transaction and module guard that enforces the policy at execution time; the adapter's `validateSpend` is advisory.
- Spend limits are optional and off by default. There is no weekly payment limit.
- **Emergency controls** are the guard's pause (guardian or admin) and the announce-then-execute admin operations; see [Safe Treasury](./guides/Safe-Treasury.md) and the [Treasury Emergency Runbook](./guides/Treasury-Emergency-Runbook.md).

### **Merit-Based Governance Token Architecture**

Pure governance token minted when an engagement is approved (`Engagements` calls `mint`, an AccessManager-gated function). If the holdings cap would be exceeded, the reward is skipped (`MembershipRewardSkipped`) and the engagement still resolves. One token is one vote; there is no SBT weighting.

```solidity
// contracts/tokens/MembershipTokenERC20Votes.sol (abridged)
uint256 public constant MAX_SUPPLY = 100_000_000 ether;

function mint(address to, uint256 amount, string calldata reason) external restricted;
function emergencyBurn(address from, uint256 amount) external restricted;

// Holdings cap (ParamController keys MAX_VOTING_SHARE_BPS, default 3333 = 33%; CAP_MIN_MEMBERS, default 4)
error HoldingCapExceeded(address holder, uint256 balance, uint256 maxAllowed);
```

**Holdings cap.** A mint or transfer that would leave a holder above the cap (33% of total supply by default) reverts with `HoldingCapExceeded`. The cap limits *holdings only*: delegation is a legitimate, revocable choice and delegated power counts in full at vote time. It applies only once the community has the minimum number of members (default 4, balances of at least 1 token), and passive overshoot (burns, supply changes) is tolerated. Sybil resistance is only what the member-credential gate provides.

**Quorum.** `ShiftGovernor` uses a 51% quorum of the total voting supply at the snapshot, measured by power that took part (For + Abstain; Against does not count toward quorum). Existing communities change it with the Governor's own `updateQuorumNumerator` through a proposal.

### **Cross-Community Reputation Architecture**

> **Cross-community profile (implemented as a read model):** each community deploys its own `ValuableActionSBT`, so tokens are readable from any community. The aggregated view is a read model in the indexer and Manager (`/wallets/:address/reputation`, `/profile/[address]`); there is no on-chain network score, no `portReputationToNewCommunity` and no `CrossCommunityProfile` in the contracts.

### Event-Driven Architecture

#### Governance Events

```solidity
// OpenZeppelin Governor (binary proposals)
event ProposalCreated(uint256 proposalId, address proposer, address[] targets, uint256[] values,
                      string[] signatures, bytes[] calldatas, uint256 voteStart, uint256 voteEnd, string description);
event VoteCast(address indexed voter, uint256 proposalId, uint8 support, uint256 weight, string reason);
event VoteCastWithParams(address indexed voter, uint256 proposalId, uint8 support, uint256 weight, string reason, bytes params);
event ProposalExecuted(uint256 proposalId);

// ShiftGovernor (multi-choice), contracts/core/ShiftGovernor.sol
event MultiChoiceProposalCreated(uint256 indexed proposalId, address indexed proposer, uint8 numOptions, string description);
event MultiChoiceOptionsCommitted(uint256 indexed proposalId, bytes32 indexed optionsHash,
                                  address[][] targets, uint256[][] values, bytes[][] calldatas);
event MultiChoiceVoteCast(uint256 indexed proposalId, address indexed voter, uint256[] weights, uint256 totalWeight, string reason);
event MultiChoiceWinnerSelected(uint256 indexed proposalId, uint256 winnerIndex, uint256 winnerWeight);
```

#### Verification Events

```solidity
// contracts/modules/Engagements.sol
event EngagementSubmitted(uint256 indexed engagementId, uint256 indexed typeId, address indexed participant, string evidenceCID);
event JuryRequested(uint256 indexed engagementId, uint256 indexed appealId, uint256 indexed requestId, address randomness, uint256 price);
event JurorsAssigned(uint256 indexed engagementId, address[] jurors);
event AppealJurorsAssigned(uint256 indexed appealId, uint256 indexed engagementId, address[] jurors);
event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
event EngagementResolved(uint256 indexed engagementId, Types.EngagementStatus status, uint32 finalApprovals, uint32 finalRejections);
event AppealSubmitted(uint256 indexed appealId, uint256 indexed engagementId, address indexed appellant, string reason);
// contracts/modules/JuryRandomness.sol
event NumberReceived(uint256 indexed requestId, uint256 indexed selectionId, uint256 number);
event AssignmentFailed(uint256 indexed requestId, uint256 indexed selectionId);
// contracts/modules/VerifierManager.sol
event JurorsSelected(uint256 indexed engagementId, uint256 indexed communityId, address[] jurors, uint256[] powers, uint256 seed, bool weighted);
event FraudReported(uint256 indexed engagementId, uint256 indexed communityId, address[] offenders, string evidenceCID);
```

There is no `ReputationUpdated` event: verifier reputation is not tracked on-chain (see the planned items under the ValuableAction Registry).

#### Verifier Election Events

```solidity
// contracts/modules/VerifierElection.sol
event ElectionCreated(uint256 indexed communityId, uint256 indexed electionId, uint8 seats, uint64 applyEnd,
                      uint64 voteEnd, uint256 snapshot, string metadataCID);
event CandidateApplied(uint256 indexed communityId, uint256 indexed electionId, address indexed candidate, string platformCID);
event ElectionVoteCast(uint256 indexed communityId, uint256 indexed electionId, address indexed voter, address candidate, uint256 weight);
event ElectionFinalized(uint256 indexed communityId, uint256 indexed electionId, address[] winners);
event VerifierAdded(uint256 indexed communityId, address indexed verifier, uint256 power, string reasonCID);
event VerifierRemoved(uint256 indexed communityId, address indexed verifier, uint256 powerBurned, string reasonCID);
event VerifiersBanned(uint256 indexed communityId, address[] offenders, string reasonCID);
```


## 🔐 Security Architecture

### Multi-Layer Security Model

#### Layer 1: Smart Contract Security

- **Access Control**: Role-based permissions with governance oversight
- **Input Validation**: Comprehensive parameter checking and bounds validation
- **Reentrancy Protection**: Consistent use of checks-effects-interactions pattern
- **Integer Safety**: Solidity 0.8+ overflow protection and SafeMath patterns

#### Layer 2: Democratic Security

- **Governance Elections**: Community-controlled verifier selection through VPT1155 tokens
- **Fraud Reporting**: Minority-vote jurors are reported through `FraudReported` events that governance can act on; there is no on-chain accuracy score
- **Community Accountability**: Democratic removal of underperforming or malicious verifiers
- **Elections**: Governance can open a new election at any time to renew the roster

#### Layer 3: Governance Security

- **Timelock Protection**: Mandatory delays for critical system changes
- **Safe Treasury Guard**: The treasury is a Safe whose owner is the Timelock, guarded by `TreasuryPolicyGuard`
- **Emergency Pause**: Governance-controlled circuit breakers for crisis response
- **Upgrade by Replacement**: A module is upgraded by deploying a new one and updating its address in the registry through governance

#### Layer 4: Operational Security

- **Monitoring & Alerting**: Real-time tracking of system health and anomalies
- **Audit Trail**: Complete on-chain history of all operations and decisions
- **Recovery Procedures**: Defined processes for handling various failure scenarios
- **Bug Bounty Programs**: Community-driven security testing and improvement

##### D-1 Control: Escrow Integrity Monitoring

- **Objective**: Detect any shortfall between the USDC the Marketplace holds and the orders it owes. Every open order (escrowed, delivered or claimed) must be covered by the escrow; settled and refunded orders have left it.
- **Signal**: `USDC.balanceOf(Marketplace)` against the sum of the amounts of open orders.
- **Thresholds**:
    - Healthy: balance `>=` open orders
    - Critical: balance `<` open orders
- **Runbook**: `docs/EN/guides/security-runbook-d1.md`

##### D-2 Control: Engagement/Claim Anomaly Monitoring

- **Objective**: Detect liveness drift, failures of the verifier process or signs of manipulation in engagement outcomes.
- **Signals**:
    - stale pending engagements (`pending > verifyWindow + grace`)
    - outcome distribution anomalies (approval/rejection skew)
    - latency spikes against the recent baseline
- **Thresholds**:
    - Immediate alert on stale pending engagements
    - Warning when the skew of decided outcomes leaves the expected operating band
- **Owner**: Verification Operations (primary), Security Lead (escalation)
- **Runbook**: `docs/EN/guides/security-runbook-d2.md`
- **Utility**: `scripts/check-claim-status.ts`

##### Security Hardening Deltas (Security Fixes)

- Housing reservation paths enforce explicit reentrancy protection and bounded reservation windows (the earlier stake/unstake flows no longer exist).
- Engagement lifecycle paths include deterministic terminal resolution under expiration and selection failures.
- Verifier selection uses stronger entropy derivation to reduce timing-based manipulation opportunities.
- Marketplace settlement paths preserve non-trapping behavior when routing token support is unavailable: a purchase is refused when the router cannot route USDC, so no escrow is created that cannot be paid out later.

### Attack Vector Analysis & Mitigation

#### Governance Attacks

- **Flash Loan Governance**: Mitigated by voting power snapshots and timelock delays
- **Proposal Spam**: Mitigated by the Governor's configurable proposal threshold (0 by default) and the drafting and review stage in DraftsManager
- **Vote Concentration**: Limited by the holdings cap on the membership token (33% by default); delegation is voluntary and revocable and counts in full

#### Verification Attacks

- **Sybil Attacks**: Prevented by governance elections and community verification of candidates
- **Collusion**: Detected through voting pattern analysis and community oversight
- **Evidence Manipulation**: Mitigated by IPFS content addressing and cryptographic proofs
- **Verifier Capture**: Prevented by regular elections and democratic accountability mechanisms

#### Economic Attacks

- **Drainage Attacks**: Prevented by controlled fund flows and governance oversight
- **Oracle Manipulation**: Reduced dependency on external price feeds
- **MEV Extraction**: Minimized through batch operations and fair ordering

## 🚀 Scalability & Performance

### Layer 2 Optimization

#### Gas Efficiency Strategies

- **Batch Operations**: Group related transactions to reduce per-operation costs
- **State Optimization**: Efficient storage patterns and data packing techniques
- **Event-Driven Updates**: Use events for off-chain indexing instead of expensive storage reads
- **Lazy Computation**: Defer expensive calculations until actually needed

#### Base Network Advantages

- **Low Transaction Costs**: $0.01 vs $20-100 on Ethereum mainnet
- **Fast Confirmations**: a block every 0.2 seconds, against 12 seconds on Ethereum
- **EVM Compatibility**: Full Ethereum tooling and developer experience
- **Coinbase Integration**: Native fiat on-ramps and enterprise partnerships

### Performance Characteristics

#### Throughput Metrics

- **Governance**: 1000+ votes per proposal without performance degradation
- **Verification**: 100+ concurrent engagements with automated juror selection
- **Token Operations**: Standard ERC-20/ERC-721 performance characteristics

#### Latency Targets

- **Vote Casting**: <5 second confirmation times
- **Engagement Submission**: confirmed in one transaction; the jury is assigned in a later one, when its random number arrives
- **SBT Issuance**: Issued in the same transaction that resolves the engagement

## 🔮 Future Architecture Evolution

### Possible Future Directions (concepts, not tracked)

#### Cross-Chain Expansion

- **Multi-Network Deployment**: Ethereum, Polygon, Arbitrum support
- **State Synchronization**: Cross-chain reputation and governance coordination
- **Bridge Integration**: Seamless asset movement between networks

#### Advanced Features

- **Zero-Knowledge Privacy**: Private voting with public verifiability
- **AI-Assisted Verification**: Machine learning augmented evidence review
- **Dynamic Parameters**: Automated system tuning based on performance metrics

#### Scalability Improvements

- **State Channels**: Off-chain computation with on-chain settlement
- **Rollup Integration**: Native Layer 3 deployment for specialized use cases
- **Sharding Support**: Horizontal scaling for massive community deployment

## 🔗 Integration Patterns & Ecosystem Architecture

> **Concept, not implemented.** What follows describes possible directions, not deployed contracts. No external integration (identity, arbitration, DeFi protocols, asset tokenization, bridges) is part of the current contracts, and no yield or return flow is implemented or guaranteed. The store is paid in plain USDC and the treasury is a Safe, so no yield-bearing treasury adapter exists in the protocol.

- **Cross-community coordination**: see the multi-community architecture section above; each community keeps its own suite and shared views would be read-only (implemented as the public profile view).
- **Commerce dispute arbitration**: `CommerceDisputes` implements the ERC-792 (`IArbitrableV2`) interface with the ERC-1497 evidence hook. The community configures an external arbitrator address (`setArbitrator(address, extraData)`) in a provider-neutral way; there is no internal commerce jury. Without an arbitrator no order can be claimed and the store says so before the purchase. If the arbitrator does not rule within 90 days, governance can finalize the dispute. See [CommerceDisputes](./contracts/CommerceDisputes.md).
- **Work offer arbitration**: `WorkOffers` uses the same interfaces and its own arbitrator address. Without one, no offer can be published. If the arbitrator does not rule within its limit, the jury's decision stands. See [WorkOffers](./contracts/WorkOffers.md).
- **Identity and Sybil resistance**: the current gate is the Community Member credential (`CredentialManager` and `MembershipInvites`). Any external proof of humanity would be a future integration.
- **Treasury**: the treasury is a Safe; any interaction with external protocols requires a governance proposal and must satisfy the `TreasuryAdapter` / `TreasuryPolicyGuard` allowlists. See [Safe Treasury](./guides/Safe-Treasury.md).
- **Roadmap items**: multi-network deployment, federated governance and AI-assisted features are directions, not commitments, and carry no dates here.

## 🚀 Deployment Infrastructure

Deployment runs in stages through scripts and the Manager wizard (`PRECHECKS -> PROVISION_TREASURY_SAFE -> DEPLOY_STACK -> CONFIGURE_ACCESS_PERMISSIONS -> FINALIZE_AUTHORITY_MODE -> VERIFY_DEPLOYMENT`, see `apps/web/lib/deploy/types.ts`), with addresses saved to `deployments/{network}.json`. See the roadmap section below and the [Deployment](./guides/) guides for the current steps and commands.

## 🔧 Technical Implementation Details

### Smart Contract Specifications

#### **Core Contracts**

**CommunityRegistry**

```solidity
// contracts/modules/CommunityRegistry.sol (abridged)
struct Community {
    string name;
    string description;
    string metadataURI;
    bool active;
    uint256 createdAt;

    // Module addresses: accessManager, membershipToken, governor, timelock,
    // countingMultiChoice, requestHub, draftsManager, engagementsManager,
    // valuableActionRegistry, verifierPowerToken, verifierElection, verifierManager,
    // valuableActionSBT, positionManager, credentialManager, cohortRegistry,
    // investmentCohortManager, revenueRouter, treasuryVault (Safe), treasuryAdapter,
    // paramController, commerceDisputes, marketplace, storeCatalog, sbtPermissions,
    // positionSanctions, housingManager, projectFactory

    // Parent link (0 for a root community)
    uint256 parentCommunityId;
}

function registerCommunity(...) external returns (uint256 communityId);
function bootstrapCommunity(...) external returns (uint256 communityId);
function setModuleAddress(uint256 communityId, bytes32 moduleKey, address moduleAddress) external;
function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external;
function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory);
```

Governance timing, revenue policy and eligibility settings live in ParamController, not in the registry struct.

### Network-Specific Gas Optimization

**Base Mainnet (Production):**
```typescript
{
  maxFeePerGas: ethers.parseUnits("0.05", "gwei"),        // 0.05 gwei
  maxPriorityFeePerGas: ethers.parseUnits("0.01", "gwei") // 0.01 gwei
}
// Expected cost: ~$10 for complete deployment (0.004 ETH)
```

**Base Sepolia (Testnet):**
```typescript
{
  maxFeePerGas: ethers.parseUnits("2", "gwei"),          // 2 gwei
  maxPriorityFeePerGas: ethers.parseUnits("1", "gwei")  // 1 gwei
}
// Actual cost: ~$0.19 per deployment (verified)
```

## 🚀 Implementation Roadmap & Technical Evolution

### **Phase 1: MVP Foundation (✅ COMPLETED - December 2025)**

**Goal:** Prove core governance and verification with production-ready infrastructure

**Technical Deliverables:**

- ✅ ShiftGovernor with multi-choice voting (completed)
- ✅ Engagements + ValuableActionRegistry + VPS System (completed)
- ✅ ValuableActionSBT with WorkerPoints EMA tracking (completed)
- ✅ USDC store with on-chain stock, delivery positions and order claims (completed)
- ✅ API-based deployment system with JSON address management (completed)
- ✅ Complete contract suite deployed to Base Sepolia (completed)
- ✅ RevenueRouter with cohort-based distribution (completed)
- ✅ Automated deployment address saving/loading (completed)
- ✅ Base mainnet optimization (0.05 gwei gas settings) (completed)

**Architecture Focus:**

- API-based community creation (avoiding blockchain size limits)
- Automated address management via deployments/{network}.json files
- Canonical deployment pipeline for new communities:
    1) `deploy-shared-infra.ts` (if missing)
    2) `deploy-community-stack.ts`
    3) `post-deploy-role-wiring.ts`
    4) `verify-community-deployment.ts` (accepts both Admin-managed and Governance-managed communities)
    5) optional later handoff: `handoff-community-governance.ts` (mints founder power, then hands off)
- Authority after wiring depends on `INITIAL_MEMBERSHIP_TOKENS`: unset/0 keeps the community Admin-managed (deployer keeps AccessManager admin, no handoff); a positive amount mints the founder first and then hands off to governance. `HANDOFF_TO_GOVERNANCE=true` without founder power fails early.
- Selector-level AccessManager role wiring for cross-contract restricted calls with least-privilege grants
- Mandatory VerifierPowerToken community initialization before any verifier power operations
- Core workflow validation: request → draft → proposal → execution → engagements → verification
- Production-ready deployment infrastructure for Base mainnet

### **Phase 2: Advanced Tokenomics and Coordination (shipped and in progress)**

**Goal:** Revenue, investor and treasury mechanics on top of the core, plus the coordination layer

**Shipped (merged contracts):**

- ✅ ParamController for governance parameter management
- ✅ RequestHub + DraftsManager community coordination layer
- ✅ CommunityRegistry with the per-community module inventory
- ✅ RevenueRouter pull-based accounting (investor cohorts first, then worker positions and treasury)
- ✅ CohortRegistry, InvestmentCohortManager (escrowed rounds, milestones, jury) and InvestorApproval
- ✅ Safe treasury path: TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper
- ✅ Community store: StoreCatalog, Marketplace, CommerceDisputes (claims, optional arbitrator), HousingManager, SBTPermissions, PositionSanctions, ProjectFactory registry
- ✅ WorkOffers: one-off work paid from escrow, verified by the engagement jury
- ✅ MembershipToken holdings cap (33% by default) and a 51% quorum

**Architecture Focus:**

- Static, governance-set revenue policy through ParamController (no arbitrary hardcoded splits)
- Community coordination infrastructure (discussion → collaborative drafts → governance)
- One-token-one-vote governance with a holdings cap (no SBT-weighted voting)

### **Phase 3: Network Effects (Month 8-15, planned)**

**Goal:** Cross-community reputation and federated governance

**Technical Deliverables (not built):**

- ✅ Cross-community reputation profile view in the indexer and Manager (read model)
- 🆕 Federation governance for multi-community decisions
- 🆕 Inter-community marketplace for resource trading
- ✅ Verifier rewards, accuracy reputation and sanctions without staking

**Architecture Focus:**

- Shared infrastructure deployment (reduce per-community costs)
- Network reputation effects (quality contributors attract better communities)
- Economic sovereignty (communities control their own parameters)

### **Phase 4: Ecosystem Maturity (Month 15+)**

**Goal:** Global community network with specialized hubs

**Technical Deliverables:**

- 🔧 Layer 2 optimization and multi-chain deployment
- 🔧 Advanced anti-gaming mechanisms and formal verification
- 🔧 Enterprise integration APIs and compliance tooling
- 🔧 Mobile-first user experience and progressive web app
- 🔧 AI-assisted community management and decision support

**Architecture Focus:**

- Global scalability (support 1000+ communities)
- Regulatory compliance (meet various jurisdictional requirements)
- Mainstream adoption (non-crypto community onboarding)

---

## 📋 Summary: Complete Vision Implementation

**Shift DeSoc Architecture** provides the infrastructure for **human liberation through collaborative abundance**:

### **Economic Democracy**

- **Transparent revenue policy**: pull-based accounting (investor cohorts first within a cap, then worker positions by points and treasury) with governance-set parameters instead of arbitrary splits
- **Investor recovery from revenue**: cohorts take a fixed share of sales until their return target and then end; this is not a guaranteed return and risk is total
- **Community sovereignty** through governance-controlled economic parameters and a Safe treasury

### **Merit-Based Coordination**

- **Token architecture**: one-token-one-vote MembershipToken (eligibility and governance power), typed ValuableActionSBTs (merit, roles, credentials, positions, investments) and USDC as the one payment token of the store
- **Cross-community reputation** is an aggregated profile view (indexer read model plus Manager page); SBTs are already readable from any community
- **Verification** through democratic elections and community accountability
- **Anti-plutocracy mechanisms**: a holdings cap on the governance token (33% by default)

### **Post-Scarcity Community Networks**

- **Resource-based economics** where communities meet member needs through coordination not competition
- **Specialization and trade** between communities is a forward-looking goal
- **Credentials** are issued per community and publicly verifiable
- **Democratic infrastructure** that scales from local cooperatives to global federation networks

**The Result**: Communities that demonstrate how **technology enables abundance through cooperation**, proving that a better world is not only possible but inevitable once we have the tools to build it.

_This is not just a governance platform - it's infrastructure for the transition from scarcity-based employment to abundance-based contribution._

**Engagements Contract**

```solidity
// contracts/modules/Engagements.sol (abridged)
function submit(uint256 typeId, string calldata evidenceCID) external payable returns (uint256 engagementId);
function juryPrice(uint256 typeId, uint256 gasPrice) external view returns (uint256);  // what submitting or appealing costs
function assignJury(uint256 selectionId, uint256 number) external;      // JuryRandomness only, when the number arrives
function verify(uint256 engagementId, bool approve) external;          // assigned jurors only
function resolveExpired(uint256 engagementId) external;
function submitAppeal(uint256 engagementId, string calldata reason) external payable returns (uint256 appealId);
function voteAppeal(uint256 appealId, bool approve) external;
function resolveExpiredAppeal(uint256 appealId) external;             // anyone: past its deadline, or 7 days after submission if no panel was assigned
```

#### **Governance-Elected Verification System**

**Verifier roster and elections (`VerifierElection`)**

```solidity
function createElection(...) external;                                  // seats, apply/vote windows, term
function applyAsCandidate(uint256 electionId, string calldata platformCID) external;
function vote(uint256 electionId, address candidate) external;
function finalize(uint256 electionId) external;                         // mints verifier power to the winners
function setVerifierSet(...) / addVerifier(...) / removeVerifier(...) / adjustVerifierPower(...)   // authority path
function banVerifiers(...) / unbanVerifier(...)                         // authority path
```

**Jury draw (`VerifierManager` and `JuryRandomness`)**

Engagements fixes the candidates and pays for a random number when the work or the appeal is submitted. Chainlink VRF delivers the number, and the jury is drawn and assigned. See [JuryRandomness](./contracts/JuryRandomness.md).

```solidity
// VerifierManager, called by Engagements
function freezeJury(uint256 selectionId, uint256 panelSize, address[] calldata excluded) external returns (uint256 candidates);
function drawJury(uint256 selectionId, uint256 seed) external returns (address[] memory selectedJurors);  // uniform or power-weighted
// JuryRandomness
function request(uint256 selectionId, uint256 callbackGas) external payable returns (uint256 requestId);  // Engagements only
function finishAssignment(uint256 requestId) external;   // anyone, when the number arrived and the jury was not assigned
// VerifierManager
function reportFraud(...) external;            // emits FraudReported; no on-chain penalty or reputation score
```

### Layer 2 Deployment Architecture

**Base L2 Optimization**

- Transaction costs: <$0.01 per operation
- Block time: 0.2 seconds
- EVM compatibility: Full Ethereum tooling support
- Sequencer reliability: Coinbase infrastructure

**Gas Optimization Patterns**

```solidity
// Batch operations to minimize transaction costs
function batchVote(uint256[] calldata claimIds, bool[] calldata votes) external;

// Efficient storage patterns
struct PackedVote {
    uint64 timestamp;
    uint32 weight;
    bool approved;
    // Total: 12 bytes vs 3 storage slots
}

// Event-driven architecture for off-chain indexing
event EngagementSubmitted(uint256 indexed engagementId, uint256 indexed typeId, address indexed participant, string evidenceCID);
event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
```

### Security Implementation

**Multi-Layer Security Model**

1. **Smart Contract Security**
   - OpenZeppelin base contracts (Governor, Timelock, ERC implementations)
   - Comprehensive test coverage (95%+ achieved)
   - Professional security audits (planned pre-mainnet)
   - Gradual deployment strategy (testnet → limited → full)

2. **Democratic Security**

   - Verifier roster managed through `VerifierElection` and non-transferable `VerifierPowerToken1155` power; no staking or bonding.
   - Panels are drawn uniformly or proportionally to verifier power (a community setting). There is no on-chain accuracy score: a wrong or minority vote only produces a `FraudReported` event that governance may act on (for example by banning a verifier).

3. **Governance Security**

   - The community Timelock enforces the execution delay (`getMinDelay()`); the Governor keeps no delay of its own.
   - In `Governance-managed` communities the Timelock holds the AccessManager admin role and is the only owner of the treasury Safe.
   - Emergency controls for the treasury are the guard pause (guardian or admin) and announce-then-execute admin operations on the Safe; see [Safe Treasury](./guides/Safe-Treasury.md).

This architecture provides a robust foundation for democratic community governance while maintaining the flexibility to evolve with user needs and technological advances. The modular design ensures that individual components can be upgraded or replaced without disrupting the broader system, while the comprehensive security model protects against both technical and economic attacks.

The combination of proven blockchain infrastructure, innovative governance mechanisms, and sustainable economic models creates a platform capable of supporting communities ranging from small DAOs to large enterprise organizations, all while maintaining transparency, accountability, and democratic participation.
