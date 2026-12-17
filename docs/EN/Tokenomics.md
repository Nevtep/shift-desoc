# Shift Token Economics

This document describes the token economics of the Shift DeSoc protocol, covering governance tokens, community currencies, soulbound credentials, and revenue distribution mechanisms.

> **Risk notice.** Nothing in this document is a promise of return. Investing in a community is a risk-bearing act and the capital can be lost in full. A cohort "recovery target" describes how revenue is routed to investors until the target is reached; it is not a guarantee, a yield, or a repayment obligation.

---

## Token Overview

Shift uses a multi-token model where each token serves a distinct purpose:

| Token | Type | Purpose | Transferable |
|-------|------|---------|--------------|
| **MembershipTokenERC20Votes** | ERC-20 (ERC20Votes) | Governance voting power | Yes (subject to the holdings cap) |
| **CommunityToken** | ERC-20 | Community currency, always backed 1:1 by a stablecoin (USDC on Base) | Yes |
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
3. The Engagements contract mints the action's `membershipTokenReward` to the worker (and the typed WORK SBT).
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
- **Historical snapshots**: vote weight is read at the proposal snapshot block (`getPastVotes`), so moving tokens after a proposal starts does not change its result.

### Governance Integration

- 1 token = 1 unit of voting power, delegated power counts in full.
- ShiftGovernor settings are the OpenZeppelin standard, changed only through the Governor's own setters via a proposal: voting delay 1 day, voting period 5 days, proposal threshold 0 (one value for every proposal, no tiering). Execution waits the community Timelock's own delay.
- **Quorum is 51%** (`Quorum(51)`) of the total supply at the snapshot, measured by **participation**: `For + Abstain` count towards quorum, `Against` does not. A proposal passes when quorum is reached and `For` is strictly greater than `Against`; without quorum it simply fails ("nobody voted" is not "against"). Communities deployed before this value can raise their quorum through a proposal (`updateQuorumNumerator`).
- Binary and multi-choice proposals are both supported; the multi-choice quorum is the participation of the voters.

---

## 2. CommunityToken (Community Currency)

### Purpose

CommunityToken is the community's own currency. It is **always backed 1:1** by a stablecoin (USDC on Base) held by the token contract; there is no unbacked mode. Because every unit is backed, it can never be created from nothing as a reward. It is the single payment token of the community storefront (see Marketplace).

### Token Properties

| Property | Value |
|----------|-------|
| Standard | ERC-20 |
| Backing | 1:1 stablecoin, deposited at mint |
| Decimals | Equal to the backing token's decimals (mint and redeem are 1:1 in raw units) |
| Transferable | Yes |
| Pausable | Yes: pause halts `mint`, `redeem` and `mintTo`; transfers are not frozen |

### Mint/Redeem Mechanism

```solidity
// Mint: deposit USDC, receive CommunityToken 1:1 (not paused, max supply enforced)
function mint(uint256 usdcAmount) external returns (uint256 tokensAmount);
//  - tokensAmount == USDC actually received (fee-on-transfer safe); reverts above maxSupply

// Redeem: burn CommunityToken, receive USDC minus the redemption fee
function redeem(uint256 tokenAmount) external returns (uint256 usdcAmount);
//  - fee = tokenAmount * feeBps / 10000, feeBps read from ParamController (FEE_ON_WITHDRAW), capped at 10%
//  - the fee is sent to the community treasury; reverts when reserves are below tokenAmount

// Authority issuance: restricted; the caller deposits the matching USDC 1:1
function mintTo(address to, uint256 amount) external;
```

Outsiders can enter in one transaction through the Marketplace (`purchaseWithBacking`, see Flows): the Marketplace pulls the stablecoin, mints community tokens 1:1 into its own escrow and creates the order.

### Use Cases

- **Storefront payments**: every Marketplace offer is paid in the community token.
- **Housing reservations**: reserved through a Marketplace offer, paid in community tokens.
- **Redemption**: any holder can redeem 1:1 into USDC (minus the redemption fee that goes to the treasury).

### Safety Features

- **Reserve invariant**: `USDC.balanceOf(contract) >= totalSupply()` at all times; it is covered by a Foundry invariant test (`CommunityTokenInvariant.t.sol`).
- **Pause**: governance (or the admin in Admin-managed mode) can pause mint/redeem/authority issuance. Fund-handling modules (RevenueRouter, Marketplace, HousingManager, CohortRegistry, InvestmentCohortManager, CommerceDisputes) have their own pause switch.
- **No reward minting**: `mintTo` requires a matching deposit, so the reserve is never diluted.

---

## 3. ValuableActionSBT (Soulbound Credentials)

### Purpose

Non-transferable tokens representing verified contributions, credentials, roles and investment participation.

### Token Types

```solidity
enum TokenKind {
    WORK,        // One-shot task completion (bounties, deliverables)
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
| Closing | An SBT is closed by stamping `endedAt` (position closure, engagement revocation); it is not burned |
| Data | `kind`, `communityId`, `points` (WORK/POSITION), `weight` (INVESTMENT), `cohortId`, `issuedAt`, `endedAt`, `closeOutcome`, `verifier` |

### Issuance Paths

| SBT Type | Issued By | Trigger |
|----------|-----------|---------|
| WORK | Engagements | Approved one-shot engagement (and verification credits) |
| CREDENTIAL | CredentialManager | The course verifier or the general approver approves an application |
| POSITION | PositionManager | An authorized approver approves a position application; the position is registered in the RevenueRouter |
| ROLE | PositionManager | Position closed with SUCCESS outcome |
| INVESTMENT | InvestmentCohortManager | Investor enters a cohort (`invest`) or a staged-release tranche is released |

### Points and Weight

- WORK and POSITION tokens carry `points`. Position points are the worker's share of the revenue pool (see section 4).
- INVESTMENT tokens carry a `weight` equal to the amount invested. The weight drives the investor's share of the cohort recovery, not governance.
- Points do not decay over time: no decay mechanism exists in the contracts.

### Access Control

- **Minting**: only authorized module contracts through the ValuableActionRegistry (Engagements, CredentialManager, PositionManager, InvestmentCohortManager).
- **Revocation**: approved engagements of revocable action types can be revoked by governance (the SBT is closed, the membership tokens it minted are burned, or what is left of them). Credentials can be revoked by governance.
- **Metadata updates**: manager contracts only.

---

## 4. Revenue Distribution

### Where revenue comes from

Every storefront sale is routed **100% to the RevenueRouter**. The community is the seller: there are no third-party sellers, no seller commission and no platform fee. The offer's operator only fulfils the order and is never a payee.

### Revenue Router Waterfall

The RevenueRouter applies a deterministic waterfall with minimum guarantees and a remainder:

```
Revenue input (community token)
     │
     ▼
┌─────────────────────────────┐
│ 1. Treasury minimum         │ ← minTreasuryBps of the amount
└─────────────────────────────┘
     │
     ▼
┌─────────────────────────────┐
│ 2. Positions minimum        │ ← minPositionsBps, split by position points
└─────────────────────────────┘     (the worker pool: pull-based salaries)
     │
     ▼
┌─────────────────────────────┐
│ 3. Investor pool            │ ← the remainder, to active cohorts
└─────────────────────────────┘     (capped at what each cohort still needs)
     │
     ▼
┌─────────────────────────────┐
│ 4. Spillover                │ ← unallocated amounts, per spilloverTarget
└─────────────────────────────┘
```

### Distribution Parameters

Read from ParamController (`getRevenuePolicy`), per community:

| Parameter | Meaning |
|-----------|---------|
| `minTreasuryBps` | Minimum share routed to the treasury (default 2500 = 25%) |
| `minPositionsBps` | Minimum share routed to the worker pool (default 2500 = 25%) |
| `spilloverTarget` | Where unallocated amounts go: 0 = positions, 1 = treasury (default), 2 = split |
| `spilloverSplitBpsToTreasury` | Treasury share when the target is split (0 means 50/50) |

`minTreasuryBps + minPositionsBps` cannot exceed 10000. The investor pool is whatever remains after the two minimums, not a configured percentage. Rounding dust goes to the treasury.

### Spillover Rules

Whatever the investor pool cannot absorb (no active cohorts, or every cohort already at its target), plus the position share when no position is registered, is the **spillover pool**:

| `spilloverTarget` | Behavior |
|-------------------|----------|
| 0 | Accrued to the active position holders by points |
| 1 | Accrued to the treasury |
| 2 | Split between treasury and positions (`spilloverSplitBpsToTreasury`) |

If the target sends funds to positions but no position is registered, those funds fall back to the treasury. A sale never reverts because of the spillover path.

### Cohort tag

An offer may carry a `cohortTag`. When the tag points to an active cohort that still needs revenue, that cohort has first claim on the investor-pool share (up to what it needs); the rest of the pool is split among the other cohorts. A stale or invalid tag is treated as 0 and never reverts the sale.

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

Investment cohorts group investors with shared terms:

```solidity
struct Cohort {
    uint256 id;
    uint256 communityId;
    uint16 targetRoiBps;      // recovery target in bps of invested capital (>= 10000), not a guarantee
    uint64 createdAt;
    uint64 startAt;           // stored; not enforced
    uint64 endAt;             // 0 = none; investing after it reverts
    uint32 priorityWeight;    // > 0
    uint256 investedTotal;    // capital invested in this cohort
    uint256 recoveredTotal;   // revenue routed to this cohort so far
    bool active;
    bytes32 termsHash;        // hash of the plain-language terms and risk statement
}
```

### Investing

- **Direct entry**: `InvestmentCohortManager.invest(cohortId, amount, acceptedTermsHash, metadata)` transfers the USDC straight to the community treasury (the Safe registered as `treasuryVault`) and mints an Investment SBT whose `weight` equals the amount. The investor must pass the cohort `termsHash`, i.e. accept the stated terms. The manager never holds the capital.
- **Staged release**: for a plan, investors `commit` into escrow held by the manager and nothing is minted yet. When commitments close, tranche 0 is released to the treasury; each later tranche is released only after its milestone is approved (by investor vote weighted by commitment, by a designated attestor, or both, per plan mode). At each release the tranche's cohort is activated and the investor SBTs are issued. If a milestone fails or the plan deadline passes, governance can enable refunds of the **unreleased** part; released capital is never refundable. Plans allow 2 to 8 tranches and up to 20 investors.
- A cohort closes to new investment once it has received its first revenue.
- Ordinary `invest` has no per-investor caps; caps exist only as plan parameters (`minCommit`, `maxTotalCommit`, `maxInvestors`).

### Recovery Target Mechanics

- **Recovery, not a guaranteed return**: the cohort receives a share of future sales until `recoveredTotal >= investedTotal * targetRoiBps / 10000`, then it deactivates. If sales are insufficient, the target is not reached and the capital is lost in whole or in part.
- **No withdrawal**: an investor cannot withdraw invested capital. The only recovery path is the revenue waterfall, and the only exception is the unreleased escrow of a staged plan.
- **Terms**: the terms hash is fixed when the cohort is created.
- **Routing**: payments to a cohort never exceed what it still needs; the excess stays in the pool and spills over.

### Weight Calculation

The investor-pool share is split among active cohorts by the configured scheme (`COHORT_PRIORITY_SCHEME` in ParamController):

```solidity
function getCohortWeight(uint256 cohortId, bool useWeights) returns (uint256) {
    uint256 unrecovered = targetTotal - recoveredTotal;   // 0 when inactive
    if (unrecovered == 0) return 0;
    return useWeights ? unrecovered * priorityWeight : unrecovered;
}
```

Scheme 0 splits by unrecovered amount; scheme 1 multiplies by `priorityWeight`. Within a cohort, each investor's claim is proportional to the SBT `weight` over `investedTotal`.

---

## 6. Position Revenue Participation

### Active Positions (the worker pool)

POSITION SBT holders receive a share of the positions pool, proportional to their points:

1. **Registration**: when a position application is approved, `PositionManager` registers the token in the router (`registerPosition`). A position earns only revenue routed **after** it joined: its index is snapshotted at registration.
2. **Accrual**: each sale adds to the positions index; a position's claimable amount is `points * (index - snapshot) / 1e18`.
3. **Claim**: the SBT owner calls `claimPosition` at any time.
4. **Unregistration**: when a position is closed, `unregisterPosition` settles what was earned and nothing accrues afterwards.

This pull-based pool replaces the old "salary vault" idea: there is no separate vault, no fixed salary budget per period, and the community token is never minted as a salary.

```solidity
// Settled amount plus, while registered, the live accrual at the registered points
claimable = positionOwed + points * (positionsIndex - positionIndexPaid) / 1e18;
```

---

## 7. Economic Invariants

### Collateralization

- CommunityToken stablecoin backing >= 100% of supply at all times.
- Redemptions cannot exceed backing.

### Revenue Integrity

- Every unit routed is allocated to the treasury, the positions pool, a cohort, or the spillover target; rounding dust goes to the treasury.
- Tests cover solvency and bounded dust (`RevenueRouterInvariants.t.sol`).

### Investment Protection

- Cohort terms hash is fixed at creation.
- Cohorts never receive more than their recovery target.
- Staged plans release capital only after approved milestones; unreleased capital can be refunded.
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
│  Investor → USDC to the Safe → INVESTMENT SBT (weight)           │
│  → share of sales until the recovery target (no guarantee)       │
│                                                                  │
│  Revenue Distribution                                            │
│  ────────────────────                                            │
│  Storefront sale (community token) → RevenueRouter →             │
│    → Treasury minimum (Safe withdraws)                           │
│    → Positions pool (workers claim by points)                    │
│    → Investor pool (investors claim by weight)                   │
│    → Spillover per policy                                        │
│                                                                  │
│  Payments                                                        │
│  ────────                                                        │
│  USDC → mint() / purchaseWithBacking() → CommunityToken          │
│  → Marketplace offer; CommunityToken → redeem() → USDC           │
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
