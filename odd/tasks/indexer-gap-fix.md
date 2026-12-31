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
- OQ6 (S3 asks for ERC-20 transfers into the Safe for allowed tokens): NOT done. Ponder needs a static token address list or a factory to watch a token that no registry key points to. Deferred follow-up: an env-configured `TREASURY_TRACKED_TOKENS` list with an ERC-20 `Transfer` contract filtered in the handler by the community Safe. Until then the Manager reads balances on chain (OQ5) and non-community-token outflows appear only as Safe executions.
- OQ7 (same-amount collapse): inflow and spend ids are (tx, token, recipient, amount) so a plain transfer and the protocol event that explains it are one row. Two inflows with the same token, recipient and amount in one transaction still collapse into one row.
- OQ8 (SafeSetup, ApproveHash): `SafeSetup` stays unindexed (owners and threshold are read on chain at registration, after the Safe was set up). `ApproveHash`, `ChangedFallbackHandler`, `ExecutionFromModuleSuccess/Failure` are projected.
- OQ5 (balances): `/treasury` does not return token balances (they are not event derived); the Manager reads them on chain.
- Known environment failure on the base: `test/unit/rpc-get-logs-range-limit.test.ts` checks that the installed `@ponder/core` carries a local patch; the patch is not applied in this workspace install, so that single test fails before and after this change.
- `tsc` cannot resolve the `@/generated` virtual module, so handler argument names were verified against the ABIs with a script instead (no mismatches).

## Log

- L1 (2026-12-14, from the coordinator session, verbatim): "New task: INDEXER pass. ia/develop now has all contract areas + freeze wiring + fresh ABIs in apps/indexer/abis (PRs #183-#188 merged). New branch `feat/indexer-gap-fix` from current origin/ia/develop. Scope: make the Ponder indexer correct for the merged contracts: (1) `pnpm --filter @shift/indexer run check:events` and `check:compat` must pass ... (2) handlers/schema/endpoints for ALL new or changed events from A1 ..., A2 ..., A3 ..., Safe ... plus odd/tasks/shi-320-indexer-commerce-economy-fixes.md ... Tests first (unit + integration schema smoke), idempotent reindex. Do NOT touch contracts or apps/web UI."
- L2 Baseline: `check:events` failed on 8 handlers for removed events (CommerceDisputes jury x2, HousingManager staking x2, CommunityToken treasury and emergency x4); 114 handlers registered; 49 events across 20 contracts had no handler (mostly `AuthorityUpdated`/ERC-20/ERC-1155 noise, which stays unhandled on purpose).
- L3 Evidence per slice: T1 RED 11 failing tests (`revenue-withdrawn-tagged`, `commerce-arbitration`) then green; T2 `capital-plans` 10 tests; T3 `a3-projections` 8 tests and `member-application-outcome` 3 tests; T4 `safe-treasury` 19 tests (RED first: the file did not exist); `handler-registration` (Ponder rejects two handlers for one event; it was RED right after the first draft of T4 and drove the move of the inflow fan-out into the event's own handler) and `handler-coverage`. Full suite: 215 tests, 214 pass, 1 environment failure (see limits). `check:events` passes for 27 contracts; `check:compat` passes (codegen, events, smoke test now asserting every new table).
- L4 Process notes: for T2 and the member-outcome reducer the implementation was drafted in the same step as its tests, so no isolated RED run was recorded for those two; the others were observed RED.
- L5 Review: native review not started (`review assess` reports the range under budget; consent is the user's).
- L6 (2026-12-14, independent review of #189, fixes): (1) a guard `SpendExecuted(amount, 0, 0)` (limit OFF) is stored as a plain `token_transfer` with null window and `deriveLimits` ignores a zero cap; the earlier comment was wrong. (2) Web-facing contract changes kept backward compatible where cheap (list below). (3) `projectTreasurySafeRegistered` checks `getCode`, tolerates only revert / zero-data (not a Safe) and rethrows every other error so Ponder retries. (4) inflows carry the cohort manager's `investmentToken()` (cached read, errors rethrown) and a zero-total tranche records nothing; inflows are recorded only when the recipient is the community Safe. (5) ids include the amount. (6) the new handlers require the resolved module key to be in the contract allowlist. (7) module executions, fallback handler and approved hashes projected; registering a different Safe resets modules and guard slots. (8) activity paged in SQL by (block, logIndex, id), `/revenue` and `/disputes` paged in SQL, evidence bounded, limits are `{enabled, tokens}`. (9) rejected guard emitters write unmapped-emitter telemetry. (10) handler-body tests with a fake indexing db (`test/unit/safe-treasury-handlers.test.ts`, `response-compat.test.ts`).
- L7 Bug found by the handler-body tests: `treasury_safe` and `treasury_pause` are keyed by `communityId`, not `id`, and `findRow` reads `{id}`, so every Safe lookup returned nothing. All Safe reads now go through `db.find(treasurySafe, { communityId })`.
- L8 Evidence: RED first (18 handler tests and 5 response tests failing), then green. Full suite 246 passed, 1 environment failure (ponder patch check, also failing on the base); `check:events` 27 contracts; `check:compat` passes.
- L9 (2026-12-14, Copilot review of #189, second round): (a) the raw ERC-792 `ruling` is a uint256, now a bigint column (serialized as a decimal string) instead of a truncated integer; (b) arbitrator dispute ids are unique per arbitrator, so `dispute_arbitrations.id` is `communityId:arbitrator:arbitratorDisputeId` and `Ruling` looks up by `_arbitrator` too; (c) `Committed` raises `capital_plans.totalCommit` and `investors` live (a refund can be enabled without `CommitmentsClosed`), `CommitmentsClosed` stays authoritative; (d) registration snapshots the Safe's guard slot, module guard slot and enabled modules from its storage (the wizard installs both guards before the registry maps the Safe), and a replaced Safe never inherits the previous one's slots or modules; (e) `limits` is derived from ParamController (`TREASURY_WINDOW_BPS`, `TREASURY_WINDOW_SECONDS`, per-token `TREASURY_WINDOW_ABS`) plus the adapter `capBps`, not from past spends; spends only fill in the last window usage. Known gap: a ParamController default (not set per community) is not an event, so a limit enabled only by a default is not seen.

## Response contract changes for the Manager (apps/web)

Endpoints are under `/communities/:communityId`. Status of each change: **compat** means an existing consumer keeps working, **breaking** means the web must adapt.

- `GET /investments`, `/cohorts/:cohortId` (`investors[]`, `investments[]`): `weight` is still a JSON number (exact up to 2^53; the contract field is uint128) and `weightExact` is the exact decimal string. **compat**. `lib/economy/investments.ts` should sum `weightExact` with BigInt when exactness matters.
- `GET /disputes`: rows keep `jurors: null`, `juryDeadline: null`, `refundVotes: 0`, `payoutVotes: 0`. **compat**, but the commerce jury is gone: `disputeActions` / the vote buttons can never fire.
- `GET /disputes`: `status` has a new value `awaiting_ruling` (a dispute handed to the arbitrator) and `outcome` a new value `policy`. **breaking** for exhaustive unions (`t.status[dsp.status]`); the web must add both labels. `summary` gains `awaitingRuling` and `policy` counters and drops nothing.
- `GET /disputes/:disputeId/evidence`: new; now accepts `limit` and `offset` and returns `nextOffset`.
- `GET /revenue`: `totals.*` gain `withdrawn` and `tagged`; `events[].kind` gains `withdrawn` and `tagged`, `events[].note` is new (JSON string for `tagged`). `events` is now cut in SQL (same `limit`/`offset`, same `nextOffset`). `treasury` rows are no longer counted when they are a pull (orphan reclassification), so `distributed` is the revenue figure. **compat** for readers of known keys.
- `GET /token`: `treasuryDeposited` and `treasuryWithdrawn` stay as 0 (deprecated: the token is reserve-only). **compat**.
- `GET /housing`: `stakedBacking` stays 0 (deprecated). **compat**.
- Member and application statuses gain `rejected` and `withdrawn` (members, positions, credentials list filters). **breaking** for exhaustive unions.
- `GET /treasury`: additive keys `safe`, `paused`, `limits`; `policies.call[]` rows now carry `selector`. `limits` is `{ enabled, windowBps, windowSeconds, tokens: [{ token, capBps, windowAbs, windowActive, windowSpent, windowCap }] }` (never a string; bigints are decimal strings).
- `commerce_disputes.ruling` (new, internal to `/disputes` rows): decimal string of the raw uint256 ruling; `outcome` is the economic result.
- `GET /capital-plans`: `totalCommit` and `investors` are live while the plan is `committing`. `builds` stays `[]`.
- `GET /treasury/policy`: `{ communityId, policies, limits }` with the same `limits` shape. New.
- `GET /treasury/activity`: new, one merged feed `{ total, items[], nextOffset }`; each item has `type` in `inflow | spend | admin_op | policy_change`, ordered by (block, logIndex, id) descending.
- `GET /capital-plans`, `/capital-plans/:planId`, `/investor-entries`, `/admins`, `/module-pause`, `/verification-events`: new.
