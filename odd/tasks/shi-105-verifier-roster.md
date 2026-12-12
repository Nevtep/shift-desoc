# SHI-105 — Verifier roster: see verifiers, VPT power, bans and history in the Manager (read-only)

Locator: `odd/tasks/shi-105-verifier-roster.md` · Engram (project `shift-desoc`): `odd/shi-105-verifier-roster/tasks`
Linear: SHI-105 (Feature, `domain:manager`, High, Phase 3). Branch: `feat/SHI-105/verifier-roster`, cut from `origin/ia/develop` (5c8cf19). Delivery: one PR against `ia/develop`. Runner: vitest (indexer + web).
Risk: **none** (read-only projection and UI; additive tables/contracts in the indexer, no contract, role or ABI change).

## Specs
- **S1** The indexer projects `VerifierPowerToken1155:VerifierGranted/VerifierRevoked` into a per-community roster (net power) and `VerifierElection:VerifierPowerAdjusted/VerifierSetUpdated/VerifiersBanned/VerifierUnbanned` into a history table with reason CID and transaction.
- **S2** `GET /communities/:id/verifiers` returns the roster plus a summary (verifiers, eligible, banned, total power); `GET /communities/:id/verifiers/:address` returns the item and its history; `GET /communities/:id/verifiers/readiness` has the same shape as the engagement readiness endpoint.
- **S3** Manager route `/communities/[communityId]/verifiers` (table: address, power, share, status chip Active / Banned / Not eligible; summary strip; readiness banner; source label) and `/communities/[communityId]/verifiers/[address]` (history with reason and tx link).
- **S4** Empty state: "No verifiers yet. Engagements cannot be submitted until at least N verifiers are eligible", N = largest `panelSize` among active Valuable Actions (read on-chain via `getActiveValuableActions` + `getValuableAction`); a shortfall warning when eligible < N.
- **S5** EN/ES strings.

## Tasks
- **T1 (S1,S2)** indexer tables, projection helpers, roster view model, handlers, endpoints. RED: `verifier-roster-projection.test.ts` and `verifier-roster-endpoint.test.ts` failed to load the missing modules; GREEN: 8 + 2 tests. Commit `6c37278`.
- **T2 (S3,S4,S5)** Manager hooks, components, routes, i18n and a link from the community overview header. RED: `components/verifiers/verifier-roster.test.tsx` failed to load the components; GREEN: 9 tests. Commit: see Log.

## Decisions
- The "Holds VPT but not in the election set" chip from the issue is dropped: SHI-135 made the VPT token roster canonical, so the two sets cannot diverge any more. Chips: Active, Banned, Not eligible (held power before, holds 0 now).
- Power is the net of `VerifierGranted`/`VerifierRevoked` (adminTransfer emits a revoke and a grant, so it is covered). A banned address keeps its row with `isBanned`; unban does not restore power (contract behaviour).
- `VerifierSetUpdated` carries only counts, so it is history-only (community-wide row, no address).
- Panel-size requirement is read on-chain because the indexer's `valuable_actions` projection does not carry `panelSize`; avoids touching that shared projection.

## Checks
- `cd apps/indexer && npx vitest run test/integration/verifier-roster-*.test.ts` and `pnpm run check:events`.
- `cd apps/web && npx vitest run components/verifiers tests/unit`. Known unrelated failures: `allowlist-generator-determinism` (ts-node missing in the worktree), `rpc-get-logs-range-limit` (ponder patch not applied in the worktree), tsc errors in deploy-wizard tests.

## QA: how to test (Base Sepolia)
1. On a new community open `/communities/<id>/verifiers`: empty state with the panel-size requirement.
2. Assign verifiers on-chain (`adjustVerifierPower`): the roster shows them with the same power as `balanceOf` on the VPT token.
3. Ban one: the status chip and the ban reason appear in the detail history.

## Log
- L1 (2026-12-12): Task from the Manager completion mandate: "SHI-105 verifier roster (read-only)". Issue text re-read from Linear; design decisions above.
