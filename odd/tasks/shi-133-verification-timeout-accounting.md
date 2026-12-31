# SHI-133 Verification timeout and non-participation accounting
Branch imp/SHI-133/verification-timeout-accounting (stacked on SHI-131 branch: same file). Runner: forge test.

## Specs
- S1 Non-participation = assigned juror with no vote at expiry; recorded on `resolveExpired` only (count + `JurorsNonParticipation`), visibility only, no automatic penalty.
- S2 Partial approvals at expiry do not change the outcome (Rejected; appealable).
- S3 Remove dead `assignJurors` (no caller; panel < jurorsMin would underflow `verify`).
- S4 Indexer marks silent jurors `NO_VOTE`; Manager shows it (Phase 3 Manager session).

## Tasks
- T1-T3 contract + tests (3 new, 1 removed: the injected-juror test relied on assignJurors). Done.

## Log
- L1 2026-12-12 Source: Linear SHI-133. Risk: item 3/4 (removed external function; verifier accounting).
