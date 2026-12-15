# Cohort-Based Investment Guide

## Overview

A **cohort** is a group of investors who fund a community and recover part of their capital from the community's future sales, in a fixed priority order, until a **recovery target** is reached.

> **Risk statement (read first).** There is **no guaranteed return**. Investors recover only what future sales route to their cohort; the amount can be lower than the target, slower than expected, or zero, and the whole capital can be lost. Invested capital **cannot be withdrawn** by the investor. The only refund in the system is governance-enabled and covers capital that was never released from a staged-release escrow (see below). Nothing in this guide is a forecast, a yield or financial advice.

The contracts: [InvestmentCohortManager](../contracts/InvestmentCohortManager.md) (entry and escrow), [CohortRegistry](../contracts/CohortRegistry.md) (cohort data), [RevenueRouter](../contracts/RevenueRouter.md) (waterfall and claims).

## How a cohort works

1. **Creation.** Governance (or the admin in Admin-managed mode) creates a cohort with a recovery target (`targetRoiBps`, for example 12000 = 120% of the invested capital, minimum 10000), a `priorityWeight`, a `termsHash` (the plain risk statement and terms, hashed) and an optional `startAt`/`endAt` schedule. The economic terms cannot change after creation.
2. **Entry.** The investor accepts the terms hash and calls `invest(cohortId, amount, acceptedTermsHash, metadata)`. The USDC goes **straight to the community treasury Safe** in the same transaction (the contract never holds it) and the investor receives an INVESTMENT SBT whose `weight` equals the amount invested. The SBT carries revenue weight, not governance power. A cohort closes to new investment as soon as it has recovered anything, so nobody joins late and claims revenue paid before they entered.
3. **Revenue.** Every sale of the community storefront is paid in the community token and routed to the RevenueRouter, which applies the waterfall below.
4. **Claims.** Investors pull what they are owed with `claimInvestment(tokenId, token, to)`. Nothing is pushed.
5. **Completion.** When a cohort's recovered total reaches its target, it deactivates and later revenue skips it.

## Revenue waterfall

For each sale, using the community policy from ParamController (`minTreasuryBps`, `minPositionsBps`, spillover target):

1. **Treasury minimum** (`amount x minTreasuryBps / 10000`) goes to the treasury accrual.
2. **Worker minimum** (`amount x minPositionsBps / 10000`) goes to the worker pool, shared by position points (this is how salaries are paid; there is no separate payroll vault).
3. **Investor pool** is whatever remains. It goes to the active cohorts, each capped at what it still has to recover.
4. **Spillover** (unused investor pool, for example when no cohort is active) follows the policy: to positions, to the treasury, or split.

The split percentages are community decisions in ParamController. A new community starts at 25% treasury, 25% positions, with spillover to the treasury. There is no `investorsBps` parameter: the investor pool is the remainder.

### Priority between cohorts

Cohort priority is set by `COHORT_PRIORITY_SCHEME` (ParamController cohort params):

- `0` (default): the pool is split pro rata by each cohort's **unrecovered amount**.
- `1`: pro rata by `unrecovered x priorityWeight`.

An offer can carry a **`cohortTag`**: a sale of that offer pays the tagged cohort first (up to its unrecovered amount) and the rest follows the scheme above. Use it, for example, when a community lists the product that a specific cohort financed. The tag never changes the treasury or worker shares, and an invalid or already recovered tag is ignored.

`MAX_INVESTOR_COHORTS_ACTIVE` limits how many cohorts can be active at once (0 = no limit).

### Illustration of the mechanics

Policy 25% treasury, 25% positions, one active cohort, a sale of 1000 community tokens: 250 to the treasury, 250 to workers by points, 500 to the cohort up to its unrecovered amount. If the cohort needs only 200 more, 200 goes to it and the other 300 spills over by policy. When the target is reached the cohort stops receiving revenue. The numbers show how the split works; they are not a projection, and revenue may be lower or arrive later than any plan assumes.

## Staged release of invested capital (optional)

A cohort can opt into a **staged-release plan** that protects investors without guaranteeing a return. Capital is not sent to the Safe at entry. Investors `commit` it into escrow in the InvestmentCohortManager; the first tranche is released when commitments close, and each further tranche is released only after a milestone is validated by the committed investors (weighted by commitment), a configured attestor, or both. If a milestone fails, or the plan deadline passes, governance can enable a refund of the capital that was never released. Capital already released is not refundable. Plans have 2 to 8 tranches and at most 20 investors. See [InvestmentCohortManager](../contracts/InvestmentCohortManager.md) for the exact rules.

## Configuring cohorts and policy

- **Cohort parameters** on chain: `targetRoiBps`, `priorityWeight` (greater than 0), `termsHash`, `startAt`, `endAt`, `active`. The older `maxInvestors`, `minInvestment`, `maxTotalRaise` and `termsURI` fields do not exist for ordinary cohorts. Keep the terms document off-chain and anchor it with `termsHash`.

> **Planned ([SHI-289](https://linear.app/phantom-cortex/issue/SHI-289)):** investor caps (maximum investors, minimum investment, maximum raise) for ordinary cohorts. Staged-release plans already enforce `maxInvestors`, `minCommit` and `maxTotalCommit`.

- **Revenue policy** in ParamController: `minTreasuryBps + minPositionsBps` must not exceed 10000; spillover target 0 = positions, 1 = treasury, 2 = split.
- **Pausing:** governance can pause the router, the cohort manager (including the escrow) and the registry independently. Claims, entries and releases stop while paused; funds do not move by themselves.

## Developer notes

- Entry: `InvestmentCohortManager.invest` (or `commit` for staged plans); events `InvestorEntered`, `InvestmentIssued`, `Committed`, `TrancheReleased`.
- The investment SBT is read through ValuableActionSBT; the registry exposes `getInvestmentAmountByToken(tokenId)` and `getInvestmentAmount(cohortId, investor)`.
- Claimable amount: `RevenueRouter.getClaimableInvestment(tokenId, token)`.
- Progress views: `CohortRegistry.getUnrecoveredAmount`, `getCohortROIProgress` (bps of the target) and `hasReachedTargetROI`. There are no projection or "months to completion" views and none should be built from them; progress is what has been recovered so far.
- The router distributes the community token. Investors who want USDC redeem it 1:1 (minus the redemption fee) through `CommunityToken.redeem`.

## What the system does and does not do

- It does: put investor capital in the community treasury Safe, record a proportional claim, route a share of future sales to cohorts in priority order, stop paying a cohort once its target is reached, optionally release capital in stages against milestones.
- It does not: guarantee or promise any return, let an investor withdraw, pay interest, or return capital on a schedule. Products that promise "put money in for a while and get it back" are a different, out-of-scope system.
- Converting treasury USDC into real-world spending is an external process (proposal, TreasuryAdapter validation, Safe execution, transfer to an off-ramp account); see the [Safe Treasury guide](Safe-Treasury.md).
