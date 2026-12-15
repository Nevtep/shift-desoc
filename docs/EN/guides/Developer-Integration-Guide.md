# Developer Integration Guide

This guide shows how to read Shift data from the indexer and which contract functions an integration calls for cohorts and revenue. Everything here was checked against `apps/indexer/src` and `contracts/modules` on `ia/develop`. When this page and the code disagree, the code wins; the contract pages in [docs/EN/contracts](../contracts/) describe behavior in more detail.

> **Risk statement.** Cohorts have a **recovery target**, not a guaranteed return. Investors recover a share of future sales until the target is reached, and the whole amount can be lost. Do not present cohort data in an integration as a promised yield. See the [Cohort-Based Investment Guide](Cohort-Based-Investment-Guide.md).

## Architecture in one paragraph

Contracts are the source of truth. The indexer (`apps/indexer`, Ponder over Postgres) projects their events into read models and serves them over HTTP and GraphQL. The Manager (`apps/web`) reads from the indexer and writes directly to contracts through the user's wallet. The indexer never writes to the chain, and an indexed value never overrides on-chain state.

## Reading from the indexer

- **Base URL**: the indexer listens on port `42069` by default (see `apps/indexer/README.md`). The Manager reads it from `GRAPHQL_URL` or `INDEXER_API_URL`.
- **GraphQL**: `POST /graphql` (served by Ponder from `ponder.schema.ts`).
- **Health**: `GET /api/health` returns `{ "ok": true }`; `GET /api/discovery/health` reports community discovery and unmapped-emitter telemetry.
- **Serialization**: `uint256` and other bigint columns are returned as decimal strings.
- **Paging on the economy routes** (`cohorts`, `investments`, `investor-entries`, `revenue`, `capital-plans`): `limit` (default 50, clamped to 1-200) and `offset` (default 0). The response carries `nextOffset`.
- **Errors**: an invalid community or entity id returns `400 { "error": "invalid ..." }`; an unknown entity returns `404 { "error": "not found" }`.

### Routes

All community routes are scoped by `:communityId` (the on-chain community id).

| Area | Routes |
|---|---|
| Communities | `GET /communities`, `GET /communities/:communityId`, `GET /communities/:communityId/admins` |
| Governance | `GET /requests`, `GET /requests/:id`, `GET /drafts`, `GET /drafts/:id`, `GET /proposals`, `GET /proposals/:id`, `GET /communities/:communityId/delegations`, `GET /communities/:communityId/params/history` |
| Membership and credentials | `GET /communities/:communityId/members`, `.../members/:account`, `.../invites`, `.../credentials`, `.../credential-applications`, `.../credential-courses`, `.../credentials/readiness` |
| Roles and positions | `GET /communities/:communityId/roles`, `.../positions`, `.../position-types`, `.../position-applications`, `.../positions/readiness` |
| Valuable actions | `GET /communities/:communityId/valuable-actions`, `.../valuable-actions/:actionId`, `.../valuable-actions/:actionId/authority`, `.../valuable-actions/readiness` |
| Engagements | `GET /engagements`, `GET /engagements/:id`, `GET /communities/:communityId/engagements/readiness`, `.../engagements/:engagementId/jury`, `.../appeals/:appealId`, `.../verification-events` |
| Verifiers | `GET /communities/:communityId/verifiers`, `.../verifiers/:address`, `.../verifiers/readiness`, `.../elections`, `.../verifier-set-updates`, `.../fraud-reports`, `GET /verifiers/:address/reputation` |
| Profile and reputation | `GET /communities/:communityId/members/:address/sbts`, `GET /wallets/:address/sbts`, `GET /wallets/:address/reputation` |
| Cohorts and investors | `GET /communities/:communityId/cohorts`, `.../cohorts/:cohortId`, `.../investments?investor=`, `.../investor-entries?investor=`, `.../capital-plans`, `.../capital-plans/:planId` |
| Revenue and treasury | `GET /communities/:communityId/revenue`, `.../treasury`, `.../treasury/activity`, `.../treasury/policy`, `.../token`, `.../module-pause` |
| Commerce | `GET /communities/:communityId/marketplace/offers`, `.../marketplace/orders`, `.../housing`, `.../projects`, `.../disputes`, `.../disputes/:disputeId/evidence` |

Notes on specific responses:

- `cohorts` items include `investedTotal`, `recoveredTotal`, `targetRoiBps` and a derived `roiProgressBps` (capped at 10000). The `:cohortId` route returns `{ cohort, investors, investments }`.
- `revenue` returns `{ communityId, treasury, tokens, totals, events, nextOffset }`.
- `capital-plans/:planId` returns `{ plan, milestones, commitments }` for a staged-release plan.
- `treasury` returns the indexed policy view; its `builds` list is always empty and kept only for response-shape compatibility.

Example:

```typescript
const base = process.env.INDEXER_API_URL ?? "http://localhost:42069";

async function getCohorts(communityId: number) {
  const res = await fetch(`${base}/communities/${communityId}/cohorts?limit=50`);
  if (!res.ok) throw new Error(`indexer ${res.status}`);
  const { items } = await res.json();
  // Show progress toward the recovery target, never a promised return.
  return items.map((c: { cohortId: number; roiProgressBps: number }) => ({
    cohortId: c.cohortId,
    recoveryProgressPct: c.roiProgressBps / 100,
  }));
}
```

## Contracts

Every call below goes through the community's own deployed instance. Resolve module addresses from `CommunityRegistry` (see [CommunityRegistry](../contracts/CommunityRegistry.md)); do not hardcode them. Functions marked `ADMIN` are gated by the community's AccessManager `ADMIN_ROLE` (see the [Access Role Matrix](Access-Role-Matrix.md)); in a Governance-managed community they run through a governance proposal, and in an Admin-managed community the admin calls them directly. Functions marked with a dedicated role are module-to-module calls: that role is granted to a contract at deploy (for example `REVENUE_ROUTER_DISTRIBUTOR_ROLE` to the Marketplace), not to people, and they are not an integration or proposal surface.

### InvestmentCohortManager

| Function | Access | Purpose |
|---|---|---|
| `createCohort(targetRoiBps, priorityWeight, termsHash, startAt, endAt, active)` | ADMIN | Creates a cohort with immutable terms; the terms document lives off-chain and is anchored by `termsHash`. |
| `invest(cohortId, amount, acceptedTermsHash, metadata)` | any wallet | Investor entry. `acceptedTermsHash` must equal the cohort `termsHash`; it reverts for a cohort that belongs to a staged-release plan. Returns the INVESTMENT SBT `tokenId`. |
| `setCohortActive(cohortId, active)` | ADMIN | Opens or closes a cohort. |
| `createPlan(terms)`, `commit(planId, amount, acceptedTermsHash)`, `closeCommitments(planId)` | `createPlan` and `closeCommitments` ADMIN; `commit` any wallet | Staged-release plans: capital is committed to escrow. |
| `submitMilestone` (ADMIN), `voteMilestone` (committed investors), `attest` (the plan attestor), `finalizeMilestone`, `releaseTranche` | mixed | Milestone validation and tranche release to the treasury Safe. |
| `enableRefund(planId)`, `claimRefund(planId)` | ADMIN / investor | Refund of capital that was never released from escrow. |
| `isCohortActive`, `getInvestmentWeight(cohortId, investor)`, `getInvestmentWeightByToken(tokenId)`, `getPlanTerms`, `getPlanInvestors`, `getMilestone`, `escrowBalanceOf` | view | State reads. |

Events: `CohortCreated`, `CohortActivationUpdated`, `InvestmentIssued`, `InvestorEntered`, `PlanCreated`, `Committed`, `CommitmentsClosed`, `MilestoneSubmitted`, `MilestoneVoted`, `MilestoneAttested`, `MilestoneValidated`, `MilestoneFailed`, `TrancheReleased`, `RefundEnabled`, `RefundClaimed`. See [InvestmentCohortManager](../contracts/InvestmentCohortManager.md).

### CohortRegistry

Views: `getCohort`, `getActiveCohorts`, `getCohortInvestors`, `getInvestmentAmount(cohortId, investor)`, `getInvestmentAmountByToken`, `getUnrecoveredAmount`, `getCohortWeight`, `hasReachedTargetROI`, `getCohortROIProgress`. `markRecovered(cohortId, amount)` needs `COHORT_REVENUE_ROUTER_ROLE`, which is granted to the RevenueRouter (a module-to-module call, not for integrators). See [CohortRegistry](../contracts/CohortRegistry.md).

### RevenueRouter

| Function | Access | Purpose |
|---|---|---|
| `routeRevenue(token, amount)` and `routeRevenue(token, amount, cohortTag)` | `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (held by the Marketplace) | Routes a sale through the ParamController waterfall; `cohortTag` gives that cohort first claim on the investor-pool share (0 = all cohorts). Integrators do not call it: the Marketplace is the caller. |
| `claimPosition(tokenId, token, to)` | position owner | Pull claim for a worker position. |
| `claimInvestment(tokenId, token, to)` | investment owner | Pull claim for an investor. |
| `withdrawTreasury(token, amount, to)` | the community treasury (Safe) only | The treasury pulls its accrual; any other caller reverts `NotAuthorized`. |
| `getClaimablePosition(tokenId, token)`, `getClaimableInvestment(tokenId, token)`, `treasuryAccrual(token)`, `activePositionPoints()` | view | State reads. |

The router is **pull-based**: it accrues entitlements and each claimant pulls; nothing is pushed automatically. Events include `RevenueDistributed`, `TreasuryAllocated`, `PositionsAllocated`, `CohortsAllocated`, `TaggedRevenueRouted`, `SpilloverAllocated` and `TreasuryWithdrawn`. See [RevenueRouter](../contracts/RevenueRouter.md).

## Integration rules

- **Read policy from ParamController**, keyed by `communityId`; do not copy revenue splits or limits into your own config.
- **Do not bypass contract authority** with indexer-side or app-side shadow logic: an indexed row is a view of an event, not a permission.
- **Handle indexer lag**: after a write, poll the relevant route until it shows the new state (the Manager does this) instead of assuming the projection is instant.
- **Respect pause**: fund-handling modules can be paused by governance or the admin (`/communities/:communityId/module-pause`); claims, entries and releases revert while paused.
- **Never show a guaranteed return.** A cohort has a recovery target; the data above supports "recovery progress" and nothing stronger.

## Testing and deployment

- Contracts: `pnpm forge:test` (Foundry tests under `test/`).
- Indexer: `pnpm --filter @shift/indexer run test:unit`, `test:integration`, and the compatibility checks `check:events` and `check:compat`.
- Manager: `pnpm --filter @shift/web test:unit`.
- Deployments and redeploys: [Base Sepolia Redeploy Checklist](Base-Sepolia-Redeploy-Checklist.md) and [Base Sepolia Admin Validation Runbook](BaseSepolia-Admin-Validation-Runbook.md).
