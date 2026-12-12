# SHI-131 Appeal resolution
Branch feat/SHI-131/appeal-resolution. Runner: forge test. Delivery: ask-on-risk.

## Specs
- S1 Participant-only, one appeal per Rejected engagement, within APPEAL_WINDOW (7d) of resolution.
- S2 Fresh panel via seed block (SHI-190 pattern), excluding participant and original jurors (new `VerifierManager.selectJurorsExcluding`); panel size and quorum from the action type (no module-local config).
- S3 `voteAppeal`, `resolveExpiredAppeal`; `AppealResolved` on both outcomes; double resolution reverts.
- S4 Win: engagement Rejected -> Approved with normal approval effects (shared `_applyApprovalEffects`), plus `EngagementResolved(Approved)`; loss is final.
- S5 No automatic fraud report for original jurors (decision: evidence is on-chain; governance reviews).
- S6 Indexer: existing AppealSubmitted/AppealResolved/EngagementResolved handlers cover state; new events exposed in ABI. Manager UI: covered by the Phase 3 Manager session.

## Tasks
- T1 (S1-S5) contracts + 8 tests. Inline. Done.
- T2 docs EN/ES, ABIs, compat test, deploy-lib selector. Done.
- Wizard (coordinator): add `selectJurorsExcluding(uint256,uint256,uint256,bool,address[])` to the VERIFIER_MANAGER_CALLER_ROLE signature list in factory-step-executor.ts and access-inspection.ts.

## Log
- L1 2026-12-12 Source: Linear SHI-131.
- L2 Risk: item 1/3/4 (verification invariants, new VerifierManager selector, outcome mutation of resolved engagements).
