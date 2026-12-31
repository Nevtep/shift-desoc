# SHI-100 + SHI-102 ParamController admin surface and governance path
Branch feat/SHI-100/paramcontroller-admin. Runner: vitest. Delivery: single PR into ia/develop (SHI-102 shares the page and is delivered with it).

## Specs
- S1 `/communities/[id]/parameters` shows every ParamController group (governance, eligibility, revenue, cohort, verifier) with chain-backed current values (works with the indexer down).
- S2 Authority mode is derived from `AccessManager.canCall(wallet, ParamController, setter)` via `useModuleCallAuthority`: admin-managed (direct write), governance-managed (proposal), `authority_not_resolved` when unreadable (fail closed).
- S3 Direct writes use the validated group setters (never raw `setUint256`/`setBool`, which bypass the revenue/cohort invariants), simulate-first through the shared module-call form.
- S4 SHI-102: group setters are in the proposal allowlist (generator supplement, deterministic); without direct permission the form prepares a prefilled `module_call` proposal draft.

## Tasks
- T1 (S1-S3) groups catalog, hook, panel, page, i18n EN/ES, nav flag. Done.
- T2 (S4) generator supplement + regenerated allowlist/meta. Done.

## Log
- L1 2026-12-12 Source: Linear SHI-100, SHI-102. Decision: parameter values are read from chain (grouped getters) instead of a new indexer projection; the "last change tx" field and the proposal-detail linkage (old/new value) are deferred to a follow-up since proposals already show decoded calldata.
- L2 Risk: item 2/3 (governance policy writes; allowlist extended additively). Independent verifier still recommended.
