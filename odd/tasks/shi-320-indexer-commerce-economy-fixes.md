# SHI-320 Indexer fixes for commerce and economy (dispute states, revenue double-count, TxBuilt removal)

- Objective: the indexer projects dispute and order states correctly for the redesigned commerce model, stops double-counting treasury withdrawals as revenue, drops the never-emitted `TxBuilt` projection, and stays compatible with every changed ABI.
- Linear: SHI-320 (I17; findings P-03, P-04 (already done in PR #177), ECO-21 bug, ECO-15 indexer; decisions S1, S12). Branch: `fix/SHI-320/indexer-commerce-economy` from `ia/develop`.
- Delivery strategy: `ask-on-risk`; (A) revenue double-count (no ABI dependency, can ship now), (B) `TxBuilt` removal and (C) dispute/jury events only after the contract ABIs land.
- Test runner: `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/indexer run test:integration`, `check:events`, `check:compat`. Strict TDD.
- Status: SPEC; part (C) is against ASSUMED event shapes (tagged `[ASSUMED]`) because the contract specs for SHI-290/294/295 were not published when this was written.

## Already done, not repeated

PR #177 (branch `fix/copilot-pr148-comments`, merged into `ia/develop` e5c01ca): the `Marketplace:OrderCancelled` projection (apps/indexer/src/commerce/marketplace-handlers.ts:101-110, commit 23ce0dc), `ReservationRefunded` not overwriting `cancelled`, and the pagination clamp. This issue builds on it and does not touch those lines.

## Problem (verified unless tagged)

1. Revenue double-count: `RevenueRouter.withdrawTreasury` emits `TreasuryAllocated(communityId, token, amount)` (contracts/modules/RevenueRouter.sol:312), the same event `routeRevenue` emits for the real allocation (RevenueRouter.sol:175, emitted FIRST, before `PositionsAllocated`, `CohortsAllocated` and `RevenueDistributed`, which is last). The indexer records every `TreasuryAllocated` as kind `treasury` (apps/indexer/src/economy/revenue-handlers.ts:29) and `summarizeRevenue` adds them (apps/indexer/src/economy/revenue.ts:8-12), so a treasury withdrawal inflates the treasury total.
2. `TxBuilt` handler and table exist (apps/indexer/src/economy/treasury-handlers.ts:28-43, `treasury_tx_builds` ponder.schema.ts:266-277, endpoint at treasury-handlers.ts:~52) for an event that can never be emitted (TreasuryAdapter.sol:21, audit ECO-15); the contract removal is SHI-294.
3. Dispute states: `commerce_disputes` has `status` open/resolved/cancelled and jury columns `jurors`, `juryDeadline`, `refundVotes`, `payoutVotes` (ponder.schema.ts:383-399); handlers for `DisputeJurorsAssigned`/`DisputeVoteCast` (apps/indexer/src/commerce/disputes-handlers.ts:30-50) serve the commerce jury being removed (SHI-295). `CommerceDisputes.cancelDispute` (CommerceDisputes.sol:356-368) leaves the order `disputed` in the projection (marketplace-handlers.ts:83-87 sets `disputed` and nothing ever reverts it); SHI-290 makes the contract restore a settleable state. `Marketplace:OrderDisputeResolved` (Marketplace.sol:136) has no handler.

## Scope

Indexer only: handlers, schema, endpoints, tests, ABI copies, compatibility checks.

## Non-goals

- Contract changes (SHI-290, SHI-294, SHI-295, SHI-281). Manager screens (SHI-319). OrderCancelled/ReservationRefunded/pagination (done).
- Rebuilding historical data: the staging redeploy re-indexes from the new deployment block (runbook section 0); no migration of old rows.

## Specs

- S1. Issue QA, verbatim: "Withdraw treasury: revenue totals do not change; open and rule a dispute: states are projected; no `TxBuilt` table or handler remains."
- S2. Revenue double-count fix (TEST-FIRST, integration test with real event order): a `treasury` revenue event counts toward totals only when its transaction also contains a `RevenueDistributed` event for the same community and token; an orphan `TreasuryAllocated` (a `withdrawTreasury` transaction) is stored with kind `treasury_withdrawn` and is excluded from `treasury` and `distributed` totals, and reported separately as `withdrawn`. Implementation is a read-time/handler-time reclassification by `txHash` (no lookahead needed because the table already holds `distributed` rows keyed by tx; `summarizeRevenue` groups by txHash). Rationale: needs no contract change and survives replay. If SHI-281 later emits a distinct event (e.g. `TreasuryWithdrawn`), the handler maps it to `treasury_withdrawn` and the rule above stays as a fallback for old deployments. Decision default recorded in Open questions.
- S3. Revenue endpoint shape stays additive: `GET /communities/:communityId/revenue` (revenue-handlers.ts:~60) keeps its existing totals keys and adds `withdrawn` per token; the Manager (SHI-319) reads `treasury` as "accrued" and `withdrawn` as "withdrawn" without double counting.
- S4. Remove `TxBuilt`: delete the handler, the `treasury_tx_builds` table, the `builds` part of the treasury endpoint (keep `policies`), the ABI entry in `apps/indexer/abis/TreasuryAdapter.json` (via the regenerated ABI after SHI-294), and any web consumer (`rg TxBuilt apps/web apps/indexer` must be empty except history/docs). Lands after SHI-294 changes the ABI (the handler cannot be removed while the event still exists in the ABI that `check:events` reads, or the check still passes; order is free, the table removal is what must not precede the ABI change for already-indexed data: not an issue on a fresh redeploy).
- S5. Order state around disputes: store `statusBeforeDispute` on the order row when `OrderDisputeOpened` is processed; on `CommerceDisputes:DisputeCancelled` for a marketplace dispute, restore that status (fulfilled/escrowed) so the order is shown settleable; on `Marketplace:OrderDisputeResolved` (currently unhandled) set the order status from the outcome only if no `OrderSettled`/`OrderRefunded` follows in the same transaction (verify emit order in T1; inferred that the contract also emits settle/refund events: if so the handler is a no-op guard).
- S6. Dispute projection for the redesigned CommerceDisputes `[ASSUMED]` (names to be confirmed in T0 from the SHI-295 ABI): status machine `open` -> (`awaiting_ruling` when an arbitrator dispute was created) -> `resolved` (ruling 1 buyer refunded, 2 community settled) | `resolved` with outcome `refused_fallback` (ruling 0, the offer refund policy applied) | `cancelled`. Store `arbitrator` address, external `arbitratorDisputeId`, `ruling`, `appealable` untouched (appeals live in the external court). Handlers for `DisputeRequest`/`Ruling` (ERC-792) and `MetaEvidence`/`Evidence` (ERC-1497) feed `commerce_disputes` and a new append-only `dispute_evidence` table (id `txHash:logIndex`, `disputeId`, `party`, `uri`, `at`) for the Manager to show evidence.
- S7. Remove commerce jury projection together with the contract removal (`JuryConfigUpdated`, `JurySeedCommitted`, `DisputeJurorsAssigned`, `DisputeVoteCast`): delete handlers and the columns `jurors`, `juryDeadline`, `refundVotes`, `payoutVotes`; `summarizeDisputes` (disputes.ts) keeps its counters and adds `awaitingRuling`. Decision S12: "Shift builds no appeal round for commerce".
- S8. Any new event consumed (S6) is in `apps/indexer/abis/*.json` and passes `check:events`; `pnpm --filter @shift/indexer run check:compat` passes; `abi-event-compatibility.test.ts` (apps/indexer/test/unit/abi-event-compatibility.test.ts) is updated for the final event lists.
- S9. Replay idempotency: every new handler is covered by the replay test pattern (`test/integration/replay-idempotency.test.ts`).

## Tasks

- T1 (S2, S3). Failing integration test (`test/integration/revenue-withdraw-double-count.test.ts`): replay [TreasuryAllocated, PositionsAllocated, CohortsAllocated, RevenueDistributed] then [TreasuryAllocated] alone; expect treasury total equals the first allocation only, `withdrawn` equals the second. Then implement in `revenue-handlers.ts`/`revenue.ts`. Route: inline. Risk: item 3 (indexer endpoint behavior and event compatibility) = high: own commit, run `check:events`, `check:compat`. Differential check: replay a normal `routeRevenue` fixture before/after and compare totals identical.
- T2 (S4). After SHI-294 ABI lands: remove handler/table/endpoint part; update `apps/web` consumers if any; run `check:events`/`check:compat`. Inline. Risk: item 3 high; own commit.
- T3 (S5). Failing test then `statusBeforeDispute` + restore on cancel + `OrderDisputeResolved` guard. Inline.
- T0 (before T3/T6). Read the merged SHI-290/SHI-295 ABIs and replace every `[ASSUMED]` in S6 with the real event names; log it.
- T4 (S6, S7). Replace jury handlers with arbitration handlers, new `dispute_evidence` table, endpoint additions (`GET /communities/:communityId/disputes` keeps shape plus `arbitrator`, `ruling`; `GET /communities/:communityId/disputes/:disputeId/evidence`). Inline. Risk: item 3 high; own commit.
- T5 (S8, S9). Update compatibility test lists and the replay test. Inline.
- T6. QA text for the Linear issue.

Edit surfaces (declared): `apps/indexer/src/economy/{revenue,revenue-handlers,treasury-handlers,treasury}.ts`, `apps/indexer/src/commerce/{disputes,disputes-handlers,marketplace,marketplace-handlers}.ts`, `apps/indexer/ponder.schema.ts` (append/removal limited to `treasury_tx_builds`, `commerce_disputes` columns, `dispute_evidence`, order column `statusBeforeDispute`), `apps/indexer/abis/{TreasuryAdapter,CommerceDisputes,Marketplace,RevenueRouter}.json` (regenerated via `node scripts/copy-ponder-abis.js`, commit only these), `apps/indexer/test/{unit,integration}/*` for these areas. `ponder.schema.ts` is shared with SHI-299/309/302/325: merge order SHI-299 -> SHI-309 -> SHI-302 -> SHI-320 -> SHI-325; each owns distinct tables. Web consumers of the removed endpoint parts: `apps/web/hooks/useTreasury.ts` (minimal edit) is the only cross-surface touch.
Dependencies: T1 none (can ship first). T2 needs SHI-294; T3/T4 need SHI-290 and SHI-295 ABIs; also depends on the merged PR #177.

## Checks

- `pnpm --filter @shift/indexer run test:unit`
- `pnpm --filter @shift/indexer run test:integration`
- `pnpm --filter @shift/indexer run check:events`
- `pnpm --filter @shift/indexer run check:compat`
- `pnpm --filter @shift/web test:unit` (only if `useTreasury.ts` is touched)

## Open questions

- Revenue fix mechanism (S2): default = tx-scoped reclassification (no contract change). If the owner prefers a distinct `TreasuryWithdrawn` event, that is a one-line change in SHI-281's spec and this issue switches to it; implementation does not wait for that answer.

## Log

- L1 (2026-12-14, owner request via triage): "Remaining indexer work for commerce and economy: model dispute states; drop the commerce jury events together with the contract removal; fix the revenue double-count (`withdrawTreasury` re-emits `TreasuryAllocated`, so Manager totals double-count); remove the `TxBuilt` handler and table. Not part of this issue: the `Marketplace:OrderCancelled` projection and `ReservationRefunded` not overwriting `cancelled` are being fixed now in a separate PR."
- L2 (2026-12-14): verified in code: RevenueRouter.sol:300-313 and routeRevenue emit order; revenue-handlers.ts:29; treasury-handlers.ts:28-43; marketplace-handlers.ts:83-110; disputes-handlers.ts; CommerceDisputes.sol:356-368. Inferred: whether `OrderDisputeResolved` is followed by settle/refund events (check in T3).
- L3 (2026-12-14, indexer pass): implemented in `odd/tasks/indexer-gap-fix.md` against the REAL merged ABIs, so the `[ASSUMED]` names of S6 are replaced: `DisputeRequest(_arbitrator, _arbitratorDisputeID, _externalDisputeID, _templateId, _templateUri)`, `Ruling(_arbitrator, _disputeID, _ruling)`, `Evidence`, `MetaEvidence`, outcome `POLICY` (3). S2/S3 done as `TreasuryWithdrawn` -> `withdrawn` plus the tx-scoped orphan fallback; S4 was already done (`TxBuilt` has no handler or table); S5: the contract always returns a cancelled dispute's order to FULFILLED, so no `statusBeforeDispute` column was needed (`OrderDisputeCancelled` sets fulfilled); `OrderDisputeResolved` stores the outcome only, the settle/refund/cancel event is emitted before it; S7 jury handlers and columns removed. T0 resolved.
