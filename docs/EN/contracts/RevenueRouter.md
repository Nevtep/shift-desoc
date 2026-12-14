# RevenueRouter Contract

## Purpose & Role

The RevenueRouter is the community's **pull-based revenue waterfall and worker pool**. Every sale of the community storefront ([Marketplace](Marketplace.md)) is paid in the community token and routed here in full. The router splits it between the **treasury**, the **workers** (by position points, which is how salaries are paid) and the **investor cohorts** (a recovery target, never a guaranteed return), then holds the funds until each beneficiary claims.

It does not distribute by pushing tokens: it accrues entitlements and each claimant pulls. It replaces the older CommunityVault idea (a salary vault with token staking); there is no staking and no separate vault.

One router serves one community (`communityId` is immutable) and one payment token in practice: the community token. `setSupportedToken` allows up to `MAX_LISTED_TOKENS = 16` tokens, but all accounting is per token and there are no isolated per-community pools inside the contract.

## Core Architecture

### Waterfall

For every `routeRevenue` call, with the policy read from `ParamController.getRevenuePolicy(communityId)` = `(minTreasuryBps, minPositionsBps, spilloverTarget, splitBps)`:

```
amount
 ├─ treasuryShare  = amount * minTreasuryBps  / 10000   -> treasury accrual
 ├─ positionsPool  = amount * minPositionsBps / 10000   -> worker index (by points)
 └─ remaining      = amount - treasuryShare - positionsPool
      ├─ investor cohorts (tagged cohort first, then pro rata)   -> cohort indices
      └─ spilloverPool = remaining - paid to cohorts (+ positions that had no active points)
           └─ spillover target: 0 = positions, 1 = treasury, 2 = split (splitBps to treasury, rest to positions)
```

- `minTreasuryBps + minPositionsBps` must not exceed 10000 (enforced by ParamController). Defaults written by ParamController when the community Timelock is registered: 25% treasury, 25% positions, spillover to the treasury (target 1). The investor pool is whatever remains, so there is no `investorsBps` parameter.
- If no position has points, the positions pool is not lost: it goes to spillover and, if still unallocated, to the treasury (`SpilloverAllocated`).
- Any rounding remainder is added to the treasury accrual, so `treasury + positions + cohorts + remainder == amount`.

### State

```solidity
uint256 public immutable communityId;
IParamController public paramController;
ICohortRegistry  public cohortRegistry;
IValuableActionSBT public valuableActionSBT;

mapping(address => uint256) _treasuryAccrual;            // per token, withdrawable by the treasury
mapping(address => uint256) _positionsIndex;             // per token, scaled by 1e18, per point
mapping(uint256 => mapping(address => uint256)) positionIndexPaid;  // tokenId => token
mapping(uint256 => mapping(address => uint256)) positionOwed;       // settled, unclaimed
mapping(uint256 => mapping(address => uint256)) cohortIndex;        // cohortId => token
mapping(uint256 => mapping(address => uint256)) cohortIndexPaid;    // investment tokenId => token
```

## Key Functions & Logic

### Routing (restricted, `REVENUE_ROUTER_DISTRIBUTOR_ROLE = 6`, `whenNotPaused`)

```solidity
function routeRevenue(address token, uint256 amount) external;                    // equals tag 0
function routeRevenue(address token, uint256 amount, uint256 cohortTag) external; // tagged
```

Both pull `amount` from the caller (the Marketplace) with `transferFrom`, revert on zero amount or an unsupported token, and emit `TreasuryAllocated`, `PositionsAllocated`, `CohortsAllocated` and `RevenueDistributed`. There is no `communityId` argument.

**`cohortTag`.** An offer carries a `cohortTag` and the Marketplace passes it with every sale (for example a hen-house offer tagged with the cohort that financed the hen house). The tag never changes the treasury and positions shares. It only directs the investor pool: the tagged cohort is paid first, up to what it still has to recover, and the rest goes to the other active cohorts pro rata. A stale, unknown or already recovered tag is treated as `0` and never reverts the sale; `TaggedRevenueRouted(communityId, token, cohortTag, toTagged, toOthers, applied)` records whether it applied.

### Investor cohorts

- Each active cohort is paid at most its **unrecovered amount** (recovery target minus recovered); anything above stays in the pool and spills over according to the policy.
- Across cohorts the pool is split pro rata by `getCohortWeight`. With `COHORT_PRIORITY_SCHEME = 1` (ParamController `setCohortParams`) the weight is `unrecovered x priorityWeight`; with `0` or unset it is the unrecovered amount only.
- The cohort index advances by `paid * 1e18 / investedTotal`, so an investor's claim is proportional to the amount they invested (the investment SBT weight).
- When a cohort reaches its recovery target it deactivates and later sales skip it. When no cohort is active, the whole investor pool follows the spillover target.
- A cohort is closed to new investment once it has recovered anything (`recoveredTotal != 0`), so a late investor cannot claim revenue routed before they joined.

> This is a **recovery target, not a guaranteed return**: investors recover a share of future sales until the target is reached, may recover less, and cannot withdraw their capital. Nothing here promises a yield or a payback date, and the router has no projection or "months to completion" view.

### Positions (workers)

- `registerPosition(tokenId)` / `unregisterPosition(tokenId)` are restricted (`REVENUE_ROUTER_POSITION_MANAGER_ROLE = 7`, held by PositionManager) and are called when a position is approved or closed. They are not paused, so position approvals keep working during a pause.
- Registering snapshots every listed token index, so a position earns **only revenue routed after it joined**. Unregistering settles what was earned into `positionOwed` and stops accrual.

### Claims (pull, `nonReentrant`, `whenNotPaused`)

| Function | Who | Pays |
| --- | --- | --- |
| `claimPosition(tokenId, token, to)` | owner of the POSITION SBT | `positionOwed` plus, while registered, `points x (index - indexPaid) / 1e18` |
| `claimInvestment(tokenId, token, to)` | owner of the INVESTMENT SBT | `investedAmount x (cohortIndex - indexPaid) / 1e18` |
| `withdrawTreasury(token, amount, to)` | only the address set by `setCommunityTreasury` (the community Safe) | up to `treasuryAccrual(token)` |

`withdrawTreasury` is capped by the treasury accrual, which is separate from worker and investor entitlements, so it cannot take funds owed to workers or investors. Route the call through the Safe: `TreasuryAdapter.buildRouterTreasuryWithdrawTx` fixes `to` to the Safe and the guard rejects any other receiver (`ROUTER_TO_NOT_SAFE`). It emits `TreasuryWithdrawn` only (it no longer re-emits `TreasuryAllocated`).

Views: `getClaimablePosition`, `getClaimableInvestment`, `treasuryAccrual`, `activePositionPoints`, `positionsIndex`, `supportedTokens`, `communityTreasuries`.

### Admin (restricted, ADMIN)

`setCommunityTreasury`, `setSupportedToken`, `setParamController`, `setCohortRegistry`, `pause`, `unpause`.

## Pause (SHI-284)

`pause()`/`unpause()` stop the fund-moving entry points: **both `routeRevenue` overloads, `claimPosition`, `claimInvestment` and `withdrawTreasury`**. `registerPosition` and `unregisterPosition` stay available. While the router is paused a Marketplace purchase or settlement that needs `routeRevenue` reverts as a whole. Pausing does not move funds and does not change any accrual. By default `pause()` requires ADMIN (the deployer in Admin-managed mode, the Timelock in Governance-managed mode).

## Integration Points

- **Marketplace:** the only caller of `routeRevenue`; it passes the community token and the offer's `cohortTag`.
- **ParamController:** `getRevenuePolicy` (minimums and spillover) and `getCohortParams` (priority scheme). Governance changes them; the router has no hardcoded split.
- **CohortRegistry:** active cohorts, unrecovered amounts, weights, `markRecovered`, investment weight by token ([CohortRegistry](CohortRegistry.md)).
- **ValuableActionSBT:** position points and ownership, investment token ownership.
- **Treasury Safe:** `withdrawTreasury` is the only path from the router into the treasury; see [TreasuryAdapter](TreasuryAdapter.md).

## Example

With a policy of 25% treasury, 25% positions and spillover to treasury, a sale of 1000 community tokens routes 250 to the treasury accrual, 250 to the worker index (shared by points among registered positions), and the remaining 500 to active cohorts (tagged cohort first, each capped at its unrecovered amount). With no active cohort the 500 follows the spillover target (here the treasury). The numbers illustrate the mechanics only; they say nothing about expected returns.
