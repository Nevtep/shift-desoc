# SHI-309 Appeal panel UI and indexer handlers for engagement appeals

- Objective: the Manager covers the whole appeal flow (`selectAppealJurors`, `voteAppeal`, `resolveExpiredAppeal`) and the indexer projects `AppealJurorsAssigned` and `AppealVoted`.
- Linear: SHI-309 (I13; finding V02; decisions S12, S13). Branch: `feat/SHI-309/appeal-panel` from `ia/develop`, cut after SHI-299 T2 merged.
- Delivery strategy: `ask-on-risk`; indexer commit (T1-T3) separate from the UI commits (T4-T6).
- Test runner: `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/web test:unit`. Strict TDD.
- Status: SPEC (no code changed by this document).

## Problem

- Contract flow is implemented: `submitAppeal` :311 (participant only, engagement REJECTED, one appeal per engagement via `appealOf`, window `APPEAL_WINDOW`), `selectAppealJurors` :336 (permissionless after the seed block), `voteAppeal` :370 (assigned juror only), `resolveExpiredAppeal` :402 (permissionless after deadline, rejection stands). Events `AppealJurorsAssigned(appealId, engagementId, jurors)` :107 and `AppealVoted(appealId, juror, approve)` :108 exist (contracts/modules/Engagements.sol). Verified.
- Manager: only `submitAppeal` exists (apps/web/components/engagements/engagement-lifecycle.tsx:~160); the appeal list at :94-119 shows reason and status only. Verified.
- Indexer: handlers exist only for `AppealSubmitted` (apps/indexer/src/index.ts:1518) and `AppealResolved` (:1554). `AppealJurorsAssigned` and `AppealVoted` are in the ABI compatibility list (apps/indexer/test/unit/abi-event-compatibility.test.ts:40) but have no handler. `engagement_appeals` (ponder.schema.ts:127-139) has no panel, votes, deadline or seed. Verified.

## Scope

Indexer projection of appeal panel and votes; endpoint exposure; Manager appeal panel: draw, vote (assigned jurors), resolve expired, outcome display.

## Non-goals

- The 2^128 id safety and the engagement jury draw: SHI-299 (this issue is blocked by it).
- Verifier accuracy computation: SHI-302 (this issue only supplies the vote rows it needs; "Feeds I28").
- Commerce appeals: none (the external arbitrator owns appeal rounds, S12).
- Contract changes, keeper, notifications.

## Specs

- S1. Owner decision S12: "Engagement juries and appeals are implemented (Engagements.sol:220 selectJurors, :336 selectAppealJurors, :370 voteAppeal, :402 resolveExpiredAppeal) and stay." QA wording from the issue: "Appeal a resolved engagement, draw appeal jurors, vote, resolve; an expired appeal can be resolved by anyone; the Manager shows panel, votes and outcome."
- S2. Indexer, new table `appeal_jurors` (id `communityId:appealId:juror`; `communityId`, `appealId` integer, `juror` text lowercase, `decision` text null|APPROVE|REJECT|NO_VOTE, `decidedAt` timestamp null) and new columns on `engagement_appeals`: `panelDrawnAt` timestamp null, `panelTxHash` text null, `approvalsCount`/`rejectionsCount` integer default 0. All ids are the small `appealId` from the events; never the 2^128 id (relies on SHI-299 S5).
- S3. `Engagements:AppealJurorsAssigned` upserts one `appeal_jurors` row per juror (decision null) and sets `panelDrawnAt`; `Engagements:AppealVoted` sets the juror's decision and bumps the counters. Both are idempotent (replay safe, `onConflictDoNothing`/set).
- S4. `AppealResolved` (existing handler :1554) is unchanged in behavior; additionally an approved appeal already updates the engagement through the existing `EngagementResolved` handler (the contract re-emits it, Engagements.sol:439); the test pins that the engagement row flips to APPROVED and the appeal row to APPROVED.
- S5. The existing `GET /engagements/:id` (index.ts:301) keeps its shape and gains `appealJurors` (additive, per the SHI-19 convention at :320); new `GET /communities/:communityId/appeals/:appealId` returns appeal + panel + votes. 404 for unknown, 400 for malformed ids (same helpers as the jury endpoint :528).
- S6. Manager, per pending appeal on the engagement detail: (a) no panel yet: "Draw appeal panel" for any wallet, enabled only when `block.number > appeals(appealId).seedBlock` (the public getter exposes `seedBlock`; `getAppeal` does not), disabled otherwise with the blocks left; same re-arm handling as SHI-299 S6 (selectAppealJurors re-arms silently, no event, so the UI detects "no jurors after tx" and says "re-armed"); (b) panel drawn: panel list with each juror's decision and a Vote approve/reject pair visible only to an assigned juror who has not voted, hidden after the deadline; (c) deadline passed with panel drawn and appeal unresolved: "Resolve expired appeal" for any wallet; (d) resolved: outcome banner "Appeal approved: engagement approved" or "Appeal rejected: the rejection stands (final)".
- S7. Deadline source: chain read `getAppeal(appealId).deadline` (not projected: it equals draw time + `verifyWindow`); the UI never shows a deadline from the indexer alone. Simulate before every write (pattern engagement-lifecycle.tsx). Errors mapped to reasons ("not assigned to this panel", "already voted", "deadline passed").
- S8. EN/ES strings for every new label (apps/web/lib/i18n-engagements-ui.ts, parity test stays green). No new write path needs authority (all four calls are open to the right actors), so SHI-301 `useWriteSurface` is not used.
- S9. `check:events` and `check:compat` green; the two new handlers are covered by the signature check.

## Tasks

- T1 (S2, S3, S9). Failing unit tests for the projection functions (new `apps/indexer/src/engagements/appeal-panel.ts`, test beside `engagements-person-filter.test.ts` style) then schema additions in `ponder.schema.ts` and handlers in `index.ts`. Route: inline. Risk: item 3 (indexer event compatibility, schema addition) = high: own commit, run `check:events`, `check:compat`.
- T2 (S4). Test: AppealJurorsAssigned -> AppealVoted x3 -> AppealResolved(Approved) + EngagementResolved leaves engagement APPROVED. Inline. Same commit family as T1.
- T3 (S5). Endpoint extension and new endpoint; contract test via the existing handler test style. Inline. Risk: medium.
- T4 (S6, S7). Failing component tests, then `apps/web/components/engagements/appeal-panel.tsx` (+ `lib/engagements/appeal.ts` helpers already hold `canAppeal` at lib/engagements/appeal.ts:4) and wire it inside `EngagementAppeals`. Route: inline. Risk: medium (UI only). **Status: web DONE 2026-12-14 (branch feat/manager-gap-fix)**
- T5 (S8). i18n EN/ES + parity test. Inline. **Status: web DONE 2026-12-14 (`appealPanel` EN/ES in `lib/i18n-engagements-ui.ts`, parity green)**
- T6. QA section for the Linear issue; hand the vote rows contract to SHI-302 in the `## Log`.

Edit surfaces (declared): `apps/indexer/ponder.schema.ts` (append-only: `appeal_jurors` and the new columns on `engagement_appeals`), `apps/indexer/src/engagements/appeal-panel.ts` (new), `apps/indexer/src/index.ts` (two new handlers and the endpoint extension), `apps/indexer/test/unit/appeal-panel.test.ts` (new), `apps/web/components/engagements/appeal-panel*.tsx` (new), `engagement-lifecycle.tsx`, `apps/web/lib/engagements/appeal.ts`, `apps/web/lib/graphql/queries.ts` only if the engagement query needs `appealJurors`, `apps/web/lib/i18n-engagements-ui.ts`. Collision notes: `ponder.schema.ts` and `index.ts` are also edited by SHI-299, SHI-302, SHI-320 and SHI-325: merge order SHI-299 -> SHI-309 -> SHI-302 -> SHI-320 -> SHI-325, each adding distinct tables and handlers.
Dependencies: SHI-299 (blocks). No contract ABI dependency.

## Checks

- `pnpm --filter @shift/indexer run test:unit`
- `pnpm --filter @shift/indexer run check:events` and `check:compat`
- `pnpm --filter @shift/web test:unit`
- QA: appeal a rejected engagement, draw, vote, resolve; let another appeal expire and resolve it from a third wallet.

## Open questions

- None blocking. Default: the appeal deadline is read from the chain (S7); if the owner later wants it projected, add `appealDeadline` from a `getAppeal` read in the handler (extra RPC per draw) as a follow-up.

## Log

- L1 (2026-12-14, owner request via triage): "Manager UI for the appeal flow (`selectAppealJurors`, `voteAppeal`, `resolveExpiredAppeal`) and indexer handlers for `AppealJurorsAssigned`/`AppealVoted`. Today the contract flow exists but neither the Manager nor the indexer covers it." Dependencies: "Blocked by I12 (SHI-299). Feeds I28."
- L2 (2026-12-14): spec grounded in contracts/modules/Engagements.sol:34-48,107-108,311-442 and apps/indexer/src/index.ts:1518-1565 (verified); the `seedBlock` getter exposure is read from the struct layout (inferred: confirm with `cast call` on the public `appeals(uint256)` getter during T4).
- L3 (2026-12-14, web session, branch feat/manager-gap-fix): T4/T5 web landed; indexer T1-T3 are the other session's.
  - Files: `lib/engagements/appeal-panel.ts` (parseAppealDetail, mergeAppealPanel, evaluateAppealPhase, classifyAppealActionError, didDrawAppealPanel), `lib/engagements/chain-state.ts` (`parseChainAppeal`: getAppeal + public `appeals(id).seedBlock`), hook `useAppealChainState` in `hooks/useEngagementChainState.ts`, `components/engagements/appeal-panel.tsx` mounted per appeal inside `EngagementAppeals` (`engagement-lifecycle.tsx`).
  - ABI check: `abis/Engagements.json` has `appeals(uint256)` (outputs ... `seedBlock`, `deadline`), `getAppeal`, `jurySeedBlock`, `selectAppealJurors`, `voteAppeal`, `resolveExpiredAppeal`, event `AppealJurorsAssigned(appealId indexed, engagementId indexed, jurors)`. The public getter does expose `seedBlock` (resolves the L2 "inferred" note).
  - Decisions: deadline and the juror list come only from the chain; the indexer supplies recorded decisions. Re-arm is detected from the receipt (no `AppealJurorsAssigned` for this appeal => "re-armed", try again after block receipt.blockNumber + 2 = JUROR_SEED_DELAY). Vote pair only for a chain-assigned juror whose indexed decision is not APPROVE/REJECT (indexer down => still offered, the simulation rejects a double vote with "already voted"); hidden once the chain deadline passed (then "Resolve expired appeal" for any wallet). Outcome banner prefers the chain outcome when chain `resolved`, else the indexed status. No `useWriteSurface`.
  - ASSUMED indexer shape (SHI-309 S5), to confirm with the indexer session: `GET /communities/:communityId/appeals/:appealId` -> `{ appealId, status, panelDrawnAt|null, approvalsCount|null, rejectionsCount|null, jurors: [{ juror, decision: null|"APPROVE"|"REJECT"|"NO_VOTE", decidedAt|null }] }`. The parser also accepts the juror array under `appealJurors` (the key used on `GET /engagements/:id`). Missing fields stay absent (no zero counts). Any non-2xx => "could not be read from the indexer" note and chain panel shown with "Not recorded".
  - RED/GREEN: `tests/unit/lib/engagements/appeal-panel.test.ts` and `components/engagements/appeal-panel.test.tsx` failed first on missing modules, then GREEN (22 + 21 tests); placement test shows "Draw appeal panel" inside a pending appeal on the detail page.
  - Vote rows contract for SHI-302 (T6 hand-off): the web only reads `jurors[].decision` from the endpoint above; SHI-302's `appeal_jurors` rows must keep `decision` in {null, APPROVE, REJECT, NO_VOTE}.
  - QA (Base Sepolia): appeal a rejected engagement; "Draw appeal panel" is disabled with the blocks left until block.number > seedBlock; draw, assigned jurors vote approve/reject (panel table updates), a non-juror sees no vote buttons; let another appeal pass its chain deadline and press "Resolve expired appeal" from a third wallet; the banner reads "Appeal approved: engagement approved" or "Appeal rejected: the rejection stands (final)".
