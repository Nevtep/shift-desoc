# Shift DeSoc Documentation Hub

**Welcome to Shift DeSoc documentation.** This hub provides complete technical and business documentation for Shift as self-hostable DAO infrastructure.

The canonical product is the contract system itself. The web admin and indexer stacks are reference tooling that make operations easier, but communities can deploy the contracts and build or host their own tooling without depending on Shift-run services.

## 🎯 Quick Navigation

| Document | Purpose |
|----------|---------|
| [**Whitepaper**](./Whitepaper.md) | Vision, business model, and investment case |
| [**Architecture**](./Architecture.md) | System design and relationships between the contracts |
| [**Layers**](./Layers.md) | Unified 5-layer architecture reference |
| [**Tokenomics**](./Tokenomics.md) | Token economics, revenue distribution, and cohorts |
| [**Contracts**](./contracts/) | Individual contract documentation (per-contract pages) |
| [**Guides**](./guides/) | Operational guides for community management |

---

## 📚 Documentation Structure

### Core Documents

| Document | Description |
|----------|-------------|
| [Whitepaper.md](./Whitepaper.md) | Executive vision, business model, market opportunity, investment case |
| [Architecture.md](./Architecture.md) | System design, 5-layer architecture, component relationships, security model |
| [Layers.md](./Layers.md) | Unified layer reference merging coordination, governance, verification, economic, commerce |
| [Tokenomics.md](./Tokenomics.md) | MembershipToken, store currencies, ValuableActionSBT (5 types), revenue order, investment cohorts |

### Add-ons (not part of Core)

| Document | Description |
|----------|-------------|
| [addons/CommunityToken.md](./addons/CommunityToken.md) | Community token: an ERC20 issued when a valuable action is approved, with no backing and no cap |
| [addons/Ration.md](./addons/Ration.md) | Ration credits: a custom module a community can build on top of the store |

### Contract Documentation (per-contract pages)

#### Layer 1: Community Coordination
- [CommunityRegistry.md](./contracts/CommunityRegistry.md) — Community metadata and module coordination
- [RequestHub.md](./contracts/RequestHub.md) — Discussion forum and idea coordination
- [DraftsManager.md](./contracts/DraftsManager.md) — Collaborative proposal development
- [ParamController.md](./contracts/ParamController.md) — Dynamic parameter management
- [SBTPermissions.md](./contracts/SBTPermissions.md) — Which position or credential may call a function

#### Layer 2: Democratic Governance
- [ShiftGovernor.md](./contracts/ShiftGovernor.md) — Multi-choice governance engine
- [MembershipTokenERC20Votes.md](./contracts/MembershipTokenERC20Votes.md) — Merit-based governance tokens
- TimelockController (OpenZeppelin) — Execution delays and protection

#### Layer 3: Work Verification
- [ValuableActionRegistry.md](./contracts/ValuableActionRegistry.md) — Community-defined engagement types
- [Engagements.md](./contracts/Engagements.md) — One-shot work verification workflow
- [VerifierPowerToken1155.md](./contracts/VerifierPowerToken1155.md) — Democratic verifier selection
- [VerifierElection.md](./contracts/VerifierElection.md) — Verifier governance and elections
- [VerifierManager.md](./contracts/VerifierManager.md) — Candidates and draw of each M-of-N jury
- [JuryRandomness.md](./contracts/JuryRandomness.md) — Random number of each jury, from Chainlink VRF
- [ValuableActionSBT.md](./contracts/ValuableActionSBT.md) — Multi-type Soulbound tokens (5 types)
- [CredentialManager.md](./contracts/CredentialManager.md) — Credential issuance
- [PositionManager.md](./contracts/PositionManager.md) — Ongoing position lifecycle
- [InvestmentCohortManager.md](./contracts/InvestmentCohortManager.md) — Investment rounds: escrow, milestones and the jury
- [InvestorApproval.md](./contracts/InvestorApproval.md) — Investor consent to replace the contracts that pay them

#### Layer 4: Economic Engine
- [CohortRegistry.md](./contracts/CohortRegistry.md) — Investment cohort storage and tracking
- [RevenueRouter.md](./contracts/RevenueRouter.md) — Pull-based revenue accounting (investor cohorts first, then positions and treasury)
- [TreasuryAdapter.md](./contracts/TreasuryAdapter.md) — Static spend policy and Safe-ready payload builder for the Safe treasury
- [PositionSanctions.md](./contracts/PositionSanctions.md) — Suspends the revenue of a position

#### Layer 5: Community Modules
- [StoreCatalog.md](./contracts/StoreCatalog.md) — What the store sells: offers, prices and stock
- [Marketplace.md](./contracts/Marketplace.md) — Orders and escrow of the store (no outside sellers, no fees)
- [CommerceDisputes.md](./contracts/CommerceDisputes.md) — Claims and the optional external ERC-792 arbitrator hook
- [HousingManager.md](./contracts/HousingManager.md) — Co-housing coordination
- [WorkOffers.md](./contracts/WorkOffers.md) — One-off work paid from escrow

### Guides

| Guide | Purpose |
|-------|---------|
| [Deploy on Another Network](./guides/Deploy-On-Another-Network.md) | Move a new deployment to another EVM network |
| [Community Admin CLI](./guides/COMMUNITY_ADMIN_CLI.md) | CLI operations for community administrators |
| [Management Tools](./guides/MANAGEMENT_TOOLS.md) | System management scripts and utilities |
| [Cohort-Based Investment](./guides/Cohort-Based-Investment-Guide.md) | Investment cohort operations |

---

## 🗺️ Documentation by Use Case

### Understanding the System
1. **Start**: [Architecture.md](./Architecture.md) — System overview
2. **Deep dive**: [Layers.md](./Layers.md) — Layer-by-layer reference
3. **Economics**: [Tokenomics.md](./Tokenomics.md) — Token and revenue mechanics
4. **Business**: [Whitepaper.md](./Whitepaper.md) — Vision and investment case

### Source of Truth
- On-chain state and event logs are canonical.
- Indexers and admin UIs are convenience layers for querying and operating that state.
- Communities may self-host alternative indexers, frontends, or CLI workflows without changing the protocol model.

### Implementing Governance
1. [ShiftGovernor.md](./contracts/ShiftGovernor.md) — Core governance engine
2. [MembershipTokenERC20Votes.md](./contracts/MembershipTokenERC20Votes.md) — Governance tokens

### Building Work Verification
1. [ValuableActionRegistry.md](./contracts/ValuableActionRegistry.md) — Work type definitions
2. [Engagements.md](./contracts/Engagements.md) — One-shot verification workflow
3. [VerifierManager.md](./contracts/VerifierManager.md) — Juror selection
4. [JuryRandomness.md](./contracts/JuryRandomness.md) — How a jury is drawn and paid
5. [ValuableActionSBT.md](./contracts/ValuableActionSBT.md) — SBT issuance (5 types)
6. [WorkOffers.md](./contracts/WorkOffers.md) — Paying for one-off work

### Managing Credentials & Positions
1. [CredentialManager.md](./contracts/CredentialManager.md) — Credential flow
2. [PositionManager.md](./contracts/PositionManager.md) — Ongoing position lifecycle
3. [InvestmentCohortManager.md](./contracts/InvestmentCohortManager.md) — Investment coordination

### Setting Up Revenue Distribution
1. [Tokenomics.md](./Tokenomics.md) — Revenue order explanation
2. [RevenueRouter.md](./contracts/RevenueRouter.md) — Distribution implementation
3. [CohortRegistry.md](./contracts/CohortRegistry.md) — Cohort tracking

---

## 📊 Current Status (December 2026)

**🚧 Early Beta (Base Sepolia Testnet)**
- Contract suite deployed to Base Sepolia testnet for staging
- API-based deployment system (~$0.19 per community on testnet)
- Documentation in EN/ES (Architecture, Layers, Tokenomics, per-contract pages)
- Mainnet readiness: in progress; no mainnet deployment yet

### Contract Suite (34 contracts)

| Layer | Contracts |
|-------|-----------|
| **Core infrastructure** | CommunityRegistry, ParamController, BootstrapCoordinator, ShiftAccessManager, SBTPermissions |
| **Governance** | ShiftGovernor (native multi-choice), MembershipTokenERC20Votes, TimelockController |
| **Verification & reputation** | ValuableActionRegistry, Engagements, VerifierPowerToken1155, VerifierElection, VerifierManager, JuryRandomness, ValuableActionSBT, CredentialManager, MembershipInvites, PositionManager |
| **Economic** | PositionSanctions, CohortRegistry, InvestmentCohortManager, InvestorApproval, RevenueRouter, TreasuryAdapter, TreasuryPolicyGuard, SafeHandoffHelper |
| **Commerce & coordination** | RequestHub, DraftsManager, StoreCatalog, Marketplace, CommerceDisputes, HousingManager, ProjectFactory, WorkOffers |

### SBT Types (via ValuableActionSBT)

| Type | Issued By | Purpose |
|------|-----------|---------|
| WORK | Engagements | Completed one-shot contributions |
| ROLE | PositionManager | Successfully completed positions |
| CREDENTIAL | CredentialManager | Training certifications and credentials |
| POSITION | PositionManager | Active ongoing roles |
| INVESTMENT | InvestmentCohortManager | Investment participation |

---

## 🔐 Security Features

- **Timelock execution** prevents immediate governance attacks
- **Democratic verifier elections** ensure community accountability
- **M-of-N verification** for work validation
- **Appeal mechanisms** for disputed decisions
- **Treasury Safe + TreasuryPolicyGuard** (allowed tokens, destinations and calls; optional spend limits, off by default; see [Safe-Treasury](./guides/Safe-Treasury.md))

## 📈 Testing & Coverage

All contracts maintain ≥86% test coverage:
- **Unit tests** for individual contract functionality
- **Integration tests** for cross-contract interactions
- **Fuzz testing** for input validation
- **Coverage gate** enforced in CI/CD

---

_For development workflow, see [.github/copilot-instructions.md](../../.github/copilot-instructions.md)._
