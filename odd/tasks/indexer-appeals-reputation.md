# Indexer: appeal selections, appeal panel, verifier and wallet reputation

Branch `fix/indexer-appeals-and-reputation` from `ia/develop`. Test runner: `pnpm --filter @shift/indexer run test:unit`. Strict TDD.
Linear: SHI-299 (indexer part), SHI-309 (indexer part), SHI-302 (indexer part), SHI-325 (indexer part), SHI-242.

## Specs

- S1. "`Engagements.selectAppealJurors` calls selectJurorsExcluding with id (1<<128)+appealId, so `VerifierManager:JurorsSelected` fires for an appeal; the handler does Number(id) and updates a non-existent engagement row, which halts the indexer. Decode the offset (no precision loss) and project appeal jurors."
- S2. "handlers for AppealJurorsAssigned/AppealVoted, appeal_jurors table, GET /communities/:id/appeals/:appealId matching the shape apps/web already consumes". Shapes: `odd/tasks/shi-309-appeal-panel.md` S2-S5 and `apps/web/lib/engagements/appeal-panel.ts`.
- S3. "SHI-302 (verifier accuracy, `reputation` in verifier responses)": `odd/tasks/shi-302-verifier-accuracy-reputation.md` S2-S7.
- S4. "SHI-325 (GET /wallets/:address/reputation)": `odd/tasks/shi-325-cross-community-reputation-profile.md` S2-S4.
- S5. "SHI-242: wrong fallback status for legacy valuable action rows".
- S6. "Sweep for any other handler that would throw on a real event (update of a missing row, missing required column) and fix it."

## Tasks

- T1 (S1, S6) inline.
- T2 (S2) inline.
- T3 (S3) inline.
- T4 (S4) inline.
- T5 (S5) inline.

## Log

- L1 (2026-12-14, delegated request): items S1-S6 as quoted above; one work-unit commit per item, PR against `ia/develop`, no merge.
