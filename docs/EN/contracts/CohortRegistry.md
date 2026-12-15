# CohortRegistry Contract

## Purpose & Role

The CohortRegistry stores a community's **investment cohorts**: groups of investors who put USDC into the community and recover a share of future sales until a **recovery target** is reached. The target is expressed in `targetRoiBps` (basis points of the invested capital, for example 15000 = 150%) and is **not a guarantee**: investors recover only what the sales routed to the cohort produce, may recover less than the target, can lose the whole amount, and cannot withdraw capital. See the [cohort investment guide](../guides/Cohort-Based-Investment-Guide.md).

The registry is bookkeeping only. It holds no funds. Capital goes straight to the community Safe (or to a staged-release escrow) through the [InvestmentCohortManager](InvestmentCohortManager.md), and revenue is paid from the [RevenueRouter](RevenueRouter.md).

One registry serves one community (`communityId` is immutable).

## Core Architecture

### Data Structure

```solidity
struct Cohort {
    uint256 id;
    uint256 communityId;
    uint16  targetRoiBps;     // recovery target in bps of invested capital (>= 10000); not a guarantee
    uint64  createdAt;
    uint64  startAt;          // optional start (0 = immediate)
    uint64  endAt;            // optional end/expiry (0 = none)
    uint32  priorityWeight;   // > 0; used only when the weighted priority scheme is on
    uint256 investedTotal;    // sum of investments (the claim weight base)
    uint256 recoveredTotal;   // revenue already paid to the cohort
    bool    active;           // true until the target is reached or governance deactivates it
    bytes32 termsHash;        // hash of the cohort terms / plain risk statement; must be non-zero
}
```

State: `cohorts`, `nextCohortId`, `investedBy[cohortId][investor]`, `cohortInvestors[cohortId]`, `investmentByToken[tokenId]` (amount recorded for each investment SBT), `tokenCohort[tokenId]`, and the list of active cohorts. There are no `termsURI` or investor-cap fields on chain: the terms are referenced by `termsHash`, and investor caps (`maxInvestors`, `minCommit`, `maxTotalCommit`) exist only on staged-release plans in the cohort manager.

## Key Functions & Logic

All state-changing functions are `restricted` (AccessManager); they are not `onlyTimelock`.

| Function | Role (access matrix) | Purpose |
| --- | --- | --- |
| `createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)` | ADMIN (Timelock in governance mode); `whenNotPaused` | Creates a cohort. Reverts if `targetRoiBps < 10000`, `priorityWeight == 0`, empty `termsHash`, or `endAt <= startAt` (when set). An active cohort needs a free slot. |
| `addInvestment(cohortId, investor, amount, tokenId)` | `COHORT_INVESTMENT_RECORDER_ROLE` (the cohort manager); `whenNotPaused` | Records an investment. Cohort must be active, and **closed to new money once it has recovered anything** (`recoveredTotal != 0`), so a late investor never claims revenue paid before joining. Sets `investmentByToken[tokenId] = amount`. |
| `markRecovered(cohortId, amount)` | `COHORT_REVENUE_ROUTER_ROLE` (the router); `whenNotPaused` | Adds to `recoveredTotal`; deactivates the cohort and emits `CohortCompleted` when `recoveredTotal >= investedTotal * targetRoiBps / 10000`. |
| `setCohortActive(cohortId, active)` | ADMIN | Manual toggle. Not paused: deactivating a cohort must work during a pause. |
| `activatePlanCohort(cohortId)` | `COHORT_INVESTMENT_RECORDER_ROLE` | Activates a staged-release tranche cohort without the active-cohort cap, so a release is never blocked. |
| `setParamController(address)` | ADMIN | Optional ParamController used for the active-cohort limit. |
| `pause()` / `unpause()` | ADMIN | Circuit breaker (below). |

Views: `getCohort`, `isCohortActive`, `getCohortCommunity`, `getActiveCohorts`, `getCohortInvestors`, `getInvestmentAmount(cohortId, investor)`, `getInvestmentAmountByToken(tokenId)`, `getUnrecoveredAmount`, `getCohortWeight(cohortId[, useWeights])`, `hasReachedTargetROI`, `getCohortROIProgress` (bps of the target, 10000 = target reached).

Events: `CohortCreated`, `InvestmentAdded`, `CohortPaid`, `CohortCompleted`, `ParamControllerUpdated`, plus `Paused`/`Unpaused`.

### Weights

- `getUnrecoveredAmount = investedTotal * targetRoiBps / 10000 - recoveredTotal` (0 when inactive).
- `getCohortWeight(cohortId, useWeights)` = `unrecovered x priorityWeight` when `useWeights` is true, otherwise `unrecovered`. The router passes `true` only when ParamController `COHORT_PRIORITY_SCHEME == 1`.
- The router advances each cohort's index by `paid / investedTotal`, and an investor's claim is `investmentByToken[tokenId] x index delta`, so the split inside a cohort is pro rata to the amount invested.

### Active-cohort limit

`MAX_INVESTOR_COHORTS_ACTIVE` (ParamController `setCohortParams`) is read on `createCohort(active=true)` and `setCohortActive(true)`: it reverts `Too many active cohorts` when the limit is reached. `0` means no limit. Staged-release tranche cohorts are exempt (`activatePlanCohort`).

## Pause (SHI-284)

`pause()` stops `createCohort`, `addInvestment` and `markRecovered`. `setCohortActive` stays available. While the registry is paused a router `routeRevenue` that has to mark an active cohort as recovered reverts as a whole.

## Integration Points

- **InvestmentCohortManager:** creates cohorts, records investments, activates tranche cohorts.
- **RevenueRouter:** reads active cohorts, unrecovered amounts and weights; calls `markRecovered`.
- **ValuableActionSBT / ValuableActionRegistry:** the investment SBT carries the cohort id and `weight`; the registry stores the amount behind each token.
- **ParamController:** cohort limits and priority scheme.

## Implementation Status

Implemented: cohort creation with immutable economic terms, investment recording, recovery tracking, auto-completion, weights, active-cohort limit, pause.

> **Planned ([SHI-289](https://linear.app/phantom-cortex/issue/SHI-289)):** on-chain investor caps for ordinary (non-staged) cohorts and a `termsURI` field are not implemented; the terms hash is the only on-chain reference.
