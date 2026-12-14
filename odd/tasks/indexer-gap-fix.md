# Indexer pass: make the Ponder indexer correct for the merged contract areas

- Objective: `check:events` and `check:compat` pass, and every new or changed event of A1 (commerce/token), A2 (economy), A3 (registry, verifiers, credentials, engagements) and the Safe treasury is projected, with endpoints, tests first and replay-safe handlers.
- Branch: `feat/indexer-gap-fix` from `ia/develop` (fe381a3). Delivery: ONE PR against `ia/develop`, not merged by the implementer. Test runners: `pnpm --filter @shift/indexer run test:unit|test:integration|check:events|check:compat`.
- Mirror: Engram project `shift-desoc`, topic `odd/indexer-gap-fix/tasks`.
- Related docs: `shi-247-safe-treasury-manager-indexer.md` (section A only), `shi-320-indexer-commerce-economy-fixes.md`.
- Status: IMPLEMENTED; see the Log for evidence and the open items.

## Specs

- S1. `pnpm --filter @shift/indexer run check:events` and `run check:compat` pass against the merged ABIs (handlers for removed events dropped).
- S2. A1: no `TreasuryDeposit`/`TreasuryWithdrawal`/emergency handlers (the token is reserve-only); Marketplace `OrderDisputeCancelled`, `OrderDisputeResolved`, `OrderBackingMinted`, `RefundPolicyUpdated`; CommerceDisputes ERC-792/1497 events (`DisputeRequest`, `Ruling`, `Evidence`, `MetaEvidence`) with a `dispute_evidence` table and `GET /communities/:id/disputes/:disputeId/evidence`; jury handlers and columns removed; `HousingManager` unit staking handlers removed.
- S3. A2: `RevenueRouter.TreasuryWithdrawn` is `withdrawn` and never revenue; an orphan `TreasuryAllocated` (no `RevenueDistributed` in its tx) is reclassified as `withdrawn` (SHI-320 S2); `TaggedRevenueRouted` is projected; investor entry goes straight to the treasury (`investor_entries`); the SHI-293 escrow plan (plans, commitments, milestones, tranche releases, refunds); investment `weight` is a bigint (uint128).
- S4. A3: registry admin grant/revoke/handoff (`community_admins`), `CommunityStatusChanged`, alliances; `ProjectDetailsSet`/`ProjectStatusChanged`; `VerifierAdded`/`VerifierRemoved` audit rows; course verifier changes; position and credential application rejection/withdrawal; `FraudReportOutcome`, verification credits and action changes; pause state of every fund module; holding-cap params (already `UintParamSet`).
- S5. Safe treasury (SHI-247 section A): minimal Safe ABI, discovery of the Safe (`treasuryVault` registry key) and the guard (`TreasuryAdapter.GuardSet`), tables `treasury_safe`, `treasury_policy_event`, `treasury_spend`, `treasury_inflow`, `treasury_admin_op`, `treasury_pause`, endpoints `/communities/:id/treasury`, `/treasury/activity`, `/treasury/policy`; spend limits optional (`windowCap` nullable, `limits: "off"`).
- S6. Additive API: existing endpoints keep their keys; the only removals are the jury columns of `commerce_disputes` (contract removal, SHI-320 S7).

## Tasks

- T1 (S1, S2, S3 revenue) Follow the merged commerce and economy contracts. Route: inline. Commit `0f81dd6`. Risk: item 3.
- T2 (S3) Investor entry and staged capital release. Route: inline. Commit `76272d0`. Risk: item 3.
- T3 (S4) Registry admins, pause state, verifier roster, application outcomes. Route: inline. Commit `e021926`. Risk: item 3.
- T4 (S5) Safe treasury. Route: inline. Commit `8f28241`. Risk: items 3 and 2.
- T5 Docs, Engram mirror, PR.

## Integration notes (for the Manager and the freeze)

- New endpoints: `/capital-plans`, `/capital-plans/:planId`, `/investor-entries`, `/admins`, `/module-pause`, `/verification-events`, `/disputes/:disputeId/evidence`, `/treasury` (now with `safe`, `paused`, `limits`), `/treasury/activity`, `/treasury/policy`. All under `/communities/:communityId`.
- `GET /communities/:id/revenue` totals gain `withdrawn` and `tagged` per token; `GET .../token` summary keeps `treasuryDeposited`/`treasuryWithdrawn` at 0 (deprecated).
- Member and application statuses gain `rejected` and `withdrawn`.

## Open questions and known limits

- OQ1 (Safe inflows of non-protocol ERC-20s): token transfers into and out of the Safe are indexed only for the community token (`CommunityToken:Transfer`) plus the protocol events that explain an inflow (investor entry, escrow tranche, router share). USDC or other allowed tokens sent straight to the Safe are NOT visible to the indexer because Ponder needs a static token address or a factory for them. Default: the Manager reads balances on chain (SHI-247 S7). Follow-up if wanted: an env-configured token list.
- OQ2 (guard discovery): `TreasuryAdapter.GuardSet` cannot be a Ponder factory (the adapter address is per community), so `TreasuryPolicyGuard` is indexed on any address and its handlers accept an event only from the guard recorded for that community. Guard events emitted before `GuardSet` (if any) are dropped by design.
- OQ3 (Safe ABI): `abis/Safe.json` is hand-written from the Safe v1.5.0 interface (no `@safe-global/safe-deployments` package is installed); the unit test pins every topic hash. It is not produced by `copy-ponder-abis.js`, which now preserves it.
- OQ4 (SafeSetup): not indexed. The Safe is set up before the registry maps it to a community, so owners and threshold are read on chain at registration (`ModuleAddressUpdated(treasuryVault)`).
- OQ5 (balances): `/treasury` does not return token balances (they are not event derived); the Manager reads them on chain.
- Known environment failure on the base: `test/unit/rpc-get-logs-range-limit.test.ts` checks that the installed `@ponder/core` carries a local patch; the patch is not applied in this workspace install, so that single test fails before and after this change.
- `tsc` cannot resolve the `@/generated` virtual module, so handler argument names were verified against the ABIs with a script instead (no mismatches).

## Log

- L1 (2026-12-14, from the coordinator session, verbatim): "New task: INDEXER pass. ia/develop now has all contract areas + freeze wiring + fresh ABIs in apps/indexer/abis (PRs #183-#188 merged). New branch `feat/indexer-gap-fix` from current origin/ia/develop. Scope: make the Ponder indexer correct for the merged contracts: (1) `pnpm --filter @shift/indexer run check:events` and `check:compat` must pass ... (2) handlers/schema/endpoints for ALL new or changed events from A1 ..., A2 ..., A3 ..., Safe ... plus odd/tasks/shi-320-indexer-commerce-economy-fixes.md ... Tests first (unit + integration schema smoke), idempotent reindex. Do NOT touch contracts or apps/web UI."
- L2 Baseline: `check:events` failed on 8 handlers for removed events (CommerceDisputes jury x2, HousingManager staking x2, CommunityToken treasury and emergency x4); 114 handlers registered; 49 events across 20 contracts had no handler (mostly `AuthorityUpdated`/ERC-20/ERC-1155 noise, which stays unhandled on purpose).
- L3 Evidence per slice: T1 RED 11 failing tests (`revenue-withdrawn-tagged`, `commerce-arbitration`) then green; T2 `capital-plans` 10 tests; T3 `a3-projections` 8 tests and `member-application-outcome` 3 tests; T4 `safe-treasury` 19 tests (RED first: the file did not exist); `handler-registration` (Ponder rejects two handlers for one event; it was RED right after the first draft of T4 and drove the move of the inflow fan-out into the event's own handler) and `handler-coverage`. Full suite: 215 tests, 214 pass, 1 environment failure (see limits). `check:events` passes for 27 contracts; `check:compat` passes (codegen, events, smoke test now asserting every new table).
- L4 Process notes: for T2 and the member-outcome reducer the implementation was drafted in the same step as its tests, so no isolated RED run was recorded for those two; the others were observed RED.
- L5 Review: native review not started (`review assess` reports the range under budget; consent is the user's).
