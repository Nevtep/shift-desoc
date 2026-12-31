# SHI-106 Juror selection and fraud visibility
Branch: feat/SHI-106/juror-fraud (off ia/develop). Runners: vitest (web), vitest (indexer).

## Specs
- S1: Indexer projects `VerifierManager.JurorsSelected` into `juror_selections` (block, seed, weighted, juror count, total power) and `FraudReported` into `fraud_reports`; `/communities/:id/engagements/:engagementId/jury` and `/communities/:id/fraud-reports[?engagementId]`.
- S2: Each fraud report shows every offender's current roster status (Banned / Active / Not eligible / Unknown); a report is Resolved only when all offenders are banned.
- S3: Engagement detail shows the selection metadata and that engagement's fraud reports; the verifiers page lists community fraud reports.
- S4: `reportFraud(engagementId, offenders, evidenceCID)` from the engagement page, simulate-first when `canCall` is verified; offenders are chosen from the indexed panel.
- S5: No direct permission: the exact call becomes a `module_call` proposal draft; with no governor, disabled with the reason. Indexer errors shown, no fabricated state. EN/ES.

## Tasks
- T1 (S1,S2): indexer schema, `verifiers/fraud.ts`, handlers, endpoints (commit b0cc6a9). Inline.
- T2 (S3-S5): `lib/fraud`, `useJury`, panel, containers, wiring into engagement detail and verifiers page, i18n. Inline.

## Decisions
- A fraud report does not ban by itself (`reportFraud` only emits); "resolved" is derived from the roster ban status, never stored.
- The existing Juror Panel table is untouched; the selection metadata and fraud section are a separate component, so the engagement detail diff is one import and one element.
- Existing `/engagements/:id` payload is unchanged; new data comes from new endpoints.

## Log
- L1: SHI-106 from Linear: juror panel with weights/selection block and fraud reports per engagement, plus admin-side fraud action with authority gating.
Risk: item 2 (UI authority routing; contract enforces) and item 1 (new tables only; existing juror_assignments untouched).
