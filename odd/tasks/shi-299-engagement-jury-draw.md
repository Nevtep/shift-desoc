# SHI-299 Draw the engagement jury from the Manager and store 2^128-range juror ids safely in the indexer

> Superseded (2026-12-19): there is no selectJurors and no Draw jury button; submitting work or an appeal requests a VRF number and JuryRandomness assigns the jury (the 2^128 appeal-id indexer specs still apply), see odd/tasks/shi-348-jury-randomness.md

- Objective: a Manager "Draw jury" action so `Engagements.selectJurors` actually gets triggered, and an indexer that survives the `1 << 128` appeal selection ids.
- Linear: SHI-299 (I12; findings V01, V03; decisions S12, S13). Branch: `fix/SHI-299/engagement-jury-draw` from `ia/develop`.
- Delivery strategy: `ask-on-risk`; one PR, work-unit commits per task; the indexer unit (T1-T3) lands first and alone because SHI-309 needs it.
- Test runner: indexer `pnpm --filter @shift/indexer run test:unit`; web `pnpm --filter @shift/web test:unit` (vitest). Strict TDD: RED observed before each change.
- Status: SPEC (no code changed by this document).

## Problem

1. V01: the contract is implemented (`Engagements.selectJurors`, contracts/modules/Engagements.sol:220) but nothing in `apps/web` calls it (grep `selectJurors` in apps/web: no hit outside ABIs), so a submitted engagement stays PENDING without jurors. Verified.
2. V03: `Engagements.selectAppealJurors` asks `VerifierManager` to select under `APPEAL_SELECTION_BASE + appealId` where the base is `1 << 128` (Engagements.sol:78, :356). `VerifierManager.JurorsSelected(engagementId, ...)` therefore carries a 2^128+n id. The indexer handler does `Number(event.args.engagementId)` (apps/indexer/src/index.ts:1268) and writes it to integer columns (`jurorAssignments.engagementId` ponder.schema.ts:402-410, `jurorSelections.engagementId` :413-421, `fraudReports.engagementId` :427-). `Number(2n**128n)` is not a safe integer and exceeds int4, so the first appeal draw likely halts Ponder. Verified by reading for the code path; the Postgres overflow itself is INFERRED, hence TEST-FIRST (S3).
3. Same pattern, same risk: `Number(event.args.engagementId)` at index.ts:1308 (`FraudReported`), but fraud reports use real engagement ids; guarded anyway.

## Scope

- Manager: permissionless "Draw jury" button on the engagement detail page and the submission tracker, with seed-block readiness, re-arm handling and error reasons.
- Indexer: a safe id decoder for VerifierManager selections; appeal-kind selections never reach engagement-keyed integer columns; the jury endpoint keeps working.

## Non-goals

- A keeper/bot that calls `selectJurors` (later; owner wording "a keeper later").
- Commerce jury UI (removed by the arbitrator redesign, SHI-295). `CommerceDisputes.DisputeJurorsAssigned` handling is SHI-320.
- Appeal panel UI and appeal handlers (`AppealJurorsAssigned`, `AppealVoted`): SHI-309. This issue only makes the indexer not halt.
- Any contract change.

## Specs

- S1. Owner decision S12: "Engagement juries and appeals are implemented (Engagements.sol:220 selectJurors, :336 selectAppealJurors, :370 voteAppeal, :402 resolveExpiredAppeal) and stay." Issue text: "A \"Draw jury\" button after submit (a keeper later) so `selectJurors` actually gets triggered". The engagement detail page shows a "Draw jury" button while the engagement is PENDING and has no jurors.
- S2. Readiness: the button is enabled only when `block.number > jurySeedBlock(engagementId)` (public mapping, Engagements.sol:68; contract reverts "Seed block not reached" otherwise, :228-229). Before that it is disabled with the reason "seed block not reached yet (N blocks left)", N = `jurySeedBlock - currentBlock + 1` (`JUROR_SEED_DELAY = 2` blocks after submit, :81).
- S3. TEST-FIRST (audit V03, owner: "a test decides whether it is a bug"). An indexer unit test feeds a `VerifierManager:JurorsSelected` event with `engagementId = 2n**128n + 5n` through the handler/projection and asserts (a) no throw, (b) no integer column receives a value that is not `Number.isSafeInteger` and <= 2_147_483_647, (c) no engagement-keyed row is created for the appeal id. Observe RED first. The same test also asserts a normal id (7) still projects exactly as today.
- S4. Safe id decoding: one helper `decodeSelectionId(id: bigint): {kind:"engagement", engagementId:number} | {kind:"appeal", appealId:number}` (appeal when `id >= 2n**128n`, `appealId = Number(id - 2n**128n)`, throws never; ids above `Number.MAX_SAFE_INTEGER` after subtraction are dropped with a structured warning, not stored). Used by every VerifierManager handler that reads `engagementId` (`JurorsSelected` :1264, `FraudReported` :1303).
- S5. Appeal-kind selections: SHI-299 records nothing in `juror_assignments` or `juror_selections` for them (they are projected by SHI-309 via `AppealJurorsAssigned`, which carries the small `appealId`). The handler returns early with a debug log. Rationale: avoids a second source of truth for appeal panels.
- S6. After submitting `selectJurors` the Manager simulates first (existing pattern: `publicClient.simulateContract` in engagement-lifecycle.tsx:~158). Outcomes: `JurorsAssigned` in the receipt -> "Jury drawn" and invalidate `engagement-jury`/`engagement` queries (polling like engagement-resolve-expired.tsx); only `JurySeedCommitted` in the receipt (seed older than 256 blocks, contract re-arms, Engagements.sol:231-236) -> "The seed expired; the draw was re-armed. Try again after block X"; revert "Insufficient jurors selected" -> reason shown ("not enough eligible verifiers: add verifiers first", link to /verifiers).
- S7. Visibility rules: the button is hidden once `getEngagement` shows jurors or the status is not PENDING; any connected wallet may press it (permissionless, no AccessManager check, no proposal path: it is not an admin write, so SHI-301's `useWriteSurface` does not apply).
- S8. Indexer compatibility: no event added/removed; `pnpm --filter @shift/indexer run check:events` and `check:compat` stay green; the `/communities/:communityId/engagements/:engagementId/jury` endpoint (index.ts:528) still returns the same shape.

## Tasks

- T1 (S3, S4). Write the failing indexer unit test (new `apps/indexer/test/unit/selection-id.test.ts`) and a `decodeSelectionId` unit test. Route: inline. Risk: item 6 avoided by tests (indexer event compatibility).
- T2 (S3-S5, S8). Add `apps/indexer/src/verifiers/selection-id.ts`; make the `VerifierManager:JurorsSelected` and `FraudReported` handlers use it; appeal-kind early return. Route: inline. Risk: item 3 touch (shared handler used by every engagement draw) -> own commit, run `check:events`, `check:compat`. Differential check: replay a normal selection (id 7) and compare rows to the previous handler.
- T3 (S3). If the RED test shows the column is already safe (no bug), keep the helper and tests but record "not a bug" in `## Log`; do not change the schema. If a BigInt-safe column is needed for any case, stop and add an Open Question instead of altering the schema silently.
- T4 (S1, S2, S6, S7). Failing component tests first, then `apps/web/components/engagements/engagement-draw-jury.tsx` (modelled on engagement-resolve-expired.tsx), `apps/web/lib/engagements/draw-jury.ts` (pure: readiness, error mapping), i18n EN/ES in `apps/web/lib/i18n-engagements-ui.ts`. Mount in engagement-detail.tsx and engagement-submission-tracker.tsx. Route: inline. Risk: none (read plus a permissionless write; no authority logic). **Status: web DONE 2026-12-14 (branch feat/manager-gap-fix)**
- T5 (S2). Chain reads: `jurySeedBlock` via `useReadContract` plus `useBlockNumber`; extend `useEngagementChainState`'s ABI use only if `getEngagement` lacks jurors (verify in `lib/engagements/chain-state.ts`). **Status: web DONE 2026-12-14: `useJurySeedState` added to `useEngagementChainState.ts` (jurySeedBlock + useBlockNumber); `getEngagement` already exposes jurors**
- T6. QA section for the Linear issue (copy of the QA below) and update the runbook step 2.3.3 only through SHI-327 (do not edit docs/EN here). **Status: web DONE 2026-12-14 (QA text below); runbook step 2.3.3 left to SHI-327**

Edit surfaces (declared): `apps/indexer/src/verifiers/selection-id.ts` (new), `apps/indexer/src/index.ts` (only the two handlers named above), `apps/indexer/test/unit/selection-id.test.ts` (new), `apps/web/components/engagements/engagement-draw-jury*.tsx` (new), `apps/web/lib/engagements/draw-jury*.ts` (new), `apps/web/components/engagements/engagement-detail.tsx`, `engagement-submission-tracker.tsx`, `apps/web/lib/i18n-engagements-ui.ts`. Not touched: `ponder.schema.ts`, contracts, ABIs.
Dependencies: none on contract issues. Blocks SHI-309 (T2 must merge first) and SHI-302.

## Checks

- `pnpm --filter @shift/indexer run test:unit`
- `pnpm --filter @shift/indexer run check:events` and `pnpm --filter @shift/indexer run check:compat`
- `pnpm --filter @shift/web test:unit`
- QA (Base Sepolia): submit an engagement, wait 3 blocks, press Draw jury, jurors vote, resolve; appeal draw does not halt the indexer.

## Open questions

- None blocking. Defaults: no keeper; the Postgres overflow is confirmed or refuted by the T1 test result (if the test already passes, record "not a bug").

## Log

- L1 (2026-12-14, owner request via triage): "Engagement jury only. A \"Draw jury\" button after submit (a keeper later) so `selectJurors` actually gets triggered ... The indexer must store 2^128-range ids safely ... Test first (indexer unit test with a 2^128+n id); ship before any appeal draw." Owner decision S12 and audit V01/V03 as quoted above.
- L2 (2026-12-14): spec written from code on `ia/develop` e5c01ca (verified: Engagements.sol:68,78,220,336,356; index.ts:1264-1300; ponder.schema.ts:402-440; inferred: Postgres int4 overflow).
- L3 (2026-12-14, web session, branch feat/manager-gap-fix): T4/T5/T6 web landed, indexer T1-T3 untouched (other session).
  - Files: `lib/engagements/draw-jury.ts` (blocksUntilSeed, evaluateDrawReadiness, classifyDrawReceipt, formatDrawJuryError), `components/engagements/engagement-draw-jury.tsx` (mounted in `engagement-detail.tsx` and `engagement-submission-tracker.tsx`), hook `useJurySeedState` in `hooks/useEngagementChainState.ts`, strings `drawJury` EN/ES in `lib/i18n-engagements-ui.ts`.
  - Decisions: visibility = indexed status PENDING and no indexed jurors and chain read PENDING/unresolved/no jurors (chain unreadable => hidden, same as resolve-expired). Disabled states always show a text reason (blocks left, reading seed, connect wallet). Receipt classified with viem `parseEventLogs` (JurorsAssigned => "Jury drawn" + invalidate `["engagement"]`/`["engagement-jury"]` and poll the `Engagement` query until jurors are projected; only JurySeedCommitted => "re-armed, try again after block X" with X = event seedBlock; "Insufficient jurors selected" => reason + link to `/communities/:id/verifiers`). Simulate before write; no gas override; no `useWriteSurface` (permissionless).
  - RED: `tests/unit/lib/engagements/draw-jury.test.ts` and `components/engagements/engagement-draw-jury.test.tsx` failed first on the missing modules (import resolution), then GREEN (11 + 17 tests); placement tests `engagement-draw-jury-placement.test.tsx` (5). Existing mocks of `useEngagementChainState` in detail/chain-fallback/placement tests got the two new hook exports.
  - QA (Base Sepolia, for the Linear issue): submit an engagement, wait 3 blocks (button shows "Seed block not reached yet (N blocks left)" until then), press "Draw jury", see "Jury drawn" and the panel table fill; jurors vote; resolve. With fewer eligible verifiers than `jurorsMin` the button explains "Not enough eligible verifiers: add verifiers first." and links to /verifiers. Runbook step 2.3.3 stays with SHI-327.
