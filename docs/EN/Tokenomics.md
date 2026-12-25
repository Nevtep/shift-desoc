# Shift Token Economics

This document describes the token economics of the Shift DeSoc protocol, covering governance tokens, community currencies, soulbound credentials, and revenue distribution mechanisms.

> **Risk notice.** Nothing in this document is a promise of return. Investing in a community is a risk-bearing act and the capital can be lost in full. Investment is revenue-based financing: a cohort "return target" describes how much of future sales is routed to investors before the cohort ends; it is not a guarantee, a yield, or a repayment obligation.

---

## Token Overview

Shift issues two tokens that people hold, each with its own purpose. Neither is money: the store is paid in existing currencies (see [Store Currencies](#2-store-currencies)).

| Token | Type | Purpose | Transferable |
|-------|------|---------|--------------|
| **MembershipTokenERC20Votes** | ERC-20 (ERC20Votes) | Governance voting power | Yes (subject to the holdings cap) |
| **ValuableActionSBT** | ERC-721 | Soulbound reputation credentials | No |

---

## 1. MembershipTokenERC20Votes (Governance Token)

### Core Principle

> **"Governance power is earned through contribution, and no one may hold a controlling share."**

The protocol never sells MembershipTokens: there is no purchase function, no sale contract and no staking reward. They are minted by authorized module contracts (mostly when verified work is approved) and by the founder bootstrap. The token itself is a standard ERC-20 and **is transferable**, so a secondary market outside the protocol cannot be technically prevented; the holdings cap below limits how much a single holder can accumulate.

### Token Properties

| Property | Value |
|----------|-------|
| Standard | ERC-20 + ERC20Votes + ERC20Permit |
| Max Supply | 100,000,000 tokens (`MAX_SUPPLY`) |
| Decimals | 18 |
| Transferable | Yes |
| Mint / burn | `mint`, `batchMint`, `emergencyBurn` are `restricted` (AccessManager roles, not a `MINTER_ROLE` check inside the token) |
| Holders counted as members | Balance of at least 1 token (`MIN_MEMBER_BALANCE`) |

### Earning Mechanism

The normal path is:
1. A worker submits an Engagement for a ValuableAction.
2. Jurors drawn from the verifier roster approve it (M-of-N).
3. The Engagements contract mints the action's `membershipTokenReward`, set in whole tokens, to the worker (and the typed WORK SBT).
4. If the holdings cap would be exceeded, the mint is skipped, the engagement still resolves and `MembershipRewardSkipped` is emitted.

A juror whose vote matches the final outcome can also claim a verification credit (`claimVerificationCredit`), which grants the WORK SBT and the membership reward of the community's designated verification action. Founder tokens are minted once at community bootstrap (`BootstrapCoordinator`). The Investment SBT does **not** mint MembershipTokens.

```solidity
// Restricted by the community AccessManager; no role check lives inside the token
function mint(address to, uint256 amount, string calldata reason) external restricted;
```

### Holdings Cap (33%)

The cap limits **holdings**, not delegated votes:

- Default: no holder may own more than 33.33% of the total supply (`MAX_VOTING_SHARE_BPS = 3333`, per community in ParamController).
- It is enforced when tokens are minted to a holder and when they are transferred to a holder (`_update`). A violating mint or transfer reverts with `HoldingCapExceeded`. Batch mints are checked after the whole batch.
- Bootstrap rule: the cap applies only once at least 4 members hold tokens (`CAP_MIN_MEMBERS = 4`), so a small founding group is not blocked.
- Passive overshoot is tolerated: burns (`emergencyBurn`) or supply growth can leave a holder above the share without a revert. The cap blocks active acquisition only.
- Delegation is **not** limited: delegated power counts in full at vote time. With a 51% participation quorum and the 33% holdings cap, a proposal cannot pass without at least two voters unless members voluntarily delegate to one person.
- Sybil resistance is only what the member-SBT gate (SHI-243) provides; the cap does not identify people, it limits a single address.

### Delegation Model

MembershipToken implements ERC20Votes delegation:

- **Self-delegation on first receipt**: the first time an address receives tokens it is automatically delegated to itself, so voting power is active without an extra transaction. A holder can later delegate to someone else and re-delegate freely (delegation is revocable).
- **Gasless operations**: EIP-2612 `permit`.
- **Historical snapshots**: vote weight is read at the proposal snapshot, a moment in seconds and not a block (`getPastVotes`), so moving tokens after a proposal starts does not change its result.

### Governance Integration

- 1 token = 1 unit of voting power, delegated power counts in full.
- ShiftGovernor settings are the OpenZeppelin standard, changed only through the Governor's own setters via a proposal: voting delay 1 day, voting period 5 days, proposal threshold 0 (one value for every proposal, no tiering). Execution waits the community Timelock's own delay.
- **Quorum is 51%** (`Quorum(51)`) of the total supply at the snapshot, measured by **participation**: `For + Abstain` count towards quorum, `Against` does not. A proposal passes when quorum is reached and `For` is strictly greater than `Against`; without quorum it simply fails ("nobody voted" is not "against"). Communities deployed before this value can raise their quorum through a proposal (`updateQuorumNumerator`).
- Binary and multi-choice proposals are both supported; the multi-choice quorum is the participation of the voters.

---

## 2. Store Currencies

### Purpose

A community has no currency of its own issued by Shift. Its store is paid in existing ERC-20 tokens that the community accepts. Nothing is minted to buy, and nothing has to be redeemed after a sale.

### Which Currencies

| Currency | Rule |
|----------|------|
| Investment currency | Set at deploy, USDC by default. Always accepted, the default of every offer, and the only one investor cohorts earn from |
| Any other ERC-20 token | Accepted after `Marketplace.proposeCurrency`. While a cohort is owed, investors have 7 days by default to object |

Each offer has one currency. The payment, the refund and the split of the sale all use it, and no contract swaps it. The RevenueRouter must support the currency before its offers can sell.

### Use Cases

- **Store payments**: the buyer approves the offer's currency and pays the price into escrow. See [Marketplace](./contracts/Marketplace.md).
- **Housing reservations**: always in the investment currency.
- **Work offers**: the payment of one-off work waits in escrow, in a token the treasury policy allows. See [WorkOffers](./contracts/WorkOffers.md).
- **Claims of revenue**: workers, investors and the treasury receive the currency of each sale.

### Safety Features

- **Escrow**: the Marketplace holds the payment until the order settles, is refunded or is cancelled.
- **Pause**: fund-handling modules (RevenueRouter, Marketplace, HousingManager, CohortRegistry, InvestmentCohortManager, CommerceDisputes, WorkOffers) have their own pause switch.

---

## 3. ValuableActionSBT (Soulbound Credentials)

### Purpose

Non-transferable tokens representing verified contributions, credentials, roles and investment participation.

### Token Types

```solidity
enum TokenKind {
    WORK,        // One-shot task completion (deliverables)
    ROLE,        // Certified past role (from Position closure with SUCCESS)
    CREDENTIAL,  // Training or certification completion
    POSITION,    // Active ongoing role (earns revenue points)
    INVESTMENT   // Investment cohort participation (carries a weight)
}
```

### Token Properties

| Property | Value |
|----------|-------|
| Standard | ERC-721 (transfers and approvals disabled) |
| Transferable | No (soulbound) |
| Closing | An SBT is closed by stamping `endedAt` (position closure, credential revocation); it is not burned |
| Data | `kind`, `communityId`, `points` (WORK/POSITION), `weight` (INVESTMENT), `cohortId`, `issuedAt`, `endedAt`, `closeOutcome`, `verifier` |

### Issuance Paths

| SBT Type | Issued By | Trigger |
|----------|-----------|---------|
| WORK | Engagements | Approved one-shot engagement (and verification credits) |
| CREDENTIAL | CredentialManager | The course verifier or the general approver approves an application |
| POSITION | PositionManager | An authorized approver approves a position application; the position is registered in the RevenueRouter |
| ROLE | PositionManager | Position closed with SUCCESS outcome |
| INVESTMENT | InvestmentCohortManager | Investor invests in a round (`invest`); the money stays in escrow, and a full refund marks the token ended |

### Points and Weight

- WORK and POSITION tokens carry `points`. Position points are the worker's share of the revenue pool (see section 4).
- INVESTMENT tokens carry a `weight` equal to the amount invested. The weight drives the investor's share of the cohort recovery, not governance.
- Points do not decay over time: no decay mechanism exists in the contracts.

### Access Control

- **Minting**: only authorized module contracts through the ValuableActionRegistry (Engagements, CredentialManager, PositionManager, InvestmentCohortManager).
- **Revocation**: Credentials can be revoked by governance.
- **Metadata updates**: manager contracts only.

---

## 4. Revenue Distribution

### Where revenue comes from

Every storefront sale is routed **100% to the RevenueRouter**. The community is the seller: there are no third-party sellers, no seller commission and no platform fee. Whoever delivers an order is never paid by it.

### Revenue Router Order

The RevenueRouter applies a deterministic order: investors first, then one split of the rest.

```
Revenue input (offer currency, with the offer's projectId)
     │
     ▼
┌─────────────────────────────┐
│ 1. Investor cohorts         │ ← investment currency only: each collecting cohort
└─────────────────────────────┘     (general, or of the projectId) takes its share,
     │                              capped at what it may be paid now
     ▼
┌─────────────────────────────┐
│ 2. Positions                │ ← workShareBps of the rest, split by position points
└─────────────────────────────┘     (the worker pool: pull-based salaries)
     │
     ▼
┌─────────────────────────────┐
│ 3. Treasury                 │ ← the remainder, plus the work part when no
└─────────────────────────────┘     position is registered or a position is suspended
```

### Distribution Parameters

Read from ParamController (`getRevenuePolicy`), per community:

| Parameter | Meaning |
|-----------|---------|
| `investorShareCapBps` | Most of one sale that investor cohorts may take together: the general cohorts plus that sale's project cohorts (default 5000 = 50%) |
| `workShareBps` | Positions' part of what investors do not take; the treasury gets the rest (default 5000 = 50%) |

Each value is at most 10000. The cap is checked when a round is opened, against the shares already reserved; lowering it never touches existing cohorts. Rounding dust goes to the treasury.

### Cohort shares

A round declares `shareBps`: its share of sales for a fully raised target. While the round is open the whole share is reserved; after close the share is proportional to what was raised (`shareBps * raised / targetAmount`), and the cohort collects only on the money released so far (`shareBps * released / targetAmount`). A cohort is paid at most what it may be paid now; what it does not take goes to work and treasury. Sales in a currency other than the investment currency pay no cohort; there is no swap.

### Project tagging

An offer may carry a `projectId`. A sale of that offer pays the general cohorts (project 0) and the cohorts that financed that project; other projects' cohorts are not paid from it. The community decides which offers carry a project.

### Pull-based claims

The router does not push payments. Funds accrue as indices and are claimed by their owners:

| Claim | Who | Function |
|-------|-----|----------|
| Worker pay | Owner of a POSITION SBT | `claimPosition(tokenId, token, to)` |
| Investor recovery | Owner of an INVESTMENT SBT | `claimInvestment(tokenId, token, to)` |
| Treasury | The registered community treasury (Safe) only | `withdrawTreasury(token, amount, to)`, limited to the treasury accrual |

`withdrawTreasury` can only spend `_treasuryAccrual`; worker and investor entitlements live in separate indices and cannot be reached through it.

---

## 5. Investment Cohorts

### Cohort Structure

A cohort is one investment round with shared terms:

```solidity
enum Status { OPEN, COLLECTING, ENDED, FAILED }

struct Cohort {
    uint256 projectId;     // ProjectFactory project, 0 = the whole venture
    uint16 shareBps;       // share of sales for a fully raised target
    uint16 targetRoiBps;   // return target over invested capital (>= 10000), not a guarantee
    Status status;
    bool releasesStopped;  // unreleased money went back to investors
    address manager;
    bytes32 termsHash;     // hash of the plain-language terms and risk statement
    uint256 targetAmount;  // nobody invests above it
    uint256 minAmount;     // below it at the deadline the round fails
    uint256 raised;
    uint256 released;      // money delivered to the community so far
    uint256 recovered;     // revenue paid to this cohort so far
}
```

### Investing

- **Round**: `InvestmentCohortManager.invest(cohortId, amount, acceptedTermsHash, metadata)` holds the money in the round's escrow and mints an Investment SBT whose `weight` equals the amount. The investor must pass the round `termsHash`, i.e. accept the stated terms.
- **Close**: anyone closes the round once the target is reached or the deadline has passed. Below the minimum the round fails and investors withdraw everything. Otherwise tranche 0 is released to the treasury (the Safe registered as `treasuryVault`) and the cohort starts collecting.
- **Milestones**: a round has up to 8 tranches. Each later tranche is released by a milestone the community submits; without a majority objection by money raised, anyone finalizes it after the objection window. With a majority objection, an objector takes it to the ERC-792 arbitrator and pays. A ruling for the investors, or a milestone not submitted by its due date, stops releases and investors withdraw the **unreleased** part; released capital is never refundable. Until Kleros V2 is live on Base, the configured arbitrator is not an external jury.

### Return Target Mechanics

- **Recovery, not a guaranteed return**: the cohort receives its share of future sales up to `released * targetRoiBps / 10000` (the target on the money released so far); it ends once all its money has been released (or releases stopped) and that target is reached. If sales are insufficient, the target is not reached and the capital is lost in whole or in part.
- **Withdrawal**: an investor can withdraw only money still in escrow (a failed round, a ruling for the investors, or a missed due date). Otherwise the only recovery path is the revenue share.
- **Terms**: the terms hash is fixed when the round is created.
- **Routing**: payments to a cohort never exceed what it may be paid now; the excess goes to work and treasury.
- **Replacement**: the contracts that pay a cohort can be replaced only with the approval of every cohort that is still owed, by majority of money invested ([InvestorApproval](./contracts/InvestorApproval.md)).

Within a cohort, each investor's claim is proportional to the SBT `weight` over `raised`.

---

## 6. Position Revenue Participation

### Active Positions (the worker pool)

POSITION SBT holders receive a share of the positions pool, proportional to their points:

1. **Registration**: when a position application is approved, `PositionManager` registers the token in the router (`registerPosition`). A position earns only revenue routed **after** it joined: its index is snapshotted at registration.
2. **Accrual**: each sale adds to the positions index; a position's claimable amount is `points * (index - snapshot) / 1e18`.
3. **Claim**: the SBT owner calls `claimPosition` at any time.
4. **Unregistration**: when a position is closed, `unregisterPosition` settles what was earned and nothing accrues afterwards.

There is no separate salary vault, no fixed salary budget per period, and no token is minted as a salary.

```solidity
// Settled amount plus, while registered, the live accrual at the registered points
claimable = positionOwed + points * (positionsIndex - positionIndexPaid) / 1e18;
```

---

## 7. Economic Invariants

### Escrow

- What the buyer gets back plus what goes to the RevenueRouter always equals what the order paid.
- An order is paid out once, in the currency it was paid in.

### Revenue Integrity

- Every unit routed is allocated to a cohort, the positions pool or the treasury; rounding dust goes to the treasury.
- Tests cover solvency and bounded dust (`RevenueRouterInvariants.t.sol`).

### Investment Protection

- Cohort terms hash is fixed at creation.
- Cohorts never receive more than their return target, and the investor cap limits what investors take from each sale.
- Rounds keep the money in escrow and release it in tranches by milestones; unreleased capital can be withdrawn when releases stop.
- None of this guarantees any return.

### Governance Control

- Economic parameters are changed through the community's authority: governance in Governance-managed communities, the admin in Admin-managed staging communities.
- Role separation limits blast radius.

---

## 8. Token Flow Summary

```
┌──────────────────────────────────────────────────────────────────┐
│                        TOKEN FLOWS                               │
├──────────────────────────────────────────────────────────────────┤
│                                                                  │
│  Work Verification                                               │
│  ─────────────────                                               │
│  Worker → Engagement → Approved → MembershipToken + WORK SBT     │
│                                                                  │
│  Credential Issuance                                             │
│  ──────────────────                                              │
│  Applicant → Course → Course verifier approves → CREDENTIAL SBT  │
│                                                                  │
│  Position Lifecycle                                              │
│  ─────────────────                                               │
│  Applicant → Approved → POSITION SBT (revenue points)            │
│  Position → Closed SUCCESS → ROLE SBT (certified history)        │
│                                                                  │
│  Investment                                                      │
│  ──────────                                                      │
│  Investor → round escrow → INVESTMENT SBT (weight)               │
│  → tranches to the Safe by milestones                            │
│  → share of sales until the return target (no guarantee)         │
│                                                                  │
│  Revenue Distribution                                            │
│  ────────────────────                                            │
│  Storefront sale (offer currency) → RevenueRouter →              │
│    → Investor cohorts first (investors claim by weight)          │
│    → Positions pool (workers claim by points)                    │
│    → Treasury, the remainder (Safe withdraws)                    │
│                                                                  │
│  Payments                                                        │
│  ────────                                                        │
│  Buyer → purchase() in the offer currency → Marketplace escrow   │
│  → settled: RevenueRouter; refunded: back to the buyer           │
│                                                                  │
└──────────────────────────────────────────────────────────────────┘
```

---

## 9. Anti-Plutocracy Design

Shift limits capture of governance by capital:

| Traditional DAO | Shift DeSoc |
|----------------|-------------|
| Buy tokens, vote | Governance tokens are minted for verified work; the protocol never sells them |
| One whale can hold a majority | A holdings cap (33% by default) blocks any single holder from acquiring a controlling share |
| Investors get votes | Investment SBTs carry revenue weight, not votes |
| Speculation incentivized | Contribution incentivized |

**Key Mechanisms**:
- MembershipTokens are minted by approved engagements and the founder bootstrap.
- Holdings cap on mint and transfer, with a bootstrap threshold for small communities.
- 51% participation quorum.
- Verifier power comes from governance and elections, not staking.
- Investment SBTs for capital (separate from governance); Position SBTs for ongoing roles (revenue, not votes).

**Limits**: the token is transferable and delegation is unrestricted, so voting power can still be concentrated by voluntary delegation. Sybil resistance depends on the member-SBT gate, not on the cap.
