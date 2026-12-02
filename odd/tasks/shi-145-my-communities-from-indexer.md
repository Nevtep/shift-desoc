# SHI-145 — Discover "my communities" from the indexer

Locator: `odd/tasks/shi-145-my-communities-from-indexer.md` · Engram topic `odd/shi-145-my-communities-from-indexer/tasks` (project `shift-desoc`) — **mirror PENDING: Engram tools were not available in the planning or implementation sessions (no engram tools surfaced via ToolSearch); supervisor to mirror from this file.**
Branch: `imp/SHI-145/my-communities-from-indexer` · Base `04c5010` · Delivery: single PR, work-unit commits · Runner: vitest (indexer + web)
Issue: SHI-145 (Improvement, Backlog, `workflow:needs-spec`, `domain:indexer`, `domain:manager`, Phase 1, updated 2026-11-20). Forecast **Risk: high** (item 3 indexer schema/event compatibility + item 1 re-index of stored data).

## Objective

The Manager lists "communities this wallet created" from the indexer (creator filter on `communities`), keeping a bounded RPC `eth_getLogs` scan only as a fallback when the indexer is unreachable, with the SHI-138 deadline, background retry and session-cache behavior unchanged.

## Problem

- `useMyDeployedCommunities` always runs the RPC scan: 200,000-block lookback, 10,000-block chunks, halving on 413 down to 250 (`apps/web/hooks/useMyDeployedCommunities.ts:19-21,40-85,94-98`). It is the only source of the list (no indexer path).
- Public RPC rate-limits (429)/rejects ranges (413) from every visitor's browser.
- The indexer cannot filter by creator: `communities` has no creator column (`apps/indexer/ponder.schema.ts:6-13`), although `CommunityRegistered` carries `creator` as an indexed arg (hook ABI `useMyDeployedCommunities.ts:14-16`); the handler drops it (`apps/indexer/src/index.ts:606-629`).

## Current evidence

- Handler `CommunityRegistry:CommunityRegistered` builds payload without creator and does insert + update: `apps/indexer/src/index.ts:606-629`.
- REST `/communities` (`index.ts:65-76`) is unfiltered; Ponder auto-generates GraphQL for the table, queried today as `communitiess(...)` with `where` filters used elsewhere (`apps/web/lib/graphql/queries.ts:1-36`, `where:` e.g. `queries.ts:40`).
- Web GraphQL client has a 10s deadline fetch (`apps/web/lib/graphql/request-deadline.ts:1-2`, wired at `apps/web/app/providers.tsx:70`); `useGraphQLQuery` wraps react-query (`apps/web/hooks/useGraphQLQuery.ts`).
- SHI-138 behavior to preserve: `DISCOVERY_DEADLINE_MS` 9s, `DISCOVERY_RETRY_DELAYS_MS` 15/30/60s, persistent cache TTL 45s, session-cache merge (`useMyDeployedCommunities.ts:25-30,102-117,160-229`). Existing tests: `apps/web/tests/unit/hooks/use-my-deployed-communities.test.tsx:43-188` (deadline, hang, reject, slow scan, unmount, merge, retry, online).
- Consumers: `components/communities/community-list.tsx`, `components/home/deploy-wizard.tsx`, `components/profile/profile-overview.tsx`; tests `tests/unit/components/deploy-wizard.test.tsx`, `deploy-preflight.test.tsx`.
- Indexer checks: `check:events` = `scripts/check-handler-event-signatures.ts`; `check:compat` = build + check:events + `test/integration/schema-compatibility-smoke.test.ts` (`apps/indexer/package.json:12-13`). Unit `test/unit/abi-event-compatibility.test.ts:14` lists `CommunityRegistered`.
- Browser RPC: `RPC_BASE_SEPOLIA` has no `NEXT_PUBLIC_` prefix (per issue; not re-verified here).
- Not verified: exact Ponder `where` input name for a text column (`creator`) on `communitiess`; confirm with generated schema (`apps/indexer/generated`) at T1.

## Scope

1. Indexer: add `creator` (lowercased address, text, notNull) to `communities`; set it in the `CommunityRegistered` handler (insert and update payload); no new REST route required (GraphQL is the contract).
2. Web: `CommunitiesByCreatorQuery` in `lib/graphql/queries.ts` (where `creator`, paginated, ids only); hook queries indexer first (address lowercased, chain filtered), then falls back to the existing bounded RPC scan on error/deadline.
3. Fallback bound: reduce lookback to a small window (proposal: 20,000 blocks, same chunking/413 halving) since the indexer is the primary path.
4. Docs: update `STATUS_REVIEW.md`/`IMPLEMENTATION_STATUS.md` notes, indexer README if it lists fields, QA section in PR.

## Non-goals

- Solidity/contract changes (none).
- Issue item 3 (`NEXT_PUBLIC_RPC_BASE_SEPOLIA`): split off — env/CI/delivery change (high-risk item 5), independent of the creator query; recommend a separate Improvement issue.
- Fixing staging indexer health (SHI-140), throttled catch-up (SHI-144), SHI-138 behavior changes.
- Indexing creator for any other table; changing authority/treasury/ParamController behavior.

## Specs

- **S1** `communities` stores `creator` from `CommunityRegistered.args.creator`, normalized lowercase, set on first insert and on replay (idempotent; `replay-idempotency` still passes).
- **S2** GraphQL `communitiess(where: { creator: $creator, chainId: $chainId })` returns the wallet's communities; verified against generated schema.
- **S3** `check:events`, `check:compat` pass; no event signature/ABI change; schema change is additive.
- **S4** `useMyDeployedCommunities` calls the indexer first, matching case-insensitively, scoped to the current `chainId`; when it succeeds it makes **no** `eth_getLogs`/`getBlockNumber` request.
- **S5** Indexer unreachable/erroring/non-200 (including the 10s GraphQL deadline) → bounded RPC scan fallback (smaller lookback), then session-cache fallback, as today.
- **S6** SHI-138 invariants unchanged: loading ends within `DISCOVERY_DEADLINE_MS` (9s) total across indexer+fallback; slow work applies late without restart; unmount cancels; bounded 15/30/60s silent retries; `online` rescan; results merged with completed sessions; persistent cache TTL honored.
- **S7** Hook return shape `{ communityIds, hasCommunities, isLoading, refetch }` unchanged for the three consumers.
- **S8** The deploy wizard remains reachable with the indexer down (QA).
- **S9** An empty indexer result for a wallet is treated as authoritative-but-possibly-stale: still merged with session cache; (decision in Q2).

## Tasks

- **T1** (S1,S2,S3) RED→GREEN: indexer integration/unit test that the handler persists lowercase `creator` and is replay-idempotent; add column in `apps/indexer/ponder.schema.ts`, handler in `apps/indexer/src/index.ts`; confirm generated GraphQL `where` shape. Run `test:unit`, `test:integration`, `check:events`, `check:compat`. Own commit (high risk).
- **T2** (S2,S4) Add `CommunitiesByCreatorQuery` + types and test in `apps/web/lib/graphql/queries.ts` / `queries.test.ts`.
- **T3** (S4–S7,S9) Hook: indexer-first with shared deadline, fallback to bounded RPC; extend `use-my-deployed-communities.test.tsx` (indexer success without getLogs, indexer error → RPC, hang → deadline/session cache, retries, mixed-case address, other chain). Reuse `useGraphQLClient`/deadline fetch; keep one `ScanControl`.
- **T4** (S3,S8) Docs/status updates and QA notes; web unit `pnpm --filter @shift/web test:unit` + typecheck.

## Checks

- `pnpm --filter @shift/indexer run test:unit` · `test:integration` · `check:events` · `check:compat`
- `pnpm --filter @shift/web test:unit` (narrow: `use-my-deployed-communities`, `queries`, `deploy-wizard`)
- Differential: other `communities` consumers (`/communities`, `Communities` query) output unchanged apart from added field.

## QA: how to test (Base Sepolia)

1. Re-index the indexer (schema change) and wait until healthy; query `communitiess(where:{creator:"0x…"})` in GraphQL playground.
2. Connect a wallet that created communities; the "My communities" list appears with **no `eth_getLogs`** in the Network tab.
3. Stop/block the indexer URL: the wizard opens within ~9s, shows session-cache communities; fallback scan is small; communities reappear on recovery without reload.
4. Connect a wallet with none: empty list, wizard reachable.

## Open questions

- Q1 Re-index/deploy: a new column on a Ponder table forces a full re-index; staging indexer currently has no deployment (SHI-140). Merge/QA is gated on indexer health — who schedules the re-index? (Not blocking implementation, blocking QA.)
- Q2 If the indexer is up but lagging (new community not yet indexed), should the hook still merge session cache (proposed yes, S9) and skip the RPC scan?
- Q3 Fallback lookback size (proposal 20,000 blocks) and whether creator column is `notNull` (proposal yes).
- Q4 Confirm splitting issue item 3 into its own issue.

## Log

- 2026-12-02 (planner): Re-read SHI-145 from Linear (no comments). Grounded evidence in repo; Linear not mutated; no commit. Engram mirror not written (tools unavailable) — marked pending. Item 3 split as non-goal. Ready to implement: yes, with Q1 gating QA only.
- 2026-12-02 (implementer): Open questions resolved with proposed defaults (lookback 20,000 blocks, creator notNull, NEXT_PUBLIC RPC split out, QA gated on indexer health). Engram tools unavailable: mirror remains PENDING. Native review skipped by operator rule; one independent audit follows.
- T1: RED = new `community-registered-creator.test.ts` failed (module `src/communities/projection` missing); GREEN after adding `creator` column + `projectCommunityRegistered` (handler delegates to it). Generated GraphQL now has `creator`/`creator_in`/... filters (`where: { creator: $creator }`). `check:compat`/`check:events` need `COMMUNITY_REGISTRY_ADDRESS`/`COMMUNITY_REGISTRY_START_BLOCK` env for codegen; both pass with dummy values.
- T2: RED = `graphql-communities-by-creator.test.ts` failed (export missing); GREEN after adding `CommunitiesByCreatorQuery`. Commit: see `git log` (feat(SHI-145): add CommunitiesByCreator GraphQL query).
- T3: RED = 7 new indexer-first tests failed; GREEN after hook change (indexer first via `useGraphQLClient`, paginated, lowercased creator + chainId; RPC fallback lookback 20,000; same single `ScanControl` and deadline). Existing slow-scan test adjusted to the new 3-chunk window (20,001 blocks => 3 chunks). Web unit suite: 142 files / 532 tests pass; tsc shows no errors in touched files; `next lint` cannot run in this worktree (invalid project directory error from the tool).
- T4: STATUS_REVIEW updated; IMPLEMENTATION_STATUS has no entry for this surface. Indexer: test:unit 11, test:integration 36, check:events, check:compat pass.
