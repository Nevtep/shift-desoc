# SHI-358 — failed module reads in the Manager

Objective: a failed read of the community modules is repeated on its own, is told apart from a missing module, and never enables a write.
Branch: `fix/SHI-358/failed-module-reads` (from `origin/ia/develop` 038573e3). Delivery: one PR. Test runner: `cd apps/web && npx vitest run`, `npx tsc --noEmit -p .`.

## Specs

- S1 — Scope 1: "`useCommunityModules` repeats a failed read on its own, with growing waits and a limit, so that it does not flood a node that is limiting requests."
  Acceptance 1: "The node fails and then recovers: each page works again without a reload."
- S2 — Scope 2: "The two Retry buttons of work offers use the `refetch` that SHI-354 added."
- S3 — Scope 3: "\"The read failed\" and \"the module is not deployed\" are different states, with different texts in EN and ES. The first one offers Retry."
  Acceptance 2: "No page says that a module is not deployed while the read is failing."
  Acceptance 4: "A community that really lacks a module shows the same text as today."
- S4 — Scope 4: "A state of loading ends: in the data, in a reason, or in an error with Retry." (community menu, voting power, the quorum rule, the appeal panel)
- S5 — Acceptance 3: "A failed read never enables a write." (shared write surface: "Writes disabled with no real reason in most other pages.")

## Tasks

- T1 (S1) inline — shared per-(chain, community) store in `useCommunityModules`: one read for all subscribers, automatic retry with growing waits and a limit, `refetch` restarts it. Status: done, 8222300a.
- T2 (S3, S5) inline — `moduleReadState` helper, `ModuleReadFallback` component and EN/ES texts; write surface gets a "modules unreadable" reason with Retry. Status: done, 1d1f979e.
- T3 (S3, S4) inline — pages listed in the issue end in data, the real missing text, or a read error with Retry. Status: done, 3735532e.
- T4 (S2) inline — work-offer Retry buttons repeat the module read. Status: done, 6e061b28.

## Log

- L1 (issue SHI-358, verbatim): Title: After one failed read, Manager pages stay stuck or say that a module is not deployed

  Problem: Almost every page of the Manager first asks the chain for the module addresses of the community (`apps/web/hooks/useCommunityModules.ts`). If that read fails once, nothing repeats it: the page stays stuck until the user leaves it or reloads, even when the node works again.
  Found by reading the code, not reproduced in a browser:
  * False text: disputes, housing, projects, members, the economy hub and others say that the community does not have the module, when only the read failed.
  * Loading forever: the community menu, voting power, the quorum rule and the appeal panel.
  * Retry that does nothing: publish a work offer, and the detail of a work offer.
  * Writes disabled with no real reason in most other pages.

  Scope:
  1. `useCommunityModules` repeats a failed read on its own, with growing waits and a limit, so that it does not flood a node that is limiting requests.
  2. The two Retry buttons of work offers use the `refetch` that SHI-354 added.
  3. "The read failed" and "the module is not deployed" are different states, with different texts in EN and ES. The first one offers Retry.
  4. A state of loading ends: in the data, in a reason, or in an error with Retry.

  Acceptance criteria:
  1. The node fails and then recovers: each page works again without a reload.
  2. No page says that a module is not deployed while the read is failing.
  3. A failed read never enables a write.
  4. A community that really lacks a module shows the same text as today.

  Risk: Shared web hook, used by about 50 places. No contract or indexer change.
- L2 (2026-12-20) Design: each of ~67 hook instances held its own state, so a Retry in one panel never reached the write surface or the menu. The hook now subscribes to one module-level entry per (chain, community, registry): one read, one backoff schedule, one Retry for every subscriber; the entry is dropped when the last subscriber unmounts. The error shows after the first failure (no endless spinner) while retries continue in the background.
- L3 (2026-12-20) T1 RED: 4 new tests of `tests/unit/hooks/use-community-modules-retry.test.tsx` failed on the old hook (no new attempt, one read per instance). GREEN at 8222300a. Waits 2, 4, 8, 16, 32 s, then Retry only.
- L4 T2 RED: 4 tests (decision, hook, form Retry) failed; GREEN at 1d1f979e. Fail closed: `modulesRead` "failed" -> `modules_unreadable`, "loading" -> `checking`, before any authority answer.
- L5 T4 RED: `tests/unit/work-offers/module-retry.test.tsx` 2 failing (Retry called the dependent query only); GREEN at 6e061b28.
- L6 T3 RED: `tests/unit/community-modules/failed-read-pages.test.tsx` 12 failing / 8 passing (the 8 "missing keeps today's text" cases already passed = acceptance 4 baseline); engagement chain state 2 failing; invest card 1 failing. GREEN at 3735532e.
- L7 Checks: `npx vitest run` 354 files, 3059 passed; `npx tsc --noEmit -p .` 21 errors (baseline 21, none new).
- L8 Not changed: store, store admin and params panels already guard with `modules &&` (no false text; their writes now show the failed read through the write surface). Settings uses the registry record, not the modules. Work-offer "module missing" texts come from the extension module read (`useWorkOffersModule`), not from this hook.

- L9 (2026-12-20) Independent verifier at 4d5cf8ca: store and write gating pass; one correction batch requested: (1) submit-time "missing" texts during a failed read (direct proposal composer, valuable action admin), (2) an unqueryable read (no registry, no client, invalid id) stayed "loading" forever, (3) add the verifier's store probes as regression tests.
- L10 Correction RED: `submit-time-missing.test.tsx` failed-read case failed (composer said "Governor module is missing"); `use-module-admin-surfaces.test.tsx` new case failed (`module_unresolved` instead of `modules_unreadable`, a second write path found by grep: `useModuleAdmin`); `module-read-notice.test.tsx` "cannot run" case and 2 store probes failed (no `isUnavailable`). GREEN at 253c7d5a (submit texts, valuable action, `useModuleAdmin`/`useModuleExecutor`) and a3bdc102 (`isUnavailable` + "unavailable" state with EN/ES text; probes kept as `tests/unit/hooks/use-community-modules-store.test.tsx`).
- L11 Checks after correction: `npx vitest run` 356 files, 3072 passed; `npx tsc --noEmit -p .` 21 errors (baseline). The handoff panel keeps today's `moduleMissing` text for an unqueryable read (allowed: "or today's behaviour").
- L12 (2026-12-20) Independent review of PR 257 at 823168a4 (Copilot out of credits; review done in-house). Verified: (1) HIGH real: the entry took the reader of its last subscriber, which read that component's current community; reproduced by a test where A showed community 1002's modules under 1001. (2) MEDIUM real: a successful entry kept alive by the menu was never re-read. (3) LOW real: `isUnavailable` reached only `moduleReadFallback`. (4) LOW real: `useModuleAdmin` panels had no Retry. (5) NIT real.
- L13 Fix RED: 2 store tests (bound reader, re-read on mount) failed; 9 tests for the unavailable reason (decision, reason text, `useModuleAdmin` reason and Retry, `ModuleReadProblem`, menu, economy hub, verification hub, handoff) failed. GREEN at 045d2a3b (reader bound to the key when the entry is created, never replaced; stale-while-revalidate after 5 s on a new subscriber, a failed re-read keeps the modules) and a03d4420 (`modules_unavailable` write reason, `modulesReadForWrites`, `ModuleReadProblem` above the 5 `useModuleAdmin` containers, `retryModules`/`modulesRead` from `useModuleAdmin`, `useModuleExecutor` depends on fields).
- L14 Checks: `npx vitest run` 356 files, 3083 passed; `npx tsc --noEmit -p .` 21 (baseline). Note: re-reads still go through `useCachedPublicClient`, whose `readContract` cache lasts 20 s, the same as each page mount before this branch.
