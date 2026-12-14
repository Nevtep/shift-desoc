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
- **Manager deploy state contract (Jul 2026)**: Staging deployments execute `PRECHECKS -> DEPLOY_STACK -> CONFIGURE_ACCESS_PERMISSIONS -> FINALIZE_AUTHORITY_MODE -> VERIFY_DEPLOYMENT`; completion is blocked unless the selected authority mode and verification checks both pass.
    - `DEPLOY_STACK`: bytecode deployment only through layer factories.
    - `CONFIGURE_ACCESS_PERMISSIONS`: registry + policy + module wiring + runtime role grants.
    - `FINALIZE_AUTHORITY_MODE`: either hand admin rights to Timelock (`Governance-managed`) or leave the deployer in place as acting admin (`Admin-managed`).
- **Achieved milestones**:
    - **Q3 2025**: Alpha contract suite and research completed; staging deployment to Base Sepolia.
    - **Q4 2025**: Marketing site live and basic admin tool shipped.
- **Upcoming milestones**:
    - **Q1 2026**: MVP on Base mainnet with contract infrastructure deployed, admin web tool in place, and Shift community formed to steer app development through Q2–Q3 2026.
    - **Q4 2026**: Integrate first early adopters and expand app workstreams guided by the Shift community.

**Contract suite (libraries/interfaces excluded):**
- **Core Infrastructure**: CommunityRegistry, ParamController, BootstrapCoordinator, ShiftAccessManager
- **Governance**: ShiftGovernor (native multi-choice counting), TimelockController, MembershipTokenERC20Votes
- **Verification & Reputation**: VerifierPowerToken1155, VerifierElection, VerifierManager, ValuableActionRegistry, Engagements, ValuableActionSBT, CredentialManager, MembershipInvites, PositionManager
- **Economic Layer**: CommunityToken (reserve-only, always 1:1 backed), CohortRegistry, RevenueRouter, TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper, InvestmentCohortManager
- **Commerce & Coordination Modules**: RequestHub, DraftsManager, CommerceDisputes, Marketplace, HousingManager, ProjectFactory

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

**Projects and investment.** A project is registered in `ProjectFactory` (a registry, optionally linked to a cohort and a goal). Fundraising goes through cohorts: investors pay USDC straight to the community Safe (or into staged-release escrow), receive an INVESTMENT SBT and recover capital from the revenue waterfall. Milestone-based staged release is implemented in `InvestmentCohortManager`. See the cohort section below.

## **CohortRegistry: Investment Cohort Management**

The CohortRegistry (one per community) tracks investment cohorts with immutable terms and a **recovery target**. The target is not a guaranteed return: investment risk is total, and capital is recovered only from revenue as sales happen. Investors cannot withdraw; the community spends invested capital through the Safe treasury.

```solidity
// contracts/modules/CohortRegistry.sol (abridged)
struct Cohort {
    uint256 id;
    uint256 communityId;
    uint16 targetRoiBps;     // recovery target in bps of invested capital, e.g. 15000 = 150% (not a guarantee)
    uint64 createdAt;
    uint64 startAt;          // optional; stored, not enforced on entry
    uint64 endAt;            // optional expiry (0 = none); enforced on entry
    uint32 priorityWeight;   // > 0
    uint256 investedTotal;   // total invested in this cohort
    uint256 recoveredTotal;  // total revenue paid to this cohort
    bool active;             // deactivated automatically once recoveredTotal reaches the target
    bytes32 termsHash;       // immutable hash of the cohort terms (the plain risk statement)
}

function createCohort(uint16 targetRoiBps, uint32 priorityWeight, bytes32 termsHash,
                      uint64 startAt, uint64 endAt, bool active) external restricted returns (uint256 cohortId);
function addInvestment(uint256 cohortId, address investor, uint256 amount, uint256 tokenId) external restricted;
function markRecovered(uint256 cohortId, uint256 amount) external restricted;   // RevenueRouter only
function getActiveCohorts() external view returns (uint256[] memory);          // no community argument
function getUnrecoveredAmount(uint256 cohortId) external view returns (uint256);
```

Calls are gated by AccessManager roles, not by a stored `timelock` address: the RevenueRouter holds the revenue role (`markRecovered`) and the investment manager holds the recorder role (`addInvestment`). Creating a cohort needs the authority path (a governance proposal, or the admin in `Admin-managed` mode). Revenue is split between active cohorts in proportion to their **unrecovered** amount (multiplied by `priorityWeight` when the community uses the weighted scheme), and a cohort never receives more than its unrecovered amount. Investors claim their share from the RevenueRouter (`claimInvestment`).

Details: [CohortRegistry](./contracts/CohortRegistry.md), [InvestmentCohortManager](./contracts/InvestmentCohortManager.md), [Cohort-Based Investment Guide](./guides/Cohort-Based-Investment-Guide.md).

### **Investor Entry and the INVESTMENT SBT**

Investors enter through `InvestmentCohortManager`, never by minting an SBT directly:

- **`invest(cohortId, amount, acceptedTermsHash, metadata)`**: the investor pays USDC straight to the community Safe (`treasuryVault`), nothing is minted, and an INVESTMENT SBT is issued with `weight` equal to the amount. `acceptedTermsHash` must equal the cohort `termsHash`.
- **Staged release plans** (`createPlan`, `commit`, `closeCommitments`, `submitMilestone`, `voteMilestone`, `attest`, `finalizeMilestone`, `releaseTranche`, `enableRefund`, `claimRefund`): committed capital is held in escrow by the manager. The first tranche is released to the Safe when commitments close; every later tranche is released after its milestone is validated by investors, by a named attestor, or both. After a failed milestone or the plan deadline, governance can enable refunds of the unreleased balance. Released capital is never refundable.

```solidity
// ValuableActionRegistry (restricted; called by InvestmentCohortManager)
function issueInvestment(address to, uint256 cohortId, uint128 weight, bytes calldata metadata)
    external returns (uint256 tokenId);   // mints a TokenKind.INVESTMENT SBT
```

The INVESTMENT token is one of the five typed tokens of `ValuableActionSBT` (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT). See [Layers](./Layers.md#layer-4-economic-engine) for the full economic layer.
## **ValuableAction Registry: Community Value Definition Engine**

The ValuableAction Registry is the democratic system where communities define **what work is valuable** by creating specific Valuable Actions ("Acciones Valorables") that contributors can complete. Valuable Actions are **community-configured instruments** that define how verified contributions translate into governance power (MembershipTokens) and reputation (SBTs). Worker pay is not minted per action: it comes from POSITION points claimed through the RevenueRouter (see [CommunityToken and Worker Pay](#communitytoken-and-worker-pay)).

### **Core ValuableAction Structure**

```solidity
// contracts/libs/Types.sol (abridged; see the ValuableActionRegistry reference for every field)
struct ValuableAction {
    uint32 membershipTokenReward;   // MembershipToken minted on completion (must be > 0)
    ActionCategory category;        // High-level category
    bytes32 roleTypeId;             // Default position type (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // Default points for position assignments
    VerifierPolicy verifierPolicy;  // NONE | FIXED | ROLE_BASED | JURY | MULTISIG
    uint32 jurorsMin;               // M (minimum approvals, must be > 0)
    uint32 panelSize;               // N (total jurors, must be >= jurorsMin)
    uint32 verifyWindow;            // Time limit for the jury decision (must be > 0)
    uint32 cooldownPeriod;          // Minimum time between engagements of this type (must be > 0)
    uint32 maxConcurrent;           // Maximum active engagements per person
    bool revocable;                 // Can governance revoke the resulting SBT
    string evidenceSpecCID;         // IPFS: evidence requirements (must be non-empty)
    string titleTemplate;
    // ...plus the stored-but-inert fields listed below
}
```

**Stored but not enforced today.** These fields are validated or stored and emitted in events, but no contract reads them, so they have no on-chain effect: `communityTokenReward`, `investorSBTReward`, `verifierRewardWeight`, `slashVerifierBps` (only checked to be <= 10000), `evidenceTypes`, `proposalThreshold`, `automationRules`, `activationDelay` and `deprecationWarning`. The community token is always backed 1:1 by a stablecoin, so it is never a reward minted from nothing.

> **Planned (SHI-297, SHI-298, SHI-302):** verifying engagements as a paid valuable action, a verifier sanction without staking, and a cumulative verifier accuracy reputation. Today a wrong or minority vote only produces a `FraudReported` event that governance may act on by hand (for example `banVerifiers`).
>
> **Planned (SHI-306):** verifier terms, re-election and activation guards (the `activationDelay` and `deprecationWarning` fields belong to this work).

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
- **Term Limits**: Regular elections prevent entrenchment and ensure fresh perspectives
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

## **CommunityToken and Worker Pay**

Shift has no salary-period contract and no `CommunityVault`. The community currency (`CommunityToken`) is a reserve-only stablecoin wrapper, and worker pay is a pull-based pool inside the `RevenueRouter`. This replaces the earlier idea of periodic salary budgets with rollover, clawback and emergency freeze.

### **CommunityToken: Always Backed 1:1**

```solidity
// contracts/tokens/CommunityToken.sol (abridged)
contract CommunityToken is ERC20, AccessManaged, Pausable, ReentrancyGuard {
    IERC20 public immutable USDC;        // the backing stablecoin (USDC on Base)
    address public treasury;             // community Safe: receives the redemption fee

    function decimals() public view override returns (uint8);                  // equals the backing token's decimals
    function mint(uint256 usdcAmount) external returns (uint256 tokensAmount);  // deposit USDC, receive tokens 1:1
    function redeem(uint256 tokenAmount) external returns (uint256 usdcAmount); // burn, receive USDC minus the fee
    function mintTo(address to, uint256 amount) external restricted;            // the caller funds a 1:1 deposit
    function getBackingRatio() external view returns (uint256 ratio);          // bps, 10000 = 100%
}
```

- **Reserve-only.** The token holds only the reserve, so `USDC.balanceOf(token) >= totalSupply()`. There is no surplus pot, no salary budget and no staking. Every mint, including the restricted `mintTo`, is paid by a 1:1 deposit; the token can never be minted from nothing, for example as a reward.
- **Redemption.** `redeem` pays 1:1 minus the redemption fee (`FEE_ON_WITHDRAW` in ParamController, capped at 10%). The fee goes to `treasury`, which must be the community Safe.
- **Pause.** `pause()` stops `mint`, `redeem` and `mintTo`. It does not freeze transfers, so router payouts and Marketplace payments keep working.
- **Entry for outsiders.** A buyer can mint and pay an offer in one transaction with `Marketplace.purchaseWithBacking`.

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

The community treasury is a Safe, not a Shift contract (the replacement for the earlier `TreasuryController` idea). The Safe obtains USDC by redeeming the community tokens it receives from the router, and spends it through governance proposals executed by the Timelock. `TreasuryAdapter` holds the policy (token, destination and call allow-lists, optional per-transaction caps) and builds Safe-ready payloads; `TreasuryPolicyGuard` enforces the policy on the Safe at execution time. There is no on-chain runway, burn-rate or dynamic treasury share: the treasury share is the static `minTreasuryBps` policy value read by the router. See [Safe Treasury](./guides/Safe-Treasury.md) and [TreasuryAdapter](./contracts/TreasuryAdapter.md).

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

    R --> T[Planned - Cross-Community Profile View SHI-325]
    S --> U[Parameter Adjustment]
    T --> V[End - Ecosystem Growth]
    U --> V
```

### 3. Revenue Distribution Flow

```mermaid
graph TD
    A[Buyer pays an offer in community tokens] --> B[Marketplace escrow and 3-day dispute window]
    B --> C[settleOrder after the window]
    C --> D[RevenueRouter.routeRevenue]

    D --> E[Treasury base: minTreasuryBps accrues to the treasury]
    D --> F[Positions pool: minPositionsBps accrues to the position index]
    D --> G[Investor cohorts: the remainder, pro rata to unrecovered amount]
    G --> H[Spillover per policy: positions, treasury or split]

    F --> I[Workers claimPosition by POSITION SBT points]
    G --> J[Investors claimInvestment by INVESTMENT SBT weight]
    E --> K[Safe withdrawTreasury, spent through governance]

    J --> L[Cohort deactivates automatically at its recovery target]
```

### 4. Cross-Community Reputation Flow

> **Planned (SHI-325):** a cross-community reputation profile view. On-chain SBTs and WORK tokens are already readable from any community, but there is no aggregated cross-community score, no reputation porting and no starting-reputation transfer in the contracts. The planned work is an aggregated profile view in the indexer and Manager, not a protocol change.

```mermaid
graph TD
    A[Worker builds history in Community A] --> B[ValuableActionSBT tokens are publicly readable on-chain]
    B --> C[Worker joins Community B]
    C --> D[Anyone can verify the history in Community A]
    D --> E[Planned: aggregated profile view in the indexer and Manager]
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

    K --> N{Term Expires?}
    N -->|Yes| O[Re-election Process]
    N -->|No| E

    O --> B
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
//   CommunityToken: ERC20, always backed 1:1 by the stablecoin reserve it holds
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

Cross-community reputation is not stored on-chain: each community keeps its own registry and tokens, and cross-community views are a planned indexer and Manager feature (SHI-325).

## 🏗️ Advanced Economic Architecture

### **Cohort-Based Revenue Distribution Engine**

The RevenueRouter is a deterministic, **pull-based** waterfall. A sale routes a token amount through the policy read from ParamController (`getRevenuePolicy(communityId)` returns `minTreasuryBps`, `minPositionsBps`, `spilloverTarget` and the spillover split). Nothing is pushed to workers or investors: the router advances accrual indices and each holder claims. Investor returns are recovery of invested capital as sales happen, not a guaranteed yield.

```solidity
// contracts/modules/RevenueRouter.sol (abridged)
function routeRevenue(address token, uint256 amount) external restricted;
function routeRevenue(address token, uint256 amount, uint256 cohortTag) external restricted;

function _routeRevenue(address token, uint256 amount, uint256 cohortTag) internal {
    (uint16 minTreasuryBps, uint16 minPositionsBps, uint8 spilloverTarget, uint16 splitBps) =
        paramController.getRevenuePolicy(communityId);

    uint256 treasuryShare = amount * minTreasuryBps / 10_000;   // 1. treasury base
    uint256 positionsPool = amount * minPositionsBps / 10_000;  // 2. worker positions, by points
    uint256 remaining = amount - treasuryShare - positionsPool; // 3. everything else is the investor pool

    // positions: advance the per-point index (unallocated if no positions are registered yet)
    // cohorts: pro rata to unrecovered amount (x priorityWeight in the weighted scheme),
    //          optionally giving `cohortTag` first claim; each cohort is capped at its unrecovered amount
    // spillover (cohort overflow + unallocated positions) goes to positions, treasury or a split
}
```

- The investor share is **not** a configurable bps value: it is what remains after the treasury and positions minimums. Policy defaults and keys are listed in the [ParamController reference](./contracts/ParamController.md).
- The community spends treasury accrual through `withdrawTreasury`, callable only by the community treasury (the Safe). That function can only draw on `treasuryAccrual(token)`, so it never touches worker or investor entitlements.
- When a cohort reaches its recovery target, the registry deactivates it and later revenue flows to the remaining cohorts and spillover.

See the [RevenueRouter reference](./contracts/RevenueRouter.md) and the [Cohort-Based Investment Guide](./guides/Cohort-Based-Investment-Guide.md).

### **Treasury: Safe and TreasuryAdapter**

The treasury is a Safe whose owner is the community Timelock once governance is in charge. It replaces the earlier dynamic treasury-share controller: there is no runway estimate, burn-rate average or scheduled change of the treasury share on-chain. The treasury share is the static `minTreasuryBps` policy value, changed by governance like any other parameter.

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

> **Planned (SHI-325):** a cross-community reputation profile view. Each community deploys its own `ValuableActionSBT`, so tokens are readable from any community, but there is no on-chain network score, no `portReputationToNewCommunity` and no `CrossCommunityProfile` in the contracts. The planned feature is an aggregated read model in the indexer and Manager, not a protocol change.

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
event JurorsAssigned(uint256 indexed engagementId, address[] jurors);
event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
event EngagementResolved(uint256 indexed engagementId, Types.EngagementStatus status, uint32 finalApprovals, uint32 finalRejections);
event AppealSubmitted(uint256 indexed appealId, uint256 indexed engagementId, address indexed appellant, string reason);
// contracts/modules/VerifierManager.sol
event JurorsSelected(uint256 indexed engagementId, uint256 indexed communityId, address[] jurors, uint256[] powers, uint256 seed, bool weighted);
event FraudReported(uint256 indexed engagementId, uint256 indexed communityId, address[] offenders, string evidenceCID);
```

There is no `ReputationUpdated` event: verifier reputation is not tracked on-chain (see the planned items under the ValuableAction Registry).

#### Verifier Election Events

```solidity
// contracts/modules/VerifierElection.sol
event ElectionCreated(uint256 indexed communityId, uint256 indexed electionId, uint8 seats, uint64 applyEnd,
                      uint64 voteEnd, uint64 termDuration, uint256 snapshot, string metadataCID);
event CandidateApplied(uint256 indexed communityId, uint256 indexed electionId, address indexed candidate, string platformCID);
event ElectionVoteCast(uint256 indexed communityId, uint256 indexed electionId, address indexed voter, address candidate, uint256 weight);
event ElectionFinalized(uint256 indexed communityId, uint256 indexed electionId, address[] winners, uint64 termEnd);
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
- **Term Limits**: Regular re-elections ensure ongoing community trust and prevent entrenchment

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

##### D-1 Control: Backing-Ratio Integrity Monitoring

- **Objective**: Detect any temporary under-collateralization around governance-triggered mint/deposit operations.
- **Signal**: `USDC reserves in CommunityToken / CommunityToken totalSupply`.
- **Thresholds**:
    - Healthy: `>= 1.00`
    - Warning: `< 1.00`
    - Critical: `< 0.995` or warning persisting beyond 15 minutes
- **Owner**: Protocol Operations (primary), Security Lead (escalation)
- **Runbook**: `docs/EN/guides/security-runbook-d1.md`
- **Helper**: `scripts/check-balance.ts`

##### D-2 Control: Engagement/Claim Anomaly Monitoring

- **Objective**: Detect liveness drift, verifier-process failures, or manipulation indicators in engagement outcomes.
- **Signals**:
    - stale pending engagements (`pending > verifyWindow + grace`)
    - outcome distribution anomalies (approval/rejection skew)
    - latency spikes vs trailing baseline
- **Thresholds**:
    - Immediate alert on stale pending engagements
    - warning when decided-outcome skew exits expected operational band
- **Owner**: Verification Operations (primary), Security Lead (escalation)
- **Runbook**: `docs/EN/guides/security-runbook-d2.md`
- **Helper**: `scripts/check-claim-status.ts`

##### Security Hardening Deltas (Security Fixes)

- Housing reservation paths enforce explicit reentrancy protection and bounded reservation windows (the earlier stake/unstake flows no longer exist).
- Engagement lifecycle paths include deterministic terminal resolution under expiration and selection failures.
- Verifier selection uses stronger entropy derivation to reduce timing-based manipulation opportunities.
- Marketplace settlement paths preserve non-trapping behavior when routing token support is unavailable.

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
- **Fast Confirmations**: 2-second block times vs 15-second Ethereum blocks
- **EVM Compatibility**: Full Ethereum tooling and developer experience
- **Coinbase Integration**: Native fiat on-ramps and enterprise partnerships

### Performance Characteristics

#### Throughput Metrics

- **Governance**: 1000+ votes per proposal without performance degradation
- **Verification**: 100+ concurrent engagements with automated juror selection
- **Token Operations**: Standard ERC-20/ERC-721 performance characteristics

#### Latency Targets

- **Vote Casting**: <5 second confirmation times
- **Engagement Submission**: <10 second processing including juror selection
- **SBT Issuance**: Issued in the same transaction that resolves the engagement

## 🔮 Future Architecture Evolution

### Planned Enhancements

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

## 🔗 Partnership Patterns & Ecosystem Architecture

### **Community-to-Community Coordination**

#### **Federated Governance Model**

Communities can establish formal relationships for resource sharing and collective decision-making:

```solidity
contract CommunityFederation {
    struct FederationParams {
        uint256[] memberCommunities;        // Community IDs in federation
        uint16 consensusThreshold;          // % needed for federation decisions
        address federationTreasury;         // Shared resource pool
        mapping(uint256 => uint16) votingWeights; // Per-community federation power
    }

    function proposeFederationAction(
        uint256 federationId,
        address[] calldata targets,
        uint256[] calldata values,
        bytes[] calldata calldatas,
        string calldata description
    ) external returns (uint256 proposalId) {
        // Cross-community governance proposal
        // Requires consensus from member communities
    }

    function executeCrossCommunitySplit(
        uint256 federationId,
        uint256 amount,
        uint256[] calldata communityShares
    ) external {
        // Resource distribution across federated communities
        // Based on contribution metrics and federation agreements
    }
}
```

#### **Resource Sharing Networks**

Communities specialize and trade expertise, goods, and services:

```solidity
contract InterCommunityMarketplace {
    struct ResourceListing {
        uint256 sourceCommunityId;         // Community offering resource
        string resourceType;               // "expertise", "goods", "services"
        uint256 priceInCommunityToken;     // Cost in local community token
        bytes32 qualityHash;               // IPFS hash of quality credentials
        uint256 availableQuantity;         // Amount available for trade
        uint64 expirationTime;             // Listing deadline
    }

    function createResourceListing(ResourceListing calldata listing) external;
    function requestResource(uint256 listingId, uint256 quantity) external;
    function fulfillResourceRequest(uint256 requestId, bytes32 fulfillmentProof) external;

    // Cross-community reputation affects trade eligibility and pricing
    function getTradeMultiplier(address user, uint256 targetCommunityId)
        external view returns (uint256 trustMultiplier);
}
```

### **External Platform Partnerships**

#### **Traditional Platform Enhancement Opportunities**

Partnerships where existing platforms gain governance infrastructure while maintaining community sovereignty:

```solidity
contract DiscordGovernanceBridge {
    mapping(uint256 => string) communityDiscordGuilds;     // Community → Discord server
    mapping(bytes32 => uint256) discordProposalMapping;    // Discord thread → Proposal ID

    function linkDiscordProposal(
        uint256 proposalId,
        string calldata discordThreadId,
        bytes calldata signature
    ) external {
        // Links on-chain governance to Discord discussion
        // Enables notification and result broadcasting
    }

    function broadcastResults(uint256 proposalId) external {
        // Posts governance results back to Discord
        // Maintains discussion continuity across platforms
    }
}

contract GitHubPartnership {
    mapping(uint256 => string) communityRepositories;      // Community → GitHub org/repo
    mapping(bytes32 => uint256) issueToActionType;         // GitHub issue → ActionType

    function createActionTypeFromIssue(
        uint256 communityId,
        string calldata issueUrl,
        ActionTypeParams calldata params
    ) external returns (uint256 actionTypeId) {
        // Convert GitHub issues into verifiable work types
        // Enables seamless developer onboarding
    }

    function submitEngagementFromPR(
        uint256 actionTypeId,
        string calldata pullRequestUrl,
        bytes32 evidenceHash
    ) external returns (uint256 engagementId) {
        // Submit work engagements directly from GitHub PR
        // Links code contribution to reputation system
    }
}
```

#### **DeFi Protocol Partnership Opportunities**

Communities using Shift can optionally access broader DeFi ecosystem through partner protocols:

```solidity
contract TreasuryDeFiAdapter {
    function investInYieldProtocol(
        address protocol,
        uint256 amount,
        uint256 minYield
    ) external onlyGovernance {
        // Community governance can deploy treasury funds
        // Into verified yield-generating protocols
    }

    function provideLiquidityToAMM(
        address pool,
        uint256 tokenAAmount,
        uint256 tokenBAmount
    ) external onlyGovernance returns (uint256 liquidityTokens) {
        // Enable communities to provide liquidity
        // Generate revenue from trading fees
    }

    function borrowAgainstTreasury(
        address lendingProtocol,
        uint256 collateralAmount,
        uint256 borrowAmount
    ) external onlyGovernance {
        // Emergency borrowing capability
        // Maintain operations during cash flow gaps
    }
}
```

#### **Decentralized Infrastructure Partnerships**

Optional integrations where partners gain access to Shift's governance infrastructure:

```solidity
contract DecentralizedInfrastructureAdapter {
    // Identity & Sybil Resistance
    IWorldID public worldID;                    // Privacy-preserving human verification
    IBrightID public brightID;                  // Social graph identity verification
    IProofOfHumanity public proofOfHumanity;   // Decentralized human registry
    IEAS public attestationService;             // Portable credential system

    // Dispute Resolution & Appeals
    IArbitratorV2 public arbitrator;            // Any ERC-792 style arbitrator (no provider is built in or recommended)
    IChainlinkFunctions public chainlinkOracle; // Real-world data verification

    // Property & Asset Tokenization
    IRealT public realTProtocol;                // Fractional real estate
    ILoftyAI public loftyPropertyManager;       // Automated property management
    IPropy public propyTitleService;            // Blockchain property records
    IRedSwan public redSwanCommercial;          // Commercial real estate tokenization

    function verifyHumanIdentity(address user) external returns (bool isHuman) {
        // Multi-protocol human verification for sybil resistance
        bool worldIDVerified = worldID.verifyProof(user, /* proof params */);
        bool brightIDVerified = brightID.isVerified(user);
        bool pohVerified = proofOfHumanity.isRegistered(user);

        return worldIDVerified || brightIDVerified || pohVerified;
    }

    function initiateDispute(
        uint256 claimId,
        bytes calldata extraData
    ) external payable returns (uint256 disputeId) {
        // Implemented for commerce disputes by CommerceDisputes (setArbitrator, ERC-792 / IArbitrableV2).
        // Appeal rounds live inside the external court; Shift builds none for commerce.
        return arbitrator.createDispute{value: msg.value}(2, extraData);
    }

    function tokenizeProperty(
        string calldata propertyAddress,
        uint256 totalValue,
        uint256 tokenSupply
    ) external returns (address tokenContract) {
        // Property tokenization for community land acquisition
        return realTProtocol.tokenizeProperty(
            propertyAddress,
            totalValue,
            tokenSupply,
            address(this) // Community treasury as initial owner
        );
    }

    function generateYield(uint256 amount, address protocol) external onlyGovernance {
        // Automated treasury management through DeFi protocols
        require(approvedProtocols[protocol], "Protocol not approved");
        IERC20(communityToken).transfer(protocol, amount);
    }
}
```

### **Multi-Community Architecture Evolution**

#### **Phase 1: Isolated Communities (Current - Month 6)**

```
Community A: [Complete Contract Suite A]
Community B: [Complete Contract Suite B]
Community C: [Complete Contract Suite C]
```

**Benefits:** Complete autonomy, no cross-community conflicts, perfect for MVP validation
**Challenges:** High deployment costs, no network effects, complex multi-community UX

#### **Phase 2: Federated Architecture (Month 6-18)**

```
Shared Infrastructure: [CommunityRegistry + CrossReputationHub + FederationController]
                           ↓
Community A: [Governor_A + Local_Contracts_A] ←→ Community B: [Governor_B + Local_Contracts_B]
                           ↓                                           ↓
Community C: [Governor_C + Local_Contracts_C] ←→ Community D: [Governor_D + Local_Contracts_D]
```

**Benefits:** Shared reputation, resource trading, reduced deployment costs, network effects
**Implementation:** CommunityFactory for new community deployment, shared reputation portability

#### **Phase 3: Ecosystem Network (Month 18+)**

```
Global Infrastructure Layer:
├── CrossCommunityReputationHub (Universal ValuableActionSBT)
├── GlobalGovernanceCoordinator (Federation decisions)
├── InterCommunityMarketplace (Resource & service trading)
└── EcosystemTreasury (Shared infrastructure funding)

Regional Hubs:
├── North America Hub [Communities 1-100]
├── Europe Hub [Communities 101-200]
├── Asia-Pacific Hub [Communities 201-300]
└── Emerging Markets Hub [Communities 301-400]

Local Community Layer:
└── Individual communities with specialized governance
```

**Benefits:** Global reputation network, specialized community ecosystems, infrastructure cost sharing
**Implementation:** Layer 2 deployment, regional specialization, cross-chain reputation portability

**Focus:** Cost-effective community creation at scale

**Implementation:**

```solidity
contract CommunityFactory {
    struct CommunityDeployment {
        address governor;
        address membershipToken;
        address timelock;
        address valuableActionRegistry;
        address verifierElection;
        address verifierPowerToken1155;
        address verifierManager;
        address engagements;
        uint256 communityId;
    }

    struct FounderBootstrap {
        address[] founders;              // Initial governance token holders
        uint256[] membershipAmounts;     // Initial governance token distribution
        ValuableActionParams[] initialActions;  // Pre-configured valuable actions
        string[] evidenceTemplates;      // Bootstrap evidence requirements
    }

    function createCommunity(
        string calldata name,
        GovernanceParams calldata govParams,
        VerificationParams calldata verifyParams,
        FounderBootstrap calldata bootstrap
    ) external returns (CommunityDeployment memory) {

        // Deploy core governance infrastructure
        CommunityDeployment memory deployment = _deployContracts(name, govParams, verifyParams);

        // Bootstrap governance: distribute initial MembershipTokens to founders
        for (uint i = 0; i < bootstrap.founders.length; i++) {
            deployment.membershipToken.mint(bootstrap.founders[i], bootstrap.membershipAmounts[i]);
        }

        // Pre-configure initial ValuableActions with founder verification
        for (uint i = 0; i < bootstrap.initialActions.length; i++) {
            bootstrap.initialActions[i].founderVerified = true; // Bypass governance for bootstrap
            deployment.valuableActionRegistry.createValuableAction(deployment.communityId, bootstrap.initialActions[i]);
        }

        return deployment;
    }

    function getCommunityContracts(uint256 communityId)
        external view returns (CommunityDeployment memory);
}
```

**Architecture Pattern:**

```
CommunityFactory
├── Community A Contracts
├── Community B Contracts
├── Community C Contracts
└── Community Registry & Discovery
```

**Benefits:**

- 💰 Reduced deployment costs through factory patterns
- 🎯 Standardized community creation workflows
- 📊 Centralized community discovery and analytics
- 🔧 Easier upgrades and maintenance

#### **Phase 3: Shared Infrastructure Layer (Months 12-18)**

**Focus:** Cross-community network effects and shared economy

**Implementation:**

```solidity
// Shared across ALL communities:
ValuableActionSBT_Network    // Portable reputation system
CommunityToken_Network       // Network-wide stable token
Marketplace_Network          // Cross-community marketplace
HousingManager_Network       // Shared accommodation network

// Community-specific (via Factory):
ShiftGovernor_Community[N]     // Per-community governance
ValuableActionRegistry_Community[N] // Community valuable actions
VPS_Community[N]                // Community verifier power systems
```

**Architecture Pattern:**

```
Shared Network Layer:
├── ValuableActionSBT (cross-community reputation)
├── CommunityToken (network stablecoin)
├── Marketplace (shared economy)
└── Housing (co-living network)

Community Layer (Factory-deployed):
├── Community A: [Governor + Registry + Pool]
├── Community B: [Governor + Registry + Pool]
└── Community C: [Governor + Registry + Pool]
```

**Benefits:**

- 🌐 Portable reputation across communities via shared ValuableActionSBT
- 💱 Unified economic layer with network-wide CommunityToken
- 🛒 Cross-community marketplace and service sharing
- 🏠 Shared housing and resource networks
- 📈 Network effects: high-reputation members attract better communities

#### **Phase 4: Advanced Multi-Tenant Architecture (Months 18-24)**

**Focus:** Enterprise-scale platform with advanced inter-community features

**Implementation:**

```solidity
contract ShiftGovernorMultiTenant {
    mapping(uint256 => CommunityConfig) communities;
    mapping(uint256 => mapping(uint256 => Proposal)) proposals;

    function propose(uint256 communityId, ...) external;
    function vote(uint256 communityId, uint256 proposalId, ...) external;

    // Cross-community features
    function createInterCommunityProposal(uint256[] calldata communities, ...) external;
    function federatedVoting(uint256 proposalId, ...) external;
}
```

**Advanced Features:**

- **Federated Governance:** Cross-community proposals and voting
- **Reputation Bridging:** Weighted reputation transfer between communities
- **Resource Sharing:** Community-to-community resource allocation protocols
- **Governance Analytics:** Network-wide governance insights and optimization
- **Automated Community Management:** AI-assisted governance parameter optimization

### Partnership Development Roadmap

#### Phase 1: Core Platform (Months 1-6)

- Complete ValuableActionSBT implementation
- Deploy to Base Sepolia testnet
- Community beta testing and platform optimization
- **Single community deployment optimization**

#### Phase 2: Feature Expansion (Months 6-12)

- Advanced analytics and reporting
- Mobile-responsive interfaces
- API development for partner ecosystem access
- **CommunityFactory implementation and deployment**

#### Phase 3: Enterprise & Scaling (Months 12-18)

- Enterprise governance features
- Multi-network deployment
- Strategic partnership program launch
- **Shared infrastructure layer (ValuableActionSBT, CommunityToken networks)**

#### Phase 4: Advanced Capabilities (Months 18-24)

- AI-assisted features
- Privacy enhancements
- Cross-chain coordination
- **Multi-tenant architecture and federated governance**

---

## 🚀 Deployment Infrastructure

### API-Based Community Creation System

Shift uses an **API-based deployment system** to avoid blockchain transaction size limits that would make factory-based deployment prohibitively expensive:

**Architecture:**
```typescript
// Backend API endpoint deploys complete community suite
POST /api/communities/deploy
{
  "communityName": "New Community",
  "founderAddress": "0x...",
  "network": "base_sepolia"
}

// Response includes all contract addresses
{
  "communityId": 1,
  "addresses": { /* contract addresses */ },
  "configuration": { /* community parameters */ }
}
```

**Automatic Address Management:**

```bash
# Deployment automatically saves to:
deployments/base_sepolia.json      # Network-specific addresses
deployments/latest.json            # Most recent deployment

# Management scripts auto-load addresses:
pnpm manage:system --network base_sepolia
# Loads from deployments/base_sepolia.json automatically
```

**Benefits:**
- **Cost Efficiency**: ~$0.19 per community on Base vs $9,600 on Ethereum
- **No Size Limits**: Each deployment is independent, avoiding contract size constraints
- **Automatic Configuration**: Addresses saved and loaded automatically
- **Network Flexibility**: Same deployment script works across Base, Base Sepolia, Ethereum, Ethereum Sepolia

### Deployment Address System

**File Structure:**
```json
{
  "network": "base_sepolia",
  "timestamp": "2025-12-08T00:00:00.000Z",
  "deployer": "0x...",
  "communityId": 1,
  "addresses": {
    "communityRegistry": "0x...",
    "paramController": "0x...",
    // ... remaining contracts
  },
  "configuration": {
    "communityName": "...",
    "votingDelay": 7200,
    "votingPeriod": 86400,
    "executionDelay": 21600
  }
}
```

**Integration:**
- All management scripts (`manage-system.ts`) auto-load from JSON
- Environment variables serve as fallback only
- Verification tools validate deployment file structure
- Cross-script consistency guaranteed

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

    // Module addresses: accessManager, membershipToken, governor, timelock, requestHub,
    // draftsManager, engagementsManager, valuableActionRegistry, verifierPowerToken,
    // verifierElection, verifierManager, valuableActionSBT, positionManager,
    // credentialManager, cohortRegistry, investmentCohortManager, revenueRouter,
    // treasuryVault (Safe), treasuryAdapter, communityToken, paramController,
    // commerceDisputes, marketplace, housingManager, projectFactory

    // Cross-community links
    uint256 parentCommunityId;
    uint256[] allyCommunityIds;
}

function registerCommunity(...) external returns (uint256 communityId);
function bootstrapCommunity(...) external returns (uint256 communityId);
function setModuleAddress(uint256 communityId, bytes32 moduleKey, address moduleAddress) external;
function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external;
function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory);
```

Governance timing, revenue policy and eligibility settings live in ParamController, not in the registry struct.

## 🚀 Deployment Infrastructure

### API-Based Community Creation System

Shift uses an **API-based deployment system** to avoid blockchain transaction size limits that would make factory-based deployment prohibitively expensive:

**Architecture:**
```typescript
// Backend API endpoint deploys complete community suite
POST /api/communities/deploy
{
  "communityName": "New Community",
  "founderAddress": "0x...",
  "network": "base_sepolia"
}

// Response includes all contract addresses
{
  "communityId": 1,
  "addresses": { /* contract addresses */ },
  "configuration": { /* community parameters */ }
}
```

**Automatic Address Management:**

```bash
# Deployment automatically saves to:
deployments/base_sepolia.json      # Network-specific addresses
deployments/latest.json            # Most recent deployment

# Management scripts auto-load addresses:
pnpm manage:system --network base_sepolia
# Loads from deployments/base_sepolia.json automatically
```

**Benefits:**
- **Cost Efficiency**: ~$0.19 per community on Base vs $9,600 on Ethereum
- **No Size Limits**: Each deployment is independent, avoiding contract size constraints
- **Automatic Configuration**: Addresses saved and loaded automatically
- **Network Flexibility**: Same deployment script works across Base, Base Sepolia, Ethereum, Ethereum Sepolia

### Deployment Address System

**File Structure:**
```json
{
  "network": "base_sepolia",
  "timestamp": "2025-12-08T00:00:00.000Z",
  "deployer": "0x...",
  "communityId": 1,
  "addresses": {
    "communityRegistry": "0x...",
    "paramController": "0x...",
    "membershipToken": "0x...",
    "timelock": "0x...",
    "governor": "0x...",
    "countingMultiChoice": "0x...",
    "verifierPowerToken": "0x...",
    "verifierElection": "0x...",
    "verifierManager": "0x...",
    "valuableActionRegistry": "0x...",
    "engagements": "0x...",
    "valuableActionSBT": "0x...",
    "communityToken": "0x...",
    "cohortRegistry": "0x...",
    "revenueRouter": "0x...",
    "treasuryAdapter": "0x...",
    "requestHub": "0x...",
    "draftsManager": "0x...",
    "commerceDisputes": "0x...",
    "marketplace": "0x...",
    "housingManager": "0x...",
    "projectFactory": "0x..."
  },
  "configuration": {
    "communityName": "...",
    "votingDelay": 7200,
    "votingPeriod": 86400,
    "executionDelay": 21600
  }
}
```

**Integration:**
- All management scripts (`manage-system.ts`) auto-load from JSON
- Environment variables serve as fallback only
- Verification tools validate deployment file structure
- Cross-script consistency guaranteed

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
- ✅ CommunityToken 1:1 USDC backing (completed)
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
- ✅ RevenueRouter pull-based waterfall (treasury base, worker positions, investor cohorts, spillover)
- ✅ CohortRegistry and InvestmentCohortManager (direct entry and staged-release plans)
- ✅ Safe treasury path: TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper
- ✅ Community storefront: Marketplace, CommerceDisputes (refund policy plus optional arbitrator hook), HousingManager, ProjectFactory registry
- ✅ MembershipToken holdings cap (33% by default) and a 51% quorum

**Architecture Focus:**

- Static, governance-set revenue policy through ParamController (no arbitrary hardcoded splits)
- Community coordination infrastructure (discussion → collaborative drafts → governance)
- One-token-one-vote governance with a holdings cap (no SBT-weighted voting)

### **Phase 3: Network Effects (Month 8-15, planned)**

**Goal:** Cross-community reputation and federated governance

**Technical Deliverables (not built):**

- 🆕 Cross-community reputation profile view in the indexer and Manager (SHI-325)
- 🆕 Federation governance for multi-community decisions
- 🆕 Inter-community marketplace for resource trading
- 🆕 Verifier rewards, accuracy reputation and sanctions without staking (SHI-297, SHI-302, SHI-298)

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

- **Transparent revenue policy**: a pull-based waterfall (treasury base, worker positions by points, investor cohorts) with governance-set minimums instead of arbitrary splits
- **Investor recovery from revenue**: cohorts recover invested capital as sales happen and deactivate at their recovery target; this is not a guaranteed return and risk is total
- **Community sovereignty** through governance-controlled economic parameters and a Safe treasury

### **Merit-Based Coordination**

- **Token architecture**: one-token-one-vote MembershipToken (eligibility and governance power), typed ValuableActionSBTs (merit, roles, credentials, positions, investments) and a reserve-only CommunityToken
- **Cross-community reputation** is planned as an aggregated profile view (SHI-325); SBTs are already readable from any community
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
function submit(uint256 typeId, string calldata evidenceCID) external returns (uint256 engagementId);
function selectJurors(uint256 engagementId) external;
function verify(uint256 engagementId, bool approve) external;          // assigned jurors only
function resolveExpired(uint256 engagementId) external;
function submitAppeal(uint256 engagementId, string calldata reason) external returns (uint256 appealId);
function voteAppeal(uint256 appealId, bool approve) external;
function resolveExpiredAppeal(uint256 appealId) external;
function revoke(uint256 engagementId) external;                        // restricted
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

**Juror selection (`VerifierManager`)**

```solidity
function selectJurors(...) external;           // M-of-N panel from eligible verifiers (uniform or power-weighted)
function selectJurorsExcluding(...) external;  // used for appeal panels
function reportFraud(...) external;            // emits FraudReported; no on-chain penalty or reputation score
```

### Layer 2 Deployment Architecture

**Base L2 Optimization**

- Transaction costs: <$0.01 per operation
- Block confirmation: ~2 seconds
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
