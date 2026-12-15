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
- [ ] T1 (S1) inline
- [ ] T2 (S2) inline
- [ ] T3 (S3) inline
- [ ] T4 (S4) inline
- [ ] T5 (S5) inline
- [ ] T6 (S6) inline

## Log
- L1 2026-12-14 Request: "Implement test-first, one work-unit commit per item" (items S1-S6 above); "Push and open a PR against ia/develop; do not merge."
