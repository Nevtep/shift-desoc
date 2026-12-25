# SHI-302 Cumulative verifier reputation: accuracy against the final outcome (independent from engagement reputation)

- Objective: the indexer computes, per community and verifier, votes cast, matches with the final outcome and an accuracy ratio; the Manager shows it.
- Linear: SHI-302 (I28; finding V04 reputation part; decision S13/D3). Branch: `feat/SHI-302/verifier-accuracy` from `ia/develop`, after SHI-299 and SHI-309.
- Delivery strategy: `ask-on-risk`; indexer first (T1-T4), UI after (T5-T6).
- Test runner: `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/web test:unit`. Strict TDD.
- Status: SPEC (no code changed by this document).

## Problem

- No verifier reputation exists. The roster projection (`verifiers`, `verifier_events`; apps/indexer/src/verifiers/roster.ts, projection.ts) tracks power and bans, not outcomes. Votes are already stored per juror: `juror_assignments.decision` APPROVE/REJECT/NO_VOTE (ponder.schema.ts:402-411, written at index.ts:1475-1486 and :1462-1473) and the engagement's final status in `engagements.status` (updated by `EngagementResolved`, index.ts:1488). Appeal votes become available with SHI-309 (`appeal_jurors`). Verified.
- Owner S13: reputation is independent of engagement-worker reputation (WORK points, SHI-279, `odd/tasks/shi-279-engagement-reputation.md`): "no row may link the two".

## Scope

Indexer projection `verifier_reputation` plus endpoints; Manager display on the verifier detail and roster.

## Non-goals

- Rewards for verifying (I27, valuable action) and sanctions/bans (I29): other issues. Staking/bonding is forbidden (AGENTS.md).
- Any protocol/contract change; the token is never a reward.
- Reading or writing WORK points, `engagement_sbts` points, or SHI-279 tables.
- Cross-community aggregation: SHI-325 (consumes this issue).
- VerifierPowerToken/VerifierManager use for other juries: this applies to engagement verification only.

## Specs

- S1. Owner decision S13: "(2) cumulative verifier reputation = accuracy vs the final outcome (I28)". Issue: "accuracy of a verifier's votes against the final engagement outcome, computed by the indexer from existing events and shown in the Manager. Independent from engagement-worker reputation ... no row or code may link the two."
- S2. Definitions (authoritative): a vote is an APPROVE/REJECT decision on an engagement panel (`juror_assignments`) or on an appeal panel (`appeal_jurors`, SHI-309). `NO_VOTE` is not a vote: counted in `missed` only, excluded from accuracy. Final outcome of an engagement = its last resolved status: APPROVED or REJECTED; an appealed engagement's final outcome is the appeal result (approved appeal -> APPROVED, expired or rejected appeal -> REJECTED). A vote matches when `approve == (final == APPROVED)`. `accuracy = matches / votes` (null when `votes = 0`; stored as basis points integer, 0..10000, to avoid float drift).
- S3. Table `verifier_reputation` (id `communityId:address`; `votes`, `matches`, `missed`, `accuracyBps` nullable, `updatedAt`), cumulative, no decay, per community. Votes on engagements still pending are NOT counted until a final outcome exists (no provisional accuracy).
- S4. Recompute is event-driven and idempotent: on `EngagementResolved` and on `AppealResolved` the handler loads the engagement's panel rows (and appeal rows) and applies the delta once per (engagement, juror) using a marker row `verifier_reputation_votes` (id `communityId:kind:subjectId:juror`, `matched` boolean) so a replay or a second `EngagementResolved` (appeal-approved re-emit, Engagements.sol:439) changes the previous marker instead of double counting: a flipped outcome moves the juror from matched to unmatched and back.
- S5. `Revoked` engagements keep their pre-revocation outcome (APPROVED): revocation is governance sanction of the work, not a jury error. (Default decision, see Open questions.)
- S6. Independence test (TEST-FIRST): a unit test asserts the projection module imports nothing from SHI-279 modules and that no schema column in `verifier_reputation*` references `engagement_sbts`/WORK points; a second test changes the participant's WORK points projection and asserts verifier accuracy is unchanged.
- S7. Endpoints: `GET /communities/:communityId/verifiers/:address` (index.ts:545) gains `reputation: {votes, matches, missed, accuracyBps}` additively; roster endpoint (index.ts:458) items gain the same optional object; new `GET /verifiers/:address/reputation` returns all communities (input for SHI-325).
- S8. Manager shows "votes cast, matches with the final outcome, accuracy %" on the verifier detail and a roster column; "No resolved votes yet" when `votes = 0`; no color-only encoding; EN/ES strings. Copy states plainly that this is vote accuracy against the final outcome, not a reward.
- S9. `check:events` and `check:compat` green (no new events consumed beyond SHI-309's).

## Tasks

- T1 (S2, S4, S5). Failing unit tests for a pure reducer `apps/indexer/src/verifiers/reputation.ts` (cases: approve match, reject match, no-vote, appeal flips outcome, replay idempotent, revoked kept, pending not counted). Route: inline. Risk: item 6 avoided by tests.
- T2 (S3). Schema tables appended to `ponder.schema.ts`; handler wiring after SHI-309's. Inline. Risk: item 3 (indexer schema/event compatibility) = high: own commit, `check:events`, `check:compat`.
- T3 (S6). Independence tests.
- T4 (S7). Endpoint additions with tests.
- T5 (S8). Failing component tests, then `apps/web/components/verifiers/verifier-reputation.tsx` and roster column; hook in `apps/web/hooks/useVerifiers.ts`; i18n. **Status: web DONE 2026-12-14 (branch feat/manager-gap-fix)**
- T6. QA text for Linear and hand-off note to SHI-325 (response shape of `/verifiers/:address/reputation`).

Edit surfaces (declared): `apps/indexer/src/verifiers/reputation.ts` (new), `apps/indexer/ponder.schema.ts` (append-only), `apps/indexer/src/index.ts` (two handler hooks and endpoint additions only), `apps/indexer/test/unit/verifier-reputation*.test.ts` (new), `apps/web/components/verifiers/*` (new files plus roster), `apps/web/hooks/useVerifiers.ts`, `apps/web/lib/i18n*`. Must not touch SHI-279 files (`apps/indexer/src/engagements/*reputation*`, `odd/tasks/shi-279-*`).
Dependencies: SHI-299 (id safety), SHI-309 (appeal vote rows). No contract dependency.

## Checks

- `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`
- `pnpm --filter @shift/web test:unit`
- QA: after engagements (including one appealed) resolve, each verifier shows votes, matches and accuracy; changing SHI-279 reputation leaves it unchanged.

## Open questions

- Revoked engagements (S5): default = outcome stays APPROVED for accuracy. Alternative (count revoked as a miss) would punish jurors for later governance decisions; proceed with the default unless the owner objects.

## Log

- L1 (2026-12-14, owner request via triage): "Cumulative verifier reputation = accuracy of a verifier's votes against the final engagement outcome, computed by the indexer from existing events and shown in the Manager. Independent from engagement-worker reputation (WORK points, SHI-279): no row or code may link the two. Feeds the cross-community profile view. Not a protocol change."
- L2 (2026-12-14): grounded in ponder.schema.ts:402-411, index.ts:1462-1517,1518-1565, Engagements.sol:430-442 (verified). S2/S4 formulas are design (inferred from the owner definition).
- L3 (2026-12-14, web session, branch feat/manager-gap-fix): T5 web landed; indexer T1-T4 are the other session's.
  - Files: `components/verifiers/verifier-reputation.tsx` (detail block), roster "Accuracy" column in `verifier-roster.tsx`, `lib/verifiers/reputation.ts` (parse + `formatAccuracy`), types on `VerifierRosterItem.reputation` / `VerifierDetail.reputation` in `lib/verifiers/roster.ts`, strings `verifier` section of new `lib/i18n-reputation.ts` (EN/ES, parity green).
  - ASSUMED shape (S7): verifier detail has top-level `reputation: {votes, matches, missed, accuracyBps|null}`; each roster item carries the same optional `reputation`. A missing/malformed object renders "Reputation is not available from the indexer yet." (never zeros); `votes = 0` renders "No resolved votes yet"; the roster hides the column entirely when no row has the field (older indexer), shows "—" for rows lacking it. Copy states plainly it is vote accuracy against the final outcome, not a reward. Text only, no colour-only encoding.
  - `GET /verifiers/:address/reputation` is consumed by SHI-325 through `GET /wallets/:address/reputation` (per-community `verifier` object), so no extra hook was added to `useVerifiers.ts`.
  - RED/GREEN: `components/verifiers/verifier-reputation.test.tsx` failed first on the missing component/lib, then GREEN (12 tests: parser, block, detail, roster column).
  - QA (Base Sepolia): after engagements (including one appealed) resolve, each verifier detail shows votes cast, "x of y votes matched the final outcome" and accuracy %, the roster shows the Accuracy column; a verifier with only NO_VOTE shows "No resolved votes yet".
