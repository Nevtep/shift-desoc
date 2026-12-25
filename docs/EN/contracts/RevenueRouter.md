# RevenueRouter Contract

## Purpose & Role

The RevenueRouter is the community's **pull-based revenue split and worker pool**. Every sale of the community storefront ([Marketplace](Marketplace.md)) is routed here in full, in the currency the offer was priced in. The router pays the **investor cohorts** first (a return target, never a guaranteed return), then splits the rest between the **workers** (by position points, which is how salaries are paid) and the **treasury**, and holds the funds until each beneficiary claims.

It does not distribute by pushing tokens: it accrues entitlements and each claimant pulls. It replaces the older CommunityVault idea (a salary vault with token staking); there is no staking and no separate vault. It knows nothing about rounds or milestones.

One router serves one community (`communityId` is immutable). `setSupportedToken` allows up to `MAX_LISTED_TOKENS = 16` currencies; all accounting is per token. The **investment currency** (`investmentToken`, immutable, fixed at deploy) is the only currency investor cohorts earn from. There is no swap.

## Core Architecture

### Split

For every `routeRevenue(token, amount, projectId)` call, with the policy read from `ParamController.getRevenuePolicy(communityId)` = `(investorShareCapBps, workShareBps)`:

```
amount
 ├─ cohorts (only when token == investmentToken)
 │    each collecting cohort that is general or of the sale's project takes
 │    amount * its collecting share / 10000, capped at what it may be paid now   -> cohort indices
 └─ rest = amount - paid to cohorts
      ├─ work = rest * workShareBps / 10000   -> worker index (by points)
      └─ treasury = rest - work               -> treasury accrual
```

- **Investors are paid first**, in the investment currency only. A cohort's collecting share is its declared share, proportional to the money its round raised and to what was already released (see [CohortRegistry](CohortRegistry.md)). Each cohort is capped at what it may be paid now: its return target on what was released, minus what it was paid.
- The total share all cohorts take from one sale never exceeds `INVESTOR_SHARE_CAP_BPS`: the cap is enforced when a cohort is created, per sale (general cohorts plus the offer's project cohorts).
- **Sales in other currencies skip cohorts** and go entirely to work and treasury.
- **One parameter splits the rest:** `WORK_SHARE_BPS` (default 5000 = 50/50) between positions and treasury. With no active positions the work part goes to the treasury.
- Suspended positions keep their points (peers gain nothing) and their share goes to the treasury (`SuspendedShareToTreasury`).
- Any rounding remainder goes to the treasury accrual, so `cohorts + positions + treasury == amount`.
- A cohort that recovered its target on everything it will ever receive stops collecting; its share goes back to work and treasury.

### State

```solidity
uint256 public immutable communityId;
ICohortRegistry public immutable cohortRegistry;
address public immutable investmentToken;
IParamController public paramController;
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
function routeRevenue(address token, uint256 amount, uint256 projectId) external;
```

Pulls `amount` from the caller (the Marketplace) with `transferFrom`, reverts on zero amount or an unsupported token, and emits `CohortsAllocated`, `PositionsAllocated`, `TreasuryAllocated` and `RevenueDistributed` (plus `ProjectRevenueRouted` when `projectId != 0`).

**`projectId`.** An offer carries the `ProjectFactory` project it belongs to (0 = none), and the Marketplace passes it with every sale. A sale of a project pays that project's cohorts and the general ones; an untagged sale pays only the general cohorts. The project never changes the work and treasury split.

### Investor cohorts

- The router asks `CohortRegistry.collecting(projectId)` for the cohorts the sale pays, with each one's collecting share, cap and claim divisor, and calls `markRecovered` for each payment. Only the exact router address stored in the registry can record payments.
- The cohort index advances by `paid * 1e18 / raised`, so an investor's claim is proportional to the amount they invested (the investment SBT weight).

> This is a **return target, not a guaranteed return**: investors recover a share of future sales in the investment currency until the target is reached, may recover less, and cannot withdraw capital that was released. Nothing here promises a yield or a payback date.

### Positions (workers)

- `registerPosition(tokenId)` / `unregisterPosition(tokenId)` are restricted (`REVENUE_ROUTER_POSITION_MANAGER_ROLE = 7`, held by PositionManager) and are called when a position is approved or closed. They are not paused, so position approvals keep working during a pause.
- Registering snapshots every listed token index, so a position earns **only revenue routed after it joined**. Unregistering settles what was earned into `positionOwed` and stops accrual.
- `suspendPosition` / `resumePosition` (`REVENUE_ROUTER_SANCTIONS_ROLE = 21`, PositionSanctions) send a sanctioned position's share to the treasury.

### Claims (pull, `nonReentrant`, `whenNotPaused`)

| Function | Who | Pays |
| --- | --- | --- |
| `claimPosition(tokenId, token, to)` | owner of the POSITION SBT | `positionOwed` plus, while registered, `points x (index - indexPaid) / 1e18` |
| `claimInvestment(tokenId, token, to)` | owner of the INVESTMENT SBT | `investedAmount x (cohortIndex - indexPaid) / 1e18` |
| `withdrawTreasury(token, amount, to)` | only the address set by `setCommunityTreasury` (the community Safe) | up to `treasuryAccrual(token)` |

`withdrawTreasury` is capped by the treasury accrual, which is separate from worker and investor entitlements, so it cannot take funds owed to workers or investors. Route the call through the Safe: `TreasuryAdapter.buildRouterTreasuryWithdrawTx` fixes `to` to the Safe, the deploy registers the call in the adapter, and the guard rejects any other receiver (`ROUTER_TO_NOT_SAFE`). It emits `TreasuryWithdrawn` only.

Views: `getClaimablePosition`, `getClaimableInvestment`, `treasuryAccrual`, `activePositionPoints`, `positionsIndex`, `supportedTokens`, `communityTreasuries`.

### Admin (restricted, ADMIN)

`setCommunityTreasury`, `setSupportedToken`, `setParamController`, `pause`, `unpause`. The cohort registry and the investment currency are immutable.

### Replacing the router

The registry and the Marketplace each store the router address. While any cohort is still owed, replacing it needs the express approval of every owed cohort by a majority of its weight, through [InvestorApproval](InvestorApproval.md); silence does not pass, and the admin phase is locked too. With no investors owed, governance decides alone.

## Pause (SHI-284)

`pause()`/`unpause()` stop the fund-moving entry points: **`routeRevenue`, `claimPosition`, `claimInvestment` and `withdrawTreasury`**. `registerPosition` and `unregisterPosition` stay available. While the router is paused a Marketplace settlement that needs `routeRevenue` reverts as a whole. Pausing does not move funds and does not change any accrual. By default `pause()` requires ADMIN (the deployer in Admin-managed mode, the Timelock in Governance-managed mode).

## Integration Points

- **Marketplace:** the only caller of `routeRevenue`; it passes the order's currency and the offer's `projectId`.
- **ParamController:** `getRevenuePolicy` (investor cap and work share). Governance changes them; the router has no hardcoded split.
- **CohortRegistry:** `collecting(projectId)`, `markRecovered`, investment weight by token ([CohortRegistry](CohortRegistry.md)).
- **ValuableActionSBT:** position points and ownership, investment token ownership.
- **Treasury Safe:** `withdrawTreasury` is the only path from the router into the treasury; see [TreasuryAdapter](TreasuryAdapter.md).

## Example

With a work share of 50% and one general cohort collecting 10% of sales, a sale of 1000 in the investment currency pays 100 to the cohort (if it may still be paid that much), then splits the remaining 900: 450 to the worker index (shared by points among registered positions) and 450 to the treasury accrual. The same sale in another accepted currency pays nothing to the cohort: 500 to workers and 500 to the treasury. With no registered position, the work part also goes to the treasury. The numbers illustrate the mechanics only; they say nothing about expected returns.
