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

- T1 (S1, S6) inline. Done: 46b105f.
- T2 (S2) inline. Done: fa7eba4.
- T3 (S3) inline. Done: 298802e.
- T4 (S4) inline. Done: d142ae7.
- T5 (S5) inline. Done: e68f07c.
- T6 (S6) inline. Done: cda0fa7 (bigint columns in route responses); schema.graphql regenerated in cc90460.

## Log

- L1 (2026-12-14, delegated request): items S1-S6 as quoted above; one work-unit commit per item, PR against `ia/develop`, no merge.
- L2 (2026-12-14): RED observed before each of T1-T6. Deviations: an appeal-kind `JurorsSelected` projects the appeal panel (the request asks for it; SHI-299 S5 said it records nothing); appeal fraud reports are filed under the appealed engagement; `reputationPoints` stays null until SHI-279.
- L3 (2026-12-14): sweep found no other handler that halts on a real event (all inserts that can repeat have an on-conflict clause or a find guard).
- L4 (2026-12-14): final checks: test:unit 162/162 (26 files), check:events passed for 27 contracts, test:integration 130/130, check:compat passed with placeholder registry env. `tsc --noEmit` keeps 2 errors that the base branch also has (ignoring the missing `@/generated` module noise). Not run: live reindex, independent verification, completeness audit. Risk: item 3 (indexer schema, event projection and API responses). Deploying requires a reindex.
- L5 (2026-12-14, PR 201 review): revocations matched by txHash dropped unrelated SBTs of a batch approval and hid communities whose only work was revoked. Now `EngagementRevocationEffects` records the exact SBT id; reputation and both SBT lists mark that token revoked, and communities and first activity come from all rows. RED observed (4 tests); test:unit 165/165, test:integration 130/130, check:events passed.
