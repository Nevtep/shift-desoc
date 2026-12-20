# Developer Integration Guide

This guide shows how to read Shift data from the indexer and which contract functions an integration calls for cohorts and revenue. Everything here was checked against `apps/indexer/src` and `contracts/modules` on `ia/develop`. When this page and the code disagree, the code wins; the contract pages in [docs/EN/contracts](../contracts/) describe behavior in more detail.

> **Risk statement.** Cohorts have a **return target**, not a guaranteed return. Investors recover a fixed share of future sales in the investment currency until the target is reached, and the whole amount can be lost. Do not present cohort data in an integration as a promised yield. See the [Cohort-Based Investment Guide](Cohort-Based-Investment-Guide.md).

## Architecture in one paragraph

Contracts are the source of truth. The indexer (`apps/indexer`, Ponder over Postgres) projects their events into read models and serves them over HTTP and GraphQL. The Manager (`apps/web`) reads from the indexer and writes directly to contracts through the user's wallet. The indexer never writes to the chain, and an indexed value never overrides on-chain state.

## Reading from the indexer

- **Base URL**: the indexer listens on port `42069` by default (see `apps/indexer/README.md`). The Manager reads it from `GRAPHQL_URL` or `INDEXER_API_URL`.
- **GraphQL**: `POST /graphql` (served by Ponder from `ponder.schema.ts`).
- **Health**: `GET /api/health` returns `{ "ok": true }`; `GET /api/discovery/health` reports community discovery and unmapped-emitter telemetry.
- **Serialization**: `uint256` and other bigint columns are returned as decimal strings.
- **Paging on the economy routes** (`cohorts`, `investments`, `revenue`): `limit` (default 50, clamped to 1-200) and `offset` (default 0). The response carries `nextOffset`.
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
| Engagements | `GET /engagements`, `GET /engagements/:id`, `GET /communities/:communityId/engagements/readiness`, `.../engagements/:engagementId/jury`, `.../appeals/:appealId`, `.../jury-requests`, `.../verification-events` |
| Verifiers | `GET /communities/:communityId/verifiers`, `.../verifiers/:address`, `.../verifiers/readiness`, `.../elections`, `.../verifier-set-updates`, `.../fraud-reports`, `GET /verifiers/:address/reputation` |
| Profile and reputation | `GET /communities/:communityId/members/:address/sbts`, `GET /wallets/:address/sbts`, `GET /wallets/:address/reputation` |
| Cohorts and investors | `GET /communities/:communityId/cohorts`, `.../cohorts/:cohortId`, `.../investments?investor=`, `.../investor-approvals?kind=&target=` |
| Revenue and treasury | `GET /communities/:communityId/revenue`, `.../treasury`, `.../treasury/activity`, `.../treasury/policy`, `.../token`, `.../module-pause` |
| Commerce | `GET /communities/:communityId/marketplace/offers`, `.../marketplace/orders`, `.../marketplace/currencies`, `.../housing`, `.../projects`, `.../disputes`, `.../disputes/:disputeId/evidence` |
| Work offers | `GET /communities/:communityId/work-offers`, `.../work-offers/:moduleAddress/:offerId` |

Notes on specific responses:

- `cohorts` items include `projectId`, `status` (`OPEN`, `COLLECTING`, `ENDED`, `FAILED`), `shareBps`, `targetRoiBps`, `targetAmount`, `minAmount`, `raised`, `released`, `recovered`, `reservedBps`, `collectingBps`, a derived `owedTotal` and a derived `roiProgressBps` (capped at 10000). The `:cohortId` route returns `{ cohort, round, milestones, investors, investments }`; each milestone carries its objections.
- `investor-approvals` returns, for one replacement address (`kind` 1 = router, 2 = cohort manager), each owed cohort's approving weight and whether the replacement is approved.
- `revenue` returns `{ communityId, treasury, tokens, totals, events, nextOffset }`.
- `treasury` returns the indexed policy view; its `builds` list is always empty and kept only for response-shape compatibility.

Example:

```typescript
const base = process.env.INDEXER_API_URL ?? "http://localhost:42069";

async function getCohorts(communityId: number) {
  const res = await fetch(`${base}/communities/${communityId}/cohorts?limit=50`);
  if (!res.ok) throw new Error(`indexer ${res.status}`);
  const { items } = await res.json();
  // Show progress toward the return target, never a promised return.
  return items.map((c: { cohortId: number; roiProgressBps: number }) => ({
    cohortId: c.cohortId,
    recoveryProgressPct: c.roiProgressBps / 100,
  }));
}
```

### Jury draws

The indexer keeps one record per requested jury. It is served as `juryRequest` by `GET /engagements`, `GET /engagements/:id` (also in each of its `appeals`), `GET /communities/:communityId/engagements/:engagementId/jury` and `GET /communities/:communityId/appeals/:appealId`. It is `null` for a jury without a request.

`GET /communities/:communityId/jury-requests?status=&limit=&offset=` lists them, newest first, as `{ communityId, items, nextOffset }`. An unknown `status` returns `400`.

| Field | Meaning |
|---|---|
| `engagementId`, `appealId` | What the jury is for. `appealId` is `null` for the first jury |
| `communityId`, `engagementsAddress` | Community, and the Engagements contract that asked |
| `status` | `WAITING_NUMBER`, `NUMBER_RECEIVED`, `ASSIGNED` or `CLOSED_WITHOUT_JURY` |
| `randomness`, `requestId` | JuryRandomness contract that was used, and the id of the request in it |
| `price` | What was paid, in wei |
| `requestedAt`, `requestedAtBlock`, `requestTxHash` | When and where it was requested |
| `numberReceivedAt` | When the number arrived |
| `assignedAt`, `assignedTxHash` | When and where the jury was assigned |
| `resolvedAt` | When the work or the appeal was closed |

`NUMBER_RECEIVED` means that anyone can call `finishAssignment(requestId)` on `randomness`. `CLOSED_WITHOUT_JURY` means that the work or the appeal was closed before it had a jury.

## Contracts

Every call below goes through the community's own deployed instance. Resolve module addresses from `CommunityRegistry` (see [CommunityRegistry](../contracts/CommunityRegistry.md)); do not hardcode them. Functions marked `ADMIN` are gated by the community's AccessManager `ADMIN_ROLE` (see the [Access Role Matrix](Access-Role-Matrix.md)); in a Governance-managed community they run through a governance proposal, and in an Admin-managed community the admin calls them directly. Functions marked with a dedicated role are module-to-module calls: that role is granted to a contract at deploy (for example `REVENUE_ROUTER_DISTRIBUTOR_ROLE` to the Marketplace), not to people, and they are not an integration or proposal surface.

### Engagements

| Function | Access | Purpose |
|---|---|---|
| `juryPrice(typeId, gasPrice)` | view | Price of the draw of the jury, in the native currency, at a gas price. Use the gas price you will send and add a margin. |
| `submit(typeId, evidenceCID)` (payable) | any wallet | Submits work and pays the draw. The excess comes back in the same transaction. |
| `submitAppeal(engagementId, reason)` (payable) | participant | Appeals a rejection within 7 days and pays the draw of a new jury. |
| `verify(engagementId, approve)`, `voteAppeal(appealId, approve)` | assigned jurors | Vote. |
| `resolveExpired(engagementId)`, `resolveExpiredAppeal(appealId)` | any wallet | Close what ran out of time. |

`InsufficientPayment(required)` gives the exact price. `RefundFailed` means the caller cannot receive the excess: send the exact price. `JuryRandomness.finishAssignment(requestId)` is open to any wallet. See [Engagements](../contracts/Engagements.md) and [JuryRandomness](../contracts/JuryRandomness.md).

### InvestmentCohortManager

| Function | Access | Purpose |
|---|---|---|
| `createRound(terms)` | ADMIN | Opens a round (one cohort) with its share, return target, target amount, minimum, deadline, optional project and milestones. A round with milestones reverts `NoArbitrator` while no arbitrator is configured. |
| `invest(cohortId, amount, acceptedTermsHash, metadata)` | any wallet | Moves `amount` into the round's escrow and mints the INVESTMENT SBT. `acceptedTermsHash` must equal the cohort `termsHash`. Returns the SBT `tokenId`. |
| `closeRound(cohortId)` | any wallet | Once the target is reached or the deadline passed: below the minimum the round fails; otherwise tranche 0 is released to the treasury. |
| `withdraw(cohortId)` | investor | Everything from a failed round, or the unreleased part when refunds are open. |
| `submitMilestone(cohortId, evidenceHash)` | ADMIN | The community submits the next milestone before its due date. |
| `objectMilestone(cohortId)`, `requestArbitration(cohortId)` (payable), `finalizeMilestone(cohortId)` | investor / any wallet / any wallet | Objection, jury request (the caller pays `arbitrationCost`), and settlement once time ran out. |
| `rule(disputeId, ruling)` | the round's arbitrator | ERC-792 ruling: 2 for the investors, anything else for the community. |
| `setArbitrator(arbitrator, extraData)` | ADMIN | Jury for rounds created from now on. |
| `getRound`, `getMilestone`, `tokensOf`, `escrowOf`, `arbitrationCost` | view | State reads. |

Events: `RoundCreated`, `Invested`, `TrancheReleased`, `MilestoneSubmitted`, `MilestoneObjected`, `MilestoneDisputed`, `MilestoneResolved`, `RefundOpened`, `Withdrawn`, `ArbitratorUpdated`, plus ERC-792 `DisputeRequest` and `Ruling`. See [InvestmentCohortManager](../contracts/InvestmentCohortManager.md).

### CohortRegistry

Views: `getCohort`, `getActiveCohorts`, `investedBy(cohortId, investor)`, `getInvestmentAmountByToken`, `reservedBps`, `collectingBps`, `payableNow`, `owedTotal`, `owedTo`, `reservedFor(projectId)`, `collecting(projectId)`. Only the exact cohort manager and router addresses stored in the registry can write; `markRecovered(cohortId, amount)` is a module-to-module call from the RevenueRouter, not for integrators. See [CohortRegistry](../contracts/CohortRegistry.md).

### InvestorApproval

`approve(cohortId, kind, target)` (investor), `object(cohortId, key)` (investor of an owed cohort, within a currency objection window), views `isApproved`, `blocked`, `hasOwedCohort`. Events `Approved`, `ObjectionOpened`, `Objected`. See [InvestorApproval](../contracts/InvestorApproval.md).

### RevenueRouter

| Function | Access | Purpose |
|---|---|---|
| `routeRevenue(token, amount, projectId)` | `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (held by the Marketplace) | Routes a sale: in the investment currency, collecting cohorts (general, or of `projectId`) are paid first; `WORK_SHARE_BPS` splits the rest between positions and treasury. Integrators do not call it: the Marketplace is the caller. |
| `claimPosition(tokenId, token, to)` | position owner | Pull claim for a worker position. |
| `claimInvestment(tokenId, token, to)` | investment owner | Pull claim for an investor. |
| `withdrawTreasury(token, amount, to)` | the community treasury (Safe) only | The treasury pulls its accrual; any other caller reverts `NotAuthorized`. |
| `getClaimablePosition(tokenId, token)`, `getClaimableInvestment(tokenId, token)`, `treasuryAccrual(token)`, `activePositionPoints()`, `investmentToken()` | view | State reads. |

The router is **pull-based**: it accrues entitlements and each claimant pulls; nothing is pushed automatically. Events include `RevenueDistributed`, `CohortsAllocated`, `PositionsAllocated`, `TreasuryAllocated`, `ProjectRevenueRouted`, `SuspendedShareToTreasury` and `TreasuryWithdrawn`. See [RevenueRouter](../contracts/RevenueRouter.md).

## Integration rules

- **Read policy from ParamController**, keyed by `communityId`; do not copy revenue splits or limits into your own config.
- **Do not bypass contract authority** with indexer-side or app-side shadow logic: an indexed row is a view of an event, not a permission.
- **Handle indexer lag**: after a write, poll the relevant route until it shows the new state (the Manager does this) instead of assuming the projection is instant.
- **Respect pause**: fund-handling modules can be paused by governance or the admin (`/communities/:communityId/module-pause`); claims, investments, closes, withdrawals and releases revert while paused.
- **Never show a guaranteed return.** A cohort has a return target; the data above supports "recovery progress" and nothing stronger.

## Testing and deployment

- Contracts: `pnpm forge:test` (Foundry tests under `test/`).
- Indexer: `pnpm --filter @shift/indexer run test:unit`, `test:integration`, and the compatibility checks `check:events` and `check:compat`.
- Manager: `pnpm --filter @shift/web test:unit`.
- Deployments and redeploys: [Base Sepolia Redeploy Checklist](Base-Sepolia-Redeploy-Checklist.md) and [Base Sepolia Admin Validation Runbook](BaseSepolia-Admin-Validation-Runbook.md).
