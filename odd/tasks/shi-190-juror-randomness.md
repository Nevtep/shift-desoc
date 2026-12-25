# SHI-190 Juror selection randomness (commit to a future block)

> Superseded (2026-12-19): juries are drawn with a Chainlink VRF number through JuryRandomness, not from a future block hash, and there is no selectJurors, see odd/tasks/shi-348-jury-randomness.md

Branch fix/SHI-190/juror-randomness. Runner: forge test. Delivery: ask-on-risk.

## Specs
- S1 `submit` must not draw the jury: it stores `jurySeedBlock = block.number + JUROR_SEED_DELAY` and emits `JurySeedCommitted(engagementId, seedBlock)`.
- S2 `selectJurors(engagementId)` is permissionless, one-shot, reverts until `block.number > jurySeedBlock`, seeds the draw with `blockhash(jurySeedBlock)`, excludes the participant and restarts `verifyDeadline`.
- S3 The draw cannot depend on caller, call timing or current-block data (`VerifierManager._deriveEntropySeed` no longer mixes prevrandao/blockhash/msg.sender).
- S4 If the seed block hash expired (>256 blocks) the call re-arms the commitment instead of drawing.
- S5 Docs EN/ES + SECURITY_AUDIT M-1 status; decision recorded: commit-on-future-block over VRF (no external dependency/cost on Base; residual trust = L2 sequencer).

## Tasks
- T1 (S1-S4) Engagements.selectJurors + VerifierManager seed + tests. Inline. Done.
- T2 (S5) Docs, ABIs. Done. Indexer: JurorsAssigned handler unchanged (still emitted at selection); `JurySeedCommitted` is informational.
- Wizard/bootstrap: no wiring change (Engagements keeps VERIFIER_MANAGER_CALLER_ROLE). Frontends must call `selectJurors` after `submit` (SHI-133 will add keeper/timeout handling).

## Log
- L1 2026-12-12 Source: Linear SHI-190 "A participant cannot predict or retry their way into a convenient jury."
- L2 Risk: item 3/4 (Engagements submit flow changes: jurors are no longer assigned in submit; consumers must call selectJurors).
