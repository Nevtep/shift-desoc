# SHI-151 — Engagement verify form: tell the connected wallet why it cannot vote

Locator: `odd/tasks/shi-151-verify-form-eligibility.md` · Engram (project `shift-desoc`): `odd/shi-151-verify-form-eligibility/tasks`
Linear: SHI-151 (Improvement, `domain:manager`, High). Branch: `feat/SHI-151/verify-form-why-cannot-vote`, cut from `origin/ia/develop` (da79e1f). Runner: vitest (web).
Risk: **none** (UI gating only; the contract stays the authority, no contract change). It reads `getEngagement` and `hasJurorVoted`, both existing views.

## Specs
- **S1** Blocked states checked against the contract, each with its own message: wallet is the participant; wallet is not on the juror panel; wallet already voted (`hasJurorVoted`); engagement not Pending / resolved; `verifyDeadline` passed.
- **S2** If the on-chain read fails, the form says the check could not be done and does not claim the wallet is allowed; while reads are pending it says it is checking.
- **S3** A blocked wallet sees disabled controls, the message, and no write call is made.
- **S4** An allowed juror (assigned, not participant, not voted, pending, before the deadline) keeps enabled controls and `verify(engagementId, approve)` is sent.
- **S5** EN/ES strings (`engagementVerify`).

## Tasks
- **T1 (S1,S2)** `lib/engagements/verify-eligibility.ts` mirroring the guard order of `Engagements.verify`. RED: test failed to load the missing module; GREEN: 9 tests.
- **T2 (S2-S5)** `useVerifyEligibility` hook (`getEngagement` + `hasJurorVoted`), `VerifyEngagementForm` uses it (exported for tests), i18n. RED: `engagement-verify-eligibility.test.tsx` failed (form still gated on the indexer); GREEN: 9 tests. `engagement-detail.test.tsx` now mocks the hook, because the verdict has its own tests.

## Decisions
- The indexed status only short-circuits the already-resolved case (no chain read, reason "no longer pending"); it never grants permission. Everything that can allow a vote comes from the chain.
- Chain read errors and `hasJurorVoted` errors both map to "check could not be done" (`check_failed`), pending reads to "checking".

## Checks
`cd apps/web && npx vitest run components/engagements lib/engagements tests/unit`. Known unrelated failures: `allowlist-generator-determinism` (ts-node missing in the worktree) and tsc errors in the deploy-wizard tests.

## QA: how to test (Base Sepolia)
1. With the wallet that submitted an engagement, open it: controls disabled, message says you cannot verify your own engagement.
2. With a verifier wallet not on the panel: disabled, "not assigned as a juror".
3. With an assigned juror that already voted: disabled, "already voted".
4. With an assigned juror that has not voted: controls enabled and the vote succeeds.

## Log
- L1 (2026-12-12): task from the Manager completion mandate: "SHI-151 engagement verify form explains why wallet cannot vote". Issue text re-read; SHI-128 (participant excluded) and SHI-127 (`hasJurorVoted`) are already on `ia/develop`.
