# CohortRegistry Contract

## Purpose & Role

The CohortRegistry stores a community's **investment cohorts**. Investor cohorts are revenue-based financing: each cohort buys a **fixed share of sales** (`shareBps`) until it recovers its **return target** (`targetRoiBps`, basis points of the invested capital, for example 15000 = 150%). The target is **not a guarantee**: investors recover only what sales in the investment currency produce, may recover less than the target, can lose the whole amount, and cannot withdraw capital once it was released to the community. See the [cohort investment guide](../guides/Cohort-Based-Investment-Guide.md).

One raise round is one cohort, however many milestones it has. The registry is data only: it holds no funds and splits no sales. Money is held in escrow and released by the [InvestmentCohortManager](InvestmentCohortManager.md); sales are split and claims paid by the [RevenueRouter](RevenueRouter.md).

One registry serves one community (`communityId` is immutable).

## Core Architecture

### Data Structure

```solidity
enum Status { NONE, OPEN, COLLECTING, ENDED, FAILED }

struct Cohort {
    uint256 projectId;     // ProjectFactory project id, 0 = the whole venture
    uint16  shareBps;      // share of sales declared for a fully raised target
    uint16  targetRoiBps;  // return target over invested capital (>= 10000); not a guarantee
    Status  status;
    bool    releasesStopped; // unreleased money went back to investors: it no longer counts
    address manager;       // cohort manager that created it and finishes it
    bytes32 termsHash;
    uint256 targetAmount;  // nobody can invest above it
    uint256 minAmount;     // below it at the deadline the round fails
    uint256 raised;
    uint256 released;      // money already delivered to the community
    uint256 recovered;     // paid to investors so far
}
```

- `OPEN`: the round is raising. The whole `shareBps` is reserved against the community cap; nothing is collected.
- `COLLECTING`: the round closed. The cohort collects on what was released.
- `ENDED`: the cohort recovered its target on everything that will ever be released. Its share goes back to work and treasury.
- `FAILED`: the round did not reach its minimum by the deadline.

State: `investedBy[cohortId][investor]`, `investmentByToken[tokenId]`, `tokenCohort[tokenId]`, the list of active cohorts (OPEN or COLLECTING), `nextCohortId`, and the three addresses that may write: `revenueRouter`, `cohortManager` and `investorApproval`.

### Shares

- `reservedBps(cohortId)`: the share held against the cap. The whole `shareBps` while OPEN; after close, proportional to the money the community keeps (`shareBps x raised / targetAmount`, or `released` instead of `raised` once releases stopped). A cohort that raised half of its target holds half of its share. It is rounded up to whole basis points, so the exact shares cohorts collect never add up past the cap.
- `collectingBps(cohortId)`: the share collected today, proportional to what was released (`shareBps x released / targetAmount`). Each released tranche raises it. It is floored to whole basis points for display; `collecting(projectId)` returns the exact share (basis points times `SHARE_SCALE` = 1e18), so a small share of a partly released round still collects.
- `payableNow(cohortId)`: the most the router may pay now, the return target on what was released minus what was paid.
- `owedTotal(cohortId)`: what is still owed at the return target, counting money not yet released. It is the weight used by [InvestorApproval](InvestorApproval.md).

### Community cap

`INVESTOR_SHARE_CAP_BPS` (ParamController) caps the total share committed to investors **per sale**: general cohorts (`projectId == 0`) plus the cohorts of the sale's project. `createCohort` reserves the new cohort's whole share and reverts `InvestorShareCapExceeded` when any sale would exceed the cap (a general cohort is checked against the project with the most reserved). What a round did not raise is freed at close; a failed round or stopped releases free the rest. Lowering the cap does not touch cohorts that already exist.

## Key Functions & Logic

| Function | Who may call | Purpose |
| --- | --- | --- |
| `createCohort(projectId, shareBps, targetRoiBps, targetAmount, minAmount, termsHash)` | `COHORT_INVESTMENT_RECORDER_ROLE` **and** the stored `cohortManager`; `whenNotPaused` | Opens a cohort (OPEN) and reserves its share against the cap. Reverts on a zero share, `targetRoiBps < 10000`, `minAmount > targetAmount`, an empty `termsHash`, the cap, or `MAX_INVESTOR_COHORTS_ACTIVE`. |
| `addInvestment(cohortId, investor, amount, tokenId)` | Role 2 and the cohort's own manager; `whenNotPaused` | Records an investment held in escrow. Reverts above `targetAmount`. |
| `closeRound(cohortId)` / `failRound(cohortId)` | Role 2 and the cohort's own manager | OPEN to COLLECTING (raised >= minimum), or OPEN to FAILED. |
| `release(cohortId, amount)` | Role 2 and the cohort's own manager | A tranche reached the community; the cohort collects on it from now on. |
| `stopReleases(cohortId)` | Role 2 and the cohort's own manager | A milestone was not met or not submitted: what was not released goes back to investors and stops counting. |
| `markRecovered(cohortId, amount)` | `COHORT_REVENUE_ROUTER_ROLE` **and** the stored `revenueRouter`; `whenNotPaused` | Records a payment, never above `payableNow`. Ends the cohort when it reached its target on everything that will be released. |
| `setInvestorApproval(address)` | ADMIN | Set once. |
| `setRevenueRouter(address)` / `setCohortManager(address)` | ADMIN, plus investor approval | The first setting is free. Later replacements pass only when `InvestorApproval.isApproved` says every owed cohort approved that exact address. |
| `setParamController(address)` | ADMIN | Policy source for the cap and the active-cohort limit. |
| `pause()` / `unpause()` | ADMIN | Circuit breaker (below). |

A role alone is not enough: only the exact router and cohort manager addresses stored here can record payments and investments, and each cohort finishes with the manager that created it, so replacing the manager affects new rounds only. There is no manual deactivation: a funded cohort that is still owed cannot be switched off.

Views: `getCohort`, `getActiveCohorts`, `reservedFor(projectId)`, `reservedBps`, `collectingBps`, `payableNow`, `owedTotal`, `owedTo(cohortId, investor)`, `collecting(projectId)` (the cohorts a sale of that project pays, with their share, cap and claim divisor), `getInvestmentAmountByToken`.

Events: `CohortCreated`, `InvestmentAdded`, `RoundClosed`, `RoundFailed`, `ShareReleased`, `ReleasesStopped`, `CohortPaid`, `CohortCompleted`, `RevenueRouterUpdated`, `CohortManagerUpdated`, `InvestorApprovalSet`, `ParamControllerUpdated`, plus `Paused`/`Unpaused`.

### Active-cohort limit

`MAX_INVESTOR_COHORTS_ACTIVE` (ParamController `setCohortParams`) limits how many cohorts are raising or collecting at the same time. `0` means no limit.

## Pause (SHI-284)

`pause()` stops `createCohort`, `addInvestment` and `markRecovered`. While the registry is paused a router `routeRevenue` that has to pay a collecting cohort reverts as a whole.

## Integration Points

- **InvestmentCohortManager:** creates cohorts, records investments, closes, fails, releases and stops rounds.
- **RevenueRouter:** reads `collecting(projectId)` and calls `markRecovered`.
- **InvestorApproval:** reads `owedTotal`, `investedBy` and `raised` to count approvals and objections per cohort.
- **ValuableActionSBT / ValuableActionRegistry:** the investment SBT carries the cohort id; the registry stores the amount behind each token.
- **ParamController:** `INVESTOR_SHARE_CAP_BPS` and the active-cohort limit.

## Implementation Status

Implemented: rounds as cohorts with a fixed share, proportional reservation against the per-sale cap, release-based collection, recovery tracking, exact-address writers, investor-approved replacement of the router and cohort manager, pause.
