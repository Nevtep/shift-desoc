# Cohort-Based Investment Guide

## Overview

A **cohort** is a group of investors who fund a community through one **raise round** and buy a **fixed share of the community's sales** until they recover a **return target**. This is revenue-based financing: one round is one cohort, however many milestones it has.

> **Risk statement (read first).** There is **no guaranteed return**. Investors recover only what future sales in the investment currency pay to their cohort; the amount can be lower than the target, slower than expected, or zero, and the whole capital can be lost. Money released to the community **cannot be withdrawn** by the investor. Investors withdraw only money still held in the round's escrow: when the round fails, when the jury rules a milestone for the investors, or when a milestone is not submitted by its due date. Nothing in this guide is a forecast, a yield or financial advice.

The contracts: [InvestmentCohortManager](../contracts/InvestmentCohortManager.md) (rounds, escrow, milestones, jury), [CohortRegistry](../contracts/CohortRegistry.md) (cohort data and the community cap), [RevenueRouter](../contracts/RevenueRouter.md) (sale split and claims), [InvestorApproval](../contracts/InvestorApproval.md) (investor approvals and objections).

## How a round works

1. **Opening.** Governance (or the admin in Admin-managed mode) opens a round with `createRound`. The terms are fixed at creation: the **share of sales** for a fully raised target (`shareBps`), the **return target** (`targetRoiBps`, for example 12000 = 120% of the invested capital, minimum 10000), the **target amount**, the **minimum**, the **deadline**, an optional `ProjectFactory` project, the tranches and, for each milestone after the first tranche, its **due date** and description. The whole share is reserved against the community cap.
2. **Investing.** The investor accepts the terms hash and calls `invest(cohortId, amount, acceptedTermsHash, metadata)`. The money goes into the round's **escrow**; nobody can invest above the target. The INVESTMENT SBT is minted at once, with a `weight` equal to the amount invested. The SBT carries revenue weight, not governance power.
3. **Closing.** Once the target is reached or the deadline passed, **anyone** calls `closeRound`.
   - Below the minimum the round **fails**: every investor withdraws everything with `withdraw`, the SBT is marked ended and the reserved share is freed.
   - Otherwise the round closes. No money reaches the community before this point. Tranche 0 is released to the treasury and the cohort starts collecting. What the round did not raise is freed from the cap.
4. **Milestones.** With several tranches, each met milestone releases the next tranche and raises the share the cohort collects (see below).
5. **Revenue.** Every sale of the community store is routed to the RevenueRouter. In the investment currency, investors are paid first.
6. **Claims.** Investors pull what they are owed with `claimInvestment(tokenId, token, to)`. Nothing is pushed.
7. **Completion.** When the cohort recovers its target on everything released, it ends and its share goes back to work and treasury.

A **direct investment** is a round with a single tranche, released at close. There is no other path that pays the community on investment, and closing a round loops over no investors, so rounds have no investor cap.

## Milestones and the jury

Each milestone has a due date set when the round is created.

1. The community submits the milestone (`submitMilestone`) before its due date. This opens the objection window declared in the terms.
2. With no majority objection when the window ends, the milestone is **met**: anyone calls `finalizeMilestone` and the next tranche is released.
3. Investors object with `objectMilestone`, weighted by what they invested. When a **majority of the cohort** objects, the burden of proof moves to the objectors: they take it to the **jury** with `requestArbitration` and pay the arbitration fee. If nobody does within 30 days of the objection, the milestone is met.
4. The jury answers one question with two choices: release the funds to the community (ruling 1) or rule for the investors (ruling 2). **Ruling 2** opens refunds; any other ruling, or no ruling within 90 days of the request, counts for the community and releases the tranche.
5. A milestone **not submitted by its due date** lets every investor withdraw what was not released, with no one's permission.

A milestone submitted on time follows this path even if its due date passes while it is under objection or at the jury. Investors cannot leave by objecting alone, and the community cannot keep money for a milestone judged not met. When refunds open, each investor withdraws their part of what was not released; the cohort keeps collecting on what was released, with its share and target reduced to that amount.

The jury follows the ERC-792 arbitrator standard used by commerce disputes, with a configurable arbitrator address. **A round with milestones cannot be created while no arbitrator is configured.**

> **Arbitrator status.** Kleros Court V2 is the target jury, but it has no published gateway on Base or Base Sepolia yet. Until then the arbitrator address holds whatever contract the community configures, and that contract **is not an external jury**. Investors must be told so in the investment terms.

## How sales pay cohorts

For each sale, using the community policy from ParamController (`INVESTOR_SHARE_CAP_BPS`, `WORK_SHARE_BPS`):

1. **Investors first, in the investment currency only.** Each collecting cohort that is general or belongs to the sale's project takes its share of the sale, capped at what it may be paid now (its target on what was released, minus what it was paid).
2. **The rest** is split by `WORK_SHARE_BPS` between the worker pool (shared by position points; this is how salaries are paid) and the treasury. With no active positions, the work part goes to the treasury.

A cohort's share is **proportional to the money raised**: a round that raised half of its target collects half of its share. It is collected only on what was **already released**: a round with three equal tranches collects a third of its share after close, two thirds after the first milestone, and all of it after the second.

**Community cap.** `INVESTOR_SHARE_CAP_BPS` limits the total share committed to investors **per sale**: general cohorts plus the cohorts of that offer's project. A round that would exceed it cannot be created. Lowering the cap does not touch existing cohorts.

**Projects.** A round declares a `ProjectFactory` project, or none when it covers the whole venture. Store offers carry a project too: a sale of a project's offer pays that project's cohorts and the general ones. A project can have several cohorts, and closing or cancelling a project does not change what its investors are owed.

**Currencies.** The community approves the currencies its store accepts; each offer is priced in one of them, by default the investment currency. Cohorts earn only from sales in the investment currency; there is no swap, and sales in other currencies go to work and treasury. While any cohort is owed, a new currency opens an objection window (`CURRENCY_OBJECTION_WINDOW`, default 7 days, 1 to 30 days); it is blocked when a majority of any one cohort objects, and silence passes.

`MAX_INVESTOR_COHORTS_ACTIVE` limits how many cohorts can be raising or collecting at once (0 = no limit).

### Illustration of the mechanics

Work share 50%, one general cohort that raised its full target for a 10% share, all tranches released, a sale of 1000 in the investment currency: 100 to the cohort, then 450 to workers by points and 450 to the treasury. If the cohort may be paid only 40 more, it takes 40 and the other 960 is split 480/480. The same sale in another currency pays the cohort nothing. The numbers show how the split works; they are not a projection, and revenue may be lower or arrive later than any plan assumes.

## Replacing the contracts that pay investors

While investors are owed money, replacing the RevenueRouter or the InvestmentCohortManager needs the **express approval of every owed cohort**, each by a majority of its own weight (what is still owed at the return target). Silence does not pass, open rounds count, and the admin phase is locked too. Investors cannot propose; they approve one exact address with `InvestorApproval.approve`. The change is a normal governance proposal: without approval its execution fails and stays executable later without a new vote. With no investors owed, governance decides alone. The Marketplace keeps its own router address and asks the approval contract before changing it.

## Limits to state in the investment terms

The terms document hashed into the round must say plainly:

- There is no guaranteed return and the whole capital can be lost.
- The community chooses which offers carry a project tag and can sell outside the protocol.
- A community could move sales to another currency and reduce what investors recover.
- Governance can replace other modules through proposals.
- A cohort that never recovers keeps its share.
- Whoever holds the majority of a cohort decides its approvals, and during an open round the community can invest alongside the other investors.
- Whether the configured arbitrator is an external jury (until Kleros V2 is live on Base, it is not).

## Configuring rounds and policy

- **Round terms** on chain: `projectId`, `shareBps`, `targetRoiBps`, `targetAmount`, `minAmount`, `deadline`, `objectionWindow`, `documentHash`, `trancheBps` (1 to 8 tranches, summing to 10000), `dueDates` and `milestoneHashes`. Keep the terms document off-chain and anchor it with `documentHash`; investors accept the hash of all the terms plus the arbitrator.
- **Revenue policy** in ParamController: `setRevenuePolicy(communityId, investorShareCapBps, workShareBps)`; defaults 5000 and 5000, set in the deploy wizard or with the `INVESTOR_SHARE_CAP_BPS` and `WORK_SHARE_BPS` environment variables, and changeable by governance.
- **Arbitrator:** `InvestmentCohortManager.setArbitrator(address, extraData)`; at deploy, the optional `INVESTMENT_ARBITRATOR` environment variable. Open rounds keep the arbitrator they were created with.
- **Pausing:** governance can pause the router, the cohort manager and the registry independently. Investing, closing, withdrawals, releases and claims stop while paused; objections, jury requests and rulings stay available; funds do not move by themselves and deadlines are not extended.

## Developer notes

- Rounds: `createRound`, `invest`, `closeRound`, `withdraw`, `submitMilestone`, `objectMilestone`, `requestArbitration`, `finalizeMilestone`; events `RoundCreated`, `Invested`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneObjected`, `MilestoneDisputed`, `MilestoneResolved`, `RefundOpened`, `Withdrawn`.
- Views: `InvestmentCohortManager.getRound`, `getMilestone`, `escrowOf`, `arbitrationCost`; `CohortRegistry.getCohort`, `collectingBps`, `payableNow`, `owedTotal`, `owedTo`, `reservedFor(projectId)`.
- Claimable amount: `RevenueRouter.getClaimableInvestment(tokenId, token)`. There are no projection or "months to completion" views and none should be built from them; progress is what has been recovered so far.

## What the system does and does not do

- It does: hold investor money in escrow until the round closes, release it in tranches as milestones are met, let a jury settle objected milestones, give each cohort a fixed share of investment-currency sales until its target is reached, and protect investors against replacement of the contracts that pay them.
- It does not: guarantee or promise any return, pay interest, return released capital, or swap other currencies into the investment currency. Products that promise "put money in for a while and get it back" are a different, out-of-scope system.
- Converting treasury funds into real-world spending is an external process (proposal, TreasuryAdapter validation, Safe execution, transfer to an off-ramp account); see the [Safe Treasury guide](Safe-Treasury.md).
