# SHI-107 Cohorts admin (Economy entry, create/toggle, cohort state)

> Superseded (2026-12-18): a cohort is one escrowed investment round with milestones, opened with InvestmentCohortManager.createRound, and the manager has no setCohortActive, see odd/tasks/shi-333-investor-revenue-share.md

Branch feat/SHI-107/cohorts-admin. Runner: vitest (web, indexer). Delivery: ask-on-risk, PR against ia/develop.

## Specs
- S1 Overview "Economy" tab is operable and routes to `/communities/[id]/economy`, a hub listing each economic surface with truthful module presence (deployed = every required module address non-zero).
- S2 `/communities/[id]/economy/cohorts` lists cohorts (terms, target ROI, invested, recovered, ROI progress, status) and investors per cohort from the indexer.
- S3 Create cohort and toggle active use `InvestmentCohortManager.createCohort/setCohortActive`; direct execution only when `AccessManager.canCall` is an immediate grant, otherwise the exact call is prepared for the governance proposal builder (`template=module_call`).
- S4 Indexer projects `CohortRegistry:{CohortCreated,InvestmentAdded,CohortPaid,CohortCompleted}` and `InvestmentCohortManager:{CohortActivationUpdated,InvestmentIssued}` into `cohorts` / `cohort_investments`, community resolved from the emitter; endpoints `/communities/:id/cohorts`, `/cohorts/:cohortId`, `/investments`.
- S5 EN/ES strings (`lib/i18n-economy.ts`).

## Tasks
- T1 (S4) cohort reducer + handlers + endpoints. Inline. Commit 11e206a.
- T2 (S3) generic `ModuleCallForm`, `useModuleCallAuthority`, governance `module_call` template. Inline.
- T3 (S1,S2,S5) Economy hub + cohorts panel + tab enabled. Inline.

## Log
- L1 2026-12-12 Source: Linear SHI-107 and the Manager completion mandate (autonomous).
- L2 Decision: `CohortCreated` does not carry the active flag, so the projection starts inactive and corrects on `CohortActivationUpdated`/first `InvestmentAdded` (contract only accepts investments on active cohorts). `CohortRegistry.setCohortActive` emits no event; the Manager toggles through the ICM, which does.
- L3 Decision: `ModuleCallForm`/`module_call` are the shared admin primitives for SHI-108..115.
- L4 Risk: item 3 (shared governance proposal container gains an opt-in template; overview Economy tab enabled).
