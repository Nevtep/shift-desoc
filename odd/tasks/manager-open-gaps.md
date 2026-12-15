# Manager open gaps
Branch `fix/manager-open-gaps` from `origin/ia/develop`, PR against `ia/develop`. Runner: web vitest (`pnpm --filter @shift/web test:unit`), build `pnpm --filter @shift/web build`.

## Specs
Behaviour source of truth: `docs/EN` and the contracts. UI strings in EN and ES. No on-chain transactions.
- S1 "SHI-287: project creation is broken (apps/web/components/projects/projects-panel.tsx passes 2 args to ProjectFactory.create, which takes 6; check the contract), plus cohort/goal/status display and status actions."
- S2 "SHI-300: stop offering verifierPanelSize/verifierMin (apps/web/lib/params/groups.ts)."
- S3 "SHI-283 leftovers: setEligibilityParams in the crucial-flows catalog, its test, and scripts/legacy."
- S4 "SHI-285: show the 51% quorum in the Manager."
- S5 "SHI-247: real Safe balances via on-chain reads."
- S6 "SHI-295: display dispute evidence in disputes-panel."

## Tasks
- [x] T1 (S1) inline, `e3e54dc`
- [x] T2 (S2) inline, `8f17d15`
- [x] T3 (S3) inline, `950bfe5`
- [x] T4 (S4) inline, `9e3f4f6`
- [x] T5 (S5) inline, `1a02aa2`
- [x] T6 (S6) inline, `969ba40`

## Log
- L1 2026-12-14 Request: "Implement test-first, one work-unit commit per item" (items S1-S6 above); "Push and open a PR against ia/develop; do not merge."
- L2 2026-12-14 Checks: `pnpm --filter @shift/web build` passed. `test:unit`: 1764 passed, 0 failed; 3 of the 7 tests in `components/engagements/engagement-lifecycle.test.tsx` never ran because its worker ran out of heap (alone too); no file changed on this branch is in that test's import graph. Not run on the base commit.
- L3 2026-12-14 Left open: ProjectFactory is not a proposal-composer target (governance mode shows calldata; the allowlist is generated from `lib/deploy/access-matrix.json`, outside this scope); no `updateProject` form; `scripts/legacy/hardhat/create-community.ts` still passes `minSeniority`/`minSBTs` (outside this scope). Risk: none.
- L4 2026-12-14 PR 203 review (5 Copilot comments) fixed: `93a94bf` quorum per voting mode at the proposal snapshot; `0d41bf4` payment token keyed by chain; `bd71d08` delayed revalidation after confirmed project and evidence writes. RED 11 failing tests, then GREEN. Build passed; vitest excluding `engagement-lifecycle.test.tsx` (heap crash also on the base commit, per the coordinator): 1773 passed, 0 failed.
