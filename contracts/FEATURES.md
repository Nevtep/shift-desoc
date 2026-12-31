# Shift DeSoc Protocol — Feature & Use-Case Documentation

> **Auto-generated analysis of the Shift smart-contract suite**
> Contracts folder: `contracts/`

---

## Table of Contents

1. [Platform Overview](#1-platform-overview)
2. [Architecture Summary](#2-architecture-summary)
3. [Feature Areas](#3-feature-areas)
   - 3.1 [Governance System](#31-governance-system)
   - 3.2 [Community Management](#32-community-management)
   - 3.3 [Valuable Action & Engagement System](#33-valuable-action--engagement-system)
   - 3.4 [Verifier / Jury System (VPT)](#34-verifier--jury-system-vpt)
   - 3.5 [Credential Management](#35-credential-management)
   - 3.6 [Position & Role Management](#36-position--role-management)
   - 3.7 [Investment Cohort System](#37-investment-cohort-system)
   - 3.8 [Revenue Distribution (Revenue Router)](#38-revenue-distribution-revenue-router)
   - 3.9 [Marketplace & Commerce](#39-marketplace--commerce)
   - 3.10 [Commerce Dispute Resolution](#310-commerce-dispute-resolution)
   - 3.11 [Co-Housing Manager](#311-co-housing-manager)
   - 3.12 [Request Hub (Community Forum)](#312-request-hub-community-forum)
   - 3.13 [Drafts Manager (Collaborative Proposals)](#313-drafts-manager-collaborative-proposals)
   - 3.14 [Treasury Adapter](#314-treasury-adapter)
   - 3.15 [Parameter Controller](#315-parameter-controller)
   - 3.16 [Token System](#316-token-system)
   - 3.17 [Soulbound Token (SBT) System](#317-soulbound-token-sbt-system)
   - 3.18 [Project Factory](#318-project-factory)
4. [Cross-Cutting Concerns](#4-cross-cutting-concerns)
5. [Design Notes](#5-design-notes-clarified)

---

## 1. Platform Overview

**Shift** is a **Decentralized Social (DeSoc)** protocol that enables communities to self-organize, govern, invest, and transact on-chain. It combines:

- **On-chain governance** with multi-choice voting
- **Work verification** through jury panels and soulbound tokens
- **Investment cohorts** as revenue-based financing: escrowed rounds, milestone jury, a fixed share of sales until a return target (not a guarantee)
- **Revenue distribution** among workers, investors, and community treasuries
- **A marketplace** for community commerce (services, housing)
- **Credential and position** lifecycle management

The system is designed around the concept of **communities** — each community is an independent DAO-like entity with its own governance, token economy, verifier set, treasury, and marketplace.

Composer authority surface update (2026-04): manager draft action availability is generated from wizard selector-role wiring through a fail-closed permission matrix and timelock surface derivation. Expert mode is allowlist-only; guided mode is safe-only with explicit disabled reasons for non-representable or non-timelock-executable crucial flows.

---

## 2. Architecture Summary

```
┌────────────────────────────────────────────────────────────────┐
│                        CORE LAYER                              │
│   ShiftGovernor (native multi-choice)                     │
│   (OZ Governor + multi-choice voting + community Timelock)       │
└─────────────┬──────────────────────────────────────────────────┘
              │
┌─────────────▼──────────────────────────────────────────────────┐
│                     MODULE LAYER                                │
│                                                                 │
│  CommunityRegistry  ──  ParamController                        │
│         │                                                       │
│  ┌──────┴────────────────────────────────────────┐             │
│  │  ValuableActionRegistry  ←→  ValuableActionSBT │             │
│  │  Engagements (M-of-N jury verification)        │             │
│  │  CredentialManager                             │             │
│  │  PositionManager                               │             │
│  │  InvestmentCohortManager ←→ CohortRegistry     │             │
│  │  RevenueRouter (pull-based index distribution)  │             │
│  │  StoreCatalog ←→ Marketplace ←→ HousingManager  │             │
│  │  CommerceDisputes, WorkOffers                   │             │
│  │  SBTPermissions, PositionSanctions              │             │
│  │  RequestHub (community forum + bounties)        │             │
│  │  DraftsManager (collaborative proposals)        │             │
│  │  TreasuryAdapter (Safe tx builder)              │             │
│  │  VerifierElection ←→ VerifierManager            │
│  │  JuryRandomness (Chainlink VRF)                 │             │
│  │  ProjectFactory                                 │             │
│  └─────────────────────────────────────────────────┘             │
└─────────────────────────────────────────────────────────────────┘
              │
┌─────────────▼──────────────────────────────────────────────────┐
│                      TOKEN LAYER                                │
│  MembershipTokenERC20Votes (governance / voting power)         │
│  VerifierPowerToken1155 (per-community verifier power)         │
│  ValuableActionSBT (non-transferable ERC-721)                  │
└─────────────────────────────────────────────────────────────────┘
```

**Access Control**: All privileged operations use OpenZeppelin `AccessManaged` bound to the `AccessManager` of the community. The contracts that communities share (`CommunityRegistry`, `ParamController`) and `RequestHub` ask that same AccessManager for the role of the caller. The `Roles` library defines the role ids.

---

## 3. Feature Areas

### 3.1 Governance System

**Contracts**: `ShiftGovernor`

#### Features

| Feature | Description |
|---|---|
| **Standard Binary Voting** | Traditional For/Against/Abstain voting via OpenZeppelin GovernorCountingSimple. |
| **Multi-Choice Voting** | Proposals can define 2–10 options; voters distribute their weight as percentages across options (weights sum ≤ 1e18). |
| **Quorum** | 51% of the total supply at the snapshot, measured by participation (For + Abstain). |
| **Timelock Integration** | `GovernorTimelockControl` queues and executes through the community `TimelockController` (`minDelay` is the only execution delay); the timelock holds AccessManager `ADMIN_ROLE` and is the effective caller on `restricted` modules and `ParamController.onlyAuthorized`. |
| **Configurable Settings** | 1-day voting delay, 5-day voting period, 0 proposal threshold (adjustable). |
| **Proposal Cancellation** | Multi-choice state is cleaned up properly when proposals are cancelled. |
| **Vote Preview** | Users can preview how their weight distributes across options before casting. |
| **Winning Option Detection** | On-chain function to determine the winning option and its vote count. |

#### Use Cases

1. **Community budget allocation**: A community proposes how to allocate its quarterly budget across 5 options (education, infrastructure, marketing, reserves, salaries). Members distribute their voting weight proportionally across preferences.
2. **Policy decisions**: Binary yes/no votes on policy changes (e.g., changing fee structure).
3. **Verifier election oversight**: Governance proposals to ban or reinstate verifiers.
4. **Module upgrades**: Timelock-delayed execution of contract upgrades or parameter changes.

---

### 3.2 Community Management

**Contracts**: `CommunityRegistry`, `ParamController`

#### Features

| Feature | Description |
|---|---|
| **Community Registration** | Any address can create a new community with name, description, metadata URI, and optional parent community. |
| **Hierarchical Communities** | A community can name a parent community; the parent's admin can approve the link. |
| **Module Registry** | Each community records the address of each of its modules under a fixed key. Other modules register as extensions under their own key. |
| **Role Management** | Each community has its own AccessManager, and all its roles live there, including Moderator (25). |
| **Admin System** | The admin of a community is whoever holds `ADMIN_ROLE` in its AccessManager: a wallet or the timelock. |
| **Bulk Module Setup** | `setModuleAddresses()` allows configuring all the fixed module addresses in a single transaction. |
| **Default Parameters** | `initializeDefaultParameters()` seeds governance, economic, and verifier parameters via ParamController. |

#### Use Cases

1. **DAO creation**: A cooperative creates a community, sets up governance, deploys its token, and registers all module contracts.
2. **Sub-community spawning**: A regional chapter creates a child community linked to the national parent organization.

---

### 3.3 Valuable Action & Engagement System

**Contracts**: `ValuableActionRegistry`, `Engagements`, `ValuableActionSBT`

#### Features

| Feature | Description |
|---|---|
| **Valuable Action Definitions** | Configurable action templates with a governance-token reward, verification policy (none, fixed, role-based, jury, multisig), cooldown, max concurrent, evidence requirements, and governance thresholds. |
| **Governance-Gated Creation** | New valuable actions require a governance proposal reference and explicit activation step. |
| **M-of-N Jury Verification** | Engagements are verified by a jury drawn at random with Chainlink VRF. The jury is assigned without a second transaction; the action's minimum approvals, or enough rejections to make them impossible, resolve the work. |
| **Automatic Reward Issuance** | On approval: MembershipToken minted for governance power, engagement SBT issued, cooldown set. |
| **Appeal System** | A rejected engagement can be appealed once by the participant, within 7 days. A new jury that excludes the original jurors decides, and its decision is final. |
| **Paid Draw** | Whoever submits work or an appeal pays the draw in the network's native currency, in the same transaction. Nobody needs LINK, and the excess comes back. |
| **Fraud Reporting** | Jurors who vote against the final outcome are automatically reported to VerifierManager for governance review. |
| **Cooldown Enforcement** | Per-participant, per-action-type cooldown period prevents spam submissions. |
| **Max Concurrent Limit** | Action types can limit how many active engagements a participant may have simultaneously. |
| **Issuance Pausing** | Global pause switch for SBT issuance in emergencies. |
| **Community Narrowing** | Per-community allowlists restrict which modules can issue SBTs. |
| **Founder Bootstrap** | The deploy gives each founder wallet membership tokens, the member credential and the treasury guardian role. The registry keeps no list of founders. |
| **Manager Canonical Route** | Work-verification UX uses canonical `/engagements` routes, with temporary `/claims` compatibility wrappers during migration. |
| **Manager Valuable Action Admin (Feature 012)** | Community-scoped catalog/detail/admin route with fail-closed authority modes: `direct_write`, `governance_required`, `blocked`. |
| **Projection Readiness Transparency** | Indexer/web readiness surfaced as `healthy`, `lagging`, `unavailable`; admin operations are gated when projection is unavailable. |
| **No-ABI Lifecycle Projection** | Lifecycle projection for Valuable Actions uses existing `ValuableActionCreated/Updated/Activated/Deactivated` events only. |

#### Use Cases

1. **Verify community work**: A member completes a community garden project, submits photo/GPS evidence via IPFS, and 3 of 5 jurors verify the work → SBT minted + governance tokens earned.
2. **Skill verification**: A member submits evidence of completing a construction task; the M-of-N jury verifies quality and awards points.
3. **Automatic fraud detection**: If jurors vote incorrectly (against the majority), they are flagged for governance review and potential banning.
4. **Recurring contributions**: Monthly volunteer work, enforced by 30-day cooldown between submissions.

---

### 3.4 Verifier / Jury System (VPT)

**Contracts**: `VerifierPowerToken1155`, `VerifierElection`, `VerifierManager`, `JuryRandomness`

#### Features

| Feature | Description |
|---|---|
| **Per-Community Verifier Power** | ERC-1155 tokens where tokenId = communityId; balance = verifier power weight. |
| **Non-Transferable** | Regular transfers disabled; only governance-authorized admin transfers allowed. |
| **Governance-Elected Sets** | `setVerifierSet()` atomically updates the entire verifier set — minting new power, burning excess, removing departed verifiers. |
| **Random Number per Jury** | `JuryRandomness` requests one number per work and per appeal from Chainlink VRF v2.5. A number that arrived is never lost: anyone can finish the assignment with it. |
| **Candidates Fixed First** | Who can be drawn, the weights, the exclusions and the panel size are fixed before the number is requested. |
| **Weighted Juror Selection** | Juror panels can be selected uniformly or weighted by VPT balance (configurable per community). |
| **Fraud & Ban System** | Verifiers can be banned (power burned, marked as banned), unbanned, or have power individually adjusted. |
| **Community Initialization** | Each community must be initialized before VPT can be issued for it. |
| **Batch Operations** | Batch mint/burn for efficient verifier set changes. |
| **Panel Tracking** | Each engagement's juror selection is recorded (jurors, powers, seed, timestamp). |
| **Max Weight Cap** | Per-community configurable maximum weight per verifier to prevent centralization. |

#### Use Cases

1. **Elect community verifiers**: Governance votes to elect 10 community verifiers with weighted power (e.g., experienced verifiers get more weight).
2. **Juror selection for work verification**: When a member submits an engagement, the system draws 5 jurors at random from the eligible verifiers.
3. **Ban fraudulent verifiers**: After repeated incorrect votes, governance bans a verifier — all their VPT is burned and they're excluded from future panels.
4. **Rebalance power**: Governance adjusts individual verifier power based on performance metrics.

---

### 3.5 Credential Management

**Contract**: `CredentialManager`

#### Features

| Feature | Description |
|---|---|
| **Course Definitions** | Governance defines courses with a specific verifier and community scope. |
| **Application Flow** | Members apply for credentials; designated course verifier or AccessManager-authorized caller approves. |
| **SBT Issuance** | On approval, a CREDENTIAL-typed engagement SBT is minted via ValuableActionRegistry. |
| **Governance-Only Revocation** | Credentials can only be revoked by governance (restricted function), with reason stored on-chain. |
| **Duplicate Prevention** | One credential per (courseId, applicant) pair; no double issuance or duplicate pending applications. |
| **Course Activation** | Courses can be activated/deactivated by governance. |
| **Metadata Tracking** | Both issuance and revocation metadata stored for auditability. |

#### Use Cases

1. **Professional certification**: A community defines a "Certified Electrician" course. Members complete training, apply, and the designated verifier approves — a soulbound credential SBT is minted.
2. **Academic credentials**: Community-recognized course completions tracked immutably on-chain.
3. **Credential revocation**: If fraud is discovered, governance revokes the credential SBT with documented reason.

---

### 3.6 Position & Role Management

**Contract**: `PositionManager`

#### Features

| Feature | Description |
|---|---|
| **Position Type Definitions** | Governance defines position types (e.g., "Project Lead", "Treasurer") with community scope, points, and active status. |
| **Application & Approval** | Members apply with evidence; governance approves, minting a POSITION SBT. |
| **Revenue Router Registration** | Approved positions are automatically registered with RevenueRouter for revenue share. |
| **Position Closure** | Positions are closed with an outcome (SUCCESS, NEUTRAL, NEGATIVE); on SUCCESS, a historical ROLE SBT is minted preserving the tenure record. |
| **Revenue Unregistration** | Closed positions are unregistered from RevenueRouter, stopping revenue accrual. |
| **Full Lifecycle Tracking** | Position SBTs record issuedAt, endedAt, outcome, and points — creating an immutable career record. |

#### Use Cases

1. **Assign a project lead**: A member applies for "Project Lead" role, governance approves → POSITION SBT minted with 100 points → member starts earning proportional revenue share.
2. **Term completion**: After 6 months, governance closes the position with SUCCESS outcome → historical ROLE SBT minted recording the tenure → revenue share stops.
3. **Performance-based closure**: Poor-performing position holders can be closed with NEGATIVE outcome (no role SBT minted).

---

### 3.7 Investment Cohort System

**Contracts**: `CohortRegistry`, `InvestmentCohortManager`, `InvestorApproval`

Investor cohorts are revenue-based financing: each cohort buys a fixed share of sales until it recovers its return target. The target is not a guarantee.

#### Features

| Feature | Description |
|---|---|
| **Rounds** | One raise round is one cohort, however many milestones it has. Governance opens a round with a share of sales, a return target, a target amount, a minimum, a deadline and optional milestones. Nobody can invest above the target. |
| **Escrow Until Close** | Investments stay in escrow until the round closes; anyone closes it once the target is reached or the deadline passed. Below the minimum the round fails and every investor withdraws everything. |
| **Investor SBT Issuance** | The INVESTMENT SBT is minted when the investment is made; a fully refunded investment is marked ended. |
| **Tranches and Milestones** | Tranche 0 is released at close; each met milestone releases the next one and raises the share the cohort collects. A direct investment is a round with a single tranche. |
| **Milestone Jury** | The community submits each milestone before its due date. If a majority of the cohort objects, the objectors take it to an ERC-792 jury and pay for it. Ruling 2 rules for the investors, who withdraw what was not released; any other ruling, no ruling within 90 days, or no jury request within 30 days counts for the community. A milestone not submitted by its due date lets investors withdraw what was not released. A round with milestones cannot be created without a configured arbitrator. |
| **Proportional Share** | A cohort's share is proportional to the money its round raised, and it collects only on what was already released. |
| **Community Cap** | `INVESTOR_SHARE_CAP_BPS` caps the total share committed to investors per sale (general cohorts plus that offer's project cohorts). Lowering it keeps existing cohorts. |
| **Projects** | A cohort declares a `ProjectFactory` project or none; a project can have several cohorts. |
| **Revenue Recovery** | Only the exact RevenueRouter stored in the registry records payments (`markRecovered()`); a recovered cohort ends and its share goes back to work and treasury. |
| **Investor Approval** | Replacing the router or the cohort manager while investors are owed needs the express approval of every owed cohort by a majority of its weight; silence does not pass, the admin phase included. |

#### Use Cases

1. **Community housing fund**: A round raises 50,000 for 10% of sales at a 120% return target; investors collect from sales in the investment currency until 120% is recovered.
2. **Staged build**: A round with three tranches releases the first at close and the next two as milestones are met; investors who win at the jury withdraw what was not released.
3. **Project round**: A round tied to one project collects only from sales of offers tagged with that project, never from other projects' sales.
4. **Automatic graduation**: Once a cohort reaches its return target on everything released, it ends and stops collecting.

---

### 3.8 Revenue Distribution (Revenue Router)

**Contract**: `RevenueRouter`

#### Features

| Feature | Description |
|---|---|
| **Investors First** | In the investment currency, each collecting cohort (general or of the sale's project) takes its share of the sale, capped at what it may be paid now. |
| **One Split for the Rest** | `WORK_SHARE_BPS` splits the rest between positions and treasury; with no active positions the work part goes to treasury. |
| **Pull-Based Index System** | Uses a scalable index mechanism (similar to Synthetix staking) — position holders and investors claim proportional shares without iteration. |
| **Position Claiming** | Position SBT holders call `claimPosition()` to withdraw accrued revenue based on their points and index delta. |
| **Investment Claiming** | Investment SBT holders call `claimInvestment()` to withdraw accrued revenue based on their invested amount and index delta. |
| **Treasury Withdrawal** | Community treasury (Safe) calls `withdrawTreasury()` to access accrued funds. The deploy registers that call in the TreasuryAdapter. |
| **Multi-Token Support** | Revenue routing works with any supported ERC-20 token per community; cohorts earn only from the investment currency (no swap). |
| **Sanctions** | `PositionSanctions` suspends the revenue of a position until governance lifts it. Its share goes to the treasury meanwhile; what it already earned stays claimable. |
| **Automatic Remainder** | Any unallocated dust from rounding is swept to treasury. |

#### Use Cases

1. **Worker payment**: A sale of 1,000 in the investment currency pays 100 to a cohort collecting 10%; with a 50% work share, 450 go to position holders (proportional to points) and 450 to the treasury.
2. **Position holder claim**: A "Project Manager" with 200 out of 1,000 total position points claims 20% of the positions pool.
3. **Investor recovery**: An investor who put in 10% of a cohort's money claims 10% of revenue allocated to that cohort.
4. **Other currencies**: A sale in another accepted currency pays no cohort; it is split between positions and treasury.

---

### 3.9 Marketplace & Commerce

**Contracts**: `StoreCatalog`, `Marketplace`, `SBTPermissions`

#### Features

| Feature | Description |
|---|---|
| **Offers and Stock** | `StoreCatalog` holds offers with counted stock, unlimited services, and offers of an approved stock provider such as HousingManager. |
| **Store Managers** | Holders of the position or credential governance chose in `SBTPermissions` manage offers and stock, without a proposal each time. |
| **Accepted Currencies** | The community approves accepted currencies; each offer is priced in one (default: the investment currency). While a cohort is owed, a new currency opens an investor objection window (default 7 days) and is blocked if a majority of any one cohort objects. |
| **Escrow-Based Fulfillment** | Purchase → funds escrowed → delivery → claim window (3 days by default) → settlement. |
| **Delivery by Position** | A holder of the offer's delivery position marks the order delivered. If nobody does within the delivery period (14 days by default), anyone can return the payment to the buyer. |
| **Stock Providers** | Offers of a provider delegate pricing (`quote()`), resource creation (`consume()`) and settlement callbacks (`onOrderSettled()`) to it. |
| **Revenue Routing** | Settled orders route funds through RevenueRouter for cohort/position/treasury distribution. |
| **Order Claim Window** | The Marketplace says until when a paid order can be claimed and keeps its escrow while CommerceDisputes holds it. |
| **Per-Community Activation** | Communities must be explicitly activated on the marketplace. |
| **Project Tagging** | Offers can carry a `ProjectFactory` project; their sales also pay that project's cohorts. |

#### Use Cases

1. **Service marketplace**: The community offers tutoring for 50 USDC; a buyer pays, the holder of the delivery position marks the order delivered, and after 3 days the revenue is distributed.
2. **Cooperative store**: The community lists handmade goods in a stablecoin and in another accepted token.
3. **Housing reservations**: The community lists its housing units through HousingManager; buyers book stays through the store.
4. **Claim protection**: Buyer receives defective goods and claims within the window; the community answers or an external jury decides through CommerceDisputes.

---

### 3.10 Commerce Dispute Resolution

**Contract**: `CommerceDisputes`

#### Features

| Feature | Description |
|---|---|
| **Order Claim** | The buyer claims an amount with evidence. The community accepts, offers less or sends it to the external jury; a silent side loses. The jury picks the claim or the offer, and whoever rejects the agreement pays it. |
| **Community Answerer** | A holder of the position governance chose in `SBTPermissions`, or the AccessManager authority. |
| **Dispute Types** | MARKETPLACE_ORDER (HOUSING_RESERVATION reserved; stays are claimed as store orders). |
| **Outcomes** | REFUND_BUYER (the claim), PAY_SELLER (the community offer) or REFUSED (the side that went to the jury does not prevail). |
| **Lifecycle** | OPEN → RESOLVED / CANCELLED. |
| **Duplicate Prevention** | One claim per order, so one dispute at a time. |
| **Evidence URI** | IPFS or similar reference attached to each dispute. |
| **Store Calls** | `IDisputeReceiver.holdOrder()` freezes a claimed order and `onDisputeResolved(orderId, refundAmount)` closes it, both `restricted`. |
| **Governance Finalization** | Only after the arbitrator had 90 days to rule. |

#### Use Cases

1. **Defective product refund**: Buyer claims → the community sends it to the jury → REFUND_BUYER → Marketplace pays the claimed amount.
2. **Host-guest conflict**: Guest claims on a stay → community offers part → guest refuses → the jury picks one of the two amounts.
3. **Cancelled dispute**: Parties reach agreement off-chain → governance cancels the dispute.

---

### 3.11 Co-Housing Manager

**Contract**: `HousingManager`

#### Features

| Feature | Description |
|---|---|
| **Unit Management** | Create housing units with pricing, capacity, metadata, and custom cancellation policies. ERC-1155 token minted per unit (ownership proof). |
| **Reservation Lifecycle** | PENDING → CHECKED_IN → CHECKED_OUT (or CANCELLED / REFUNDED). |
| **Availability Tracking** | Day-level occupancy tracking prevents double-booking. |
| **IModuleProduct Implementation** | Integrates with Marketplace via `quote()`, `consume()`, `onOrderSettled()`. |
| **Cancellation Policies** | Default tiered refunds (>7 days = 100%, 3–7 days = 50%, <3 days = 0%) or custom per-unit policy. |
| **Check-In/Check-Out** | Only guest can check in (on/after check-in date) and check out (after checking in). |
| **Minimum Stay** | Enforces minimum 1-night stay. |

#### Use Cases

1. **Community housing cooperative**: The community creates its units; guests book through the store; the income goes to the RevenueRouter.
2. **Short-term rentals**: The community lists a unit at $80/night with custom 50% cancellation refund; guest books 5 nights, checks in, checks out.
3. **Claim refund**: A fully refunded reservation frees its dates for re-booking.

---

### 3.12 Request Hub (Community Forum)

**Contract**: `RequestHub`

#### Features

| Feature | Description |
|---|---|
| **Request Creation** | Community members post requests (needs, ideas, proposals) with title, IPFS content, and tags. |
| **One Community per Hub** | The community is fixed in the constructor. Nobody can use the hub until CommunityRegistry lists it as the hub of that community. |
| **Threaded Comments** | Nested comment system with parent-child relationships and IPFS content. |
| **Moderation** | Moderators can freeze/archive requests and hide/unhide comments. |
| **Rate Limiting** | Max 10 posts/day per user with 1-minute minimum between posts. |
| **Tag-Based Filtering** | On-chain tag-based request filtering (with recommendation for off-chain indexing). |

#### Use Cases

1. **Idea incubation**: Members discuss community improvement ideas; popular ones become drafts and proposals.
2. **Moderation**: Inappropriate comments are hidden by moderators; spam requests are frozen.

---

### 3.13 Drafts Manager (Collaborative Proposals)

**Contract**: `DraftsManager`

#### Features

| Feature | Description |
|---|---|
| **Collaborative Drafting** | Multiple contributors develop governance proposals together with version history (IPFS snapshots). |
| **Review System** | Community members review drafts (SUPPORT, OPPOSE, NEUTRAL, REQUEST_CHANGES) with IPFS-linked feedback. |
| **Peer Review Thresholds** | Minimum review count, minimum review period (3 days default), and support threshold (60% default) required before escalation. |
| **Governance Escalation** | Finalized drafts can be escalated to the Governor as standard or multi-choice proposals. |
| **Lifecycle Tracking** | DRAFTING → REVIEW → FINALIZED → ESCALATED → WON/LOST. |
| **Review Retraction** | Reviewers can retract their reviews during the review phase. |
| **Cross-Module Links** | Drafts can optionally reference a source request from RequestHub. |
| **Configurable Thresholds** | Review period, minimum reviews, and support threshold are governance-configurable. |

#### Use Cases

1. **Policy development**: Three community members collaborate on a budget proposal, creating 4 version snapshots → submitted for review → 5 reviews with 80% support → finalized → escalated as multi-choice governance proposal.
2. **Request-to-proposal pipeline**: A popular RequestHub idea is developed into a formal draft, reviewed, and escalated to governance.
3. **Iterative improvement**: After receiving "REQUEST_CHANGES" reviews, authors update the draft, create a new version snapshot, and resubmit.

---

### 3.14 Treasury Adapter

**Contract**: `TreasuryAdapter`

#### Features

| Feature | Description |
|---|---|
| **Policy Engine** | Configurable allowlists for tokens, destinations, and vault adapters per community. |
| **Spending Caps** | Per-token basis-point cap on single-transaction spending relative to treasury balance. |
| **Safe Transaction Builder** | Generates Safe-compatible calldata for ERC-20 transfers, vault deposits, and vault withdrawals. |
| **No Fund Custody** | TreasuryAdapter never holds funds — it only validates and builds transaction payloads. |
| **Spend Validation** | `validateSpend()` checks token allowlist, destination allowlist, and cap compliance before building transactions. |
| **Vault Integration** | Supports deposit/withdraw to external investment vault adapters (e.g., yield vaults). |

#### Use Cases

1. **Governance-controlled spending**: Timelock executes a treasury transfer by calling `buildERC20TransferTx()` → Safe executes the returned calldata.
2. **Treasury yield**: Community governance deposits excess treasury funds into yield vaults via adapter.
3. **Spending guardrails**: Maximum 5% of treasury balance per transaction, only to whitelisted destinations.

---

### 3.15 Parameter Controller

**Contract**: `ParamController`

#### Features

| Feature | Description |
|---|---|
| **Community-Scoped Parameters** | Governance, eligibility, economic, cohort, and verifier parameters stored per community. |
| **Type-Safe Storage** | Separate mappings for uint256, bool, and address[] parameters. |
| **Fee Scheduling** | Time-based fee periods with start/end/bps for dynamic fee transitions. |
| **Batch Parameter Setting** | Dedicated batch-setters for verifier params, governance params, eligibility params, revenue policy, and cohort params. |
| **Registry Bootstrap** | One-time wiring of CommunityRegistry and ParamController before enforced handoff to timelock admin authority. |
| **Validation** | Basis points cannot exceed 100%, currency objection window 1-30 days, panel size/min consistency checks, etc. |

#### Managed Parameters

| Category | Parameters |
|---|---|
| **Governance** | DEBATE_WINDOW, VOTE_WINDOW, EXECUTION_DELAY |
| **Eligibility** | MIN_SENIORITY, MIN_SBTS, PROPOSAL_THRESHOLD |
| **Economic** | INVESTOR_SHARE_CAP_BPS, WORK_SHARE_BPS, CURRENCY_OBJECTION_WINDOW, FEE_ON_WITHDRAW and BACKING_ASSETS (stored, read by no module) |
| **Store** | STORE_DELIVERY_PERIOD, STORE_CLAIM_WINDOW, STORE_CLAIM_ANSWER_PERIOD |
| **Work offers** | WORK_OFFER_REVIEW_PERIOD |
| **Cohort** | MAX_INVESTOR_COHORTS_ACTIVE |
| **Verifier** | VERIFIER_PANEL_SIZE, VERIFIER_MIN, MAX_PANELS_PER_EPOCH, USE_VPT_WEIGHTING, MAX_WEIGHT_PER_VERIFIER, COOLDOWN_AFTER_FRAUD |

---

### 3.16 Token System

**Contracts**: `MembershipTokenERC20Votes`, `VerifierPowerToken1155`. The store and the treasury use existing ERC-20 currencies, USDC by default.

#### 3.16.1 MembershipToken (Governance Power)

| Feature | Description |
|---|---|
| **Earned Only** | Zero initial supply; tokens minted exclusively through verified ValuableAction completion. |
| **ERC20Votes** | Full OpenZeppelin governance integration (delegation, checkpoints, snapshots). |
| **Permit** | Gasless approvals via EIP-2612. |
| **100M Supply Cap** | Hard maximum to prevent inflation attacks. |
| **Batch Minting** | Efficient multi-recipient minting for founder bootstrap. |
| **Emergency Burn** | Governance can burn tokens in emergencies. |

**Use Cases**: Governance voting power, proposal threshold gating, community reputation proxy.

#### 3.16.2 VerifierPowerToken (VPT-1155)

| Feature | Description |
|---|---|
| **Per-Community Power** | tokenId = communityId; balance = verifier power. |
| **Non-Transferable** | Regular transfers disabled; only admin transfer by governance. |
| **Community Initialization** | Each community must be initialized before VPT can be issued. |
| **Batch Operations** | Batch mint/burn for efficient verifier set management. |

**Use Cases**: Weighted juror selection, verifier accountability, governance-controlled verifier elections.

---

### 3.17 Soulbound Token (SBT) System

**Contract**: `ValuableActionSBT`

#### Features

| Feature | Description |
|---|---|
| **5 Token Kinds** | WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT — each with specialized data fields. |
| **Non-Transferable** | Soulbound: `approve()`, `setApprovalForAll()`, and transfers between non-zero addresses all revert. |
| **Rich Metadata** | Each token stores: kind, communityId, actionTypeId, roleTypeId, cohortId, points, weight, issuedAt, endedAt, expiry, closeOutcome, verifier. |
| **Position Lifecycle** | Positions can be closed with outcome stamps; role records minted from closed positions. |
| **Raw Metadata Storage** | Arbitrary bytes metadata stored alongside structured data. |
| **URI Support** | Optional tokenURI for off-chain metadata. |
| **Add-ons** | Up to 4 community contracts are told when an SBT is issued or ended; a failing add-on never blocks it. |

#### Use Cases

1. **Immutable work history**: Every verified engagement creates a permanent WORK SBT — a decentralized resume.
2. **Active position tracking**: POSITION SBTs represent current roles; their points determine revenue share via RevenueRouter.
3. **Career records**: Closed positions mint ROLE SBTs preserving the tenure, dates, points, and outcome.
4. **Investment receipts**: INVESTMENT SBTs serve as immutable proof-of-investment with cohort association for claims.
5. **Verifiable credentials**: CREDENTIAL SBTs from CredentialManager prove course completion.

---

### 3.18 Project Factory

**Contract**: `ProjectFactory`

#### Features

| Feature | Description |
|---|---|
| **Minimal Project Registry** | Creates lightweight project records with creator address, IPFS content, and linked ERC-1155 token contract. |
| **Sequential IDs** | Auto-incrementing project IDs. |
| **Active Flag** | Projects track active status. |

#### Use Cases

1. **Community project tracking**: Register new community initiatives (housing projects, educational programs) with linked token contracts for project-specific assets.

---

## 4. Cross-Cutting Concerns

### Access Control

- **AccessManager**: All privileged operations use OpenZeppelin `AccessManaged`. Each community has its own `AccessManager`; there is no global one.
- **21 System Roles**: Defined in `Roles.sol` (uint64), covering revenue routing, investment recording, SBT management, token minting, commerce, housing, sanctions, the treasury guardian, juries, and verifier management.
- **Bootstrap Path**: Bootstrap writes are limited to deploy steps and must end with AccessManager admin handoff to timelock.

### Error Handling

- **Centralized Error Library**: `Errors.sol` defines 25+ custom errors covering authorization, governance, verification, tokens, and SBT operations.
- **Context-Rich Errors**: Errors include relevant parameters (e.g., `InsufficientVotingPower(voter, required, actual)`).

### Security Patterns

- **ReentrancyGuard**: Applied to token-handling flows (Marketplace, CommerceDisputes, RevenueRouter, InvestmentCohortManager, WorkOffers) and to Engagements and HousingManager.
- **SafeERC20**: All ERC-20 interactions use OpenZeppelin's SafeERC20 wrapper.
- **Pull-Over-Push**: RevenueRouter uses index-based pull patterns instead of push-on-receive.
- **Cooldown Periods**: Time-based restrictions on engagements and on repeated treasury pauses.
- **Soulbound Enforcement**: ValuableActionSBT and VerifierPowerToken1155 prevent unauthorized transfers.
- **Operational Monitoring**: D-1 store escrow checks and D-2 engagement anomaly checks (`scripts/check-claim-status.ts`) with runbooks in `docs/EN/guides/`.

### Upgradability

- Contracts are **not upgradeable** (no proxy pattern). Module addresses can be swapped via CommunityRegistry, providing module-level replaceability without storage migration.

---

## 5. Design Notes (Clarified)

1. **Engagement appeal resolution**: a new jury of the community decides an appeal, drawn like the first one and without the original jurors. No external arbitrator takes part.

2. **CohortRegistry revenue tracking**: `markRecovered()` is called by the **RevenueRouter** itself during distribution cycles, serving as a synchronized bookkeeping layer that tracks cumulative revenue routed to each cohort.
