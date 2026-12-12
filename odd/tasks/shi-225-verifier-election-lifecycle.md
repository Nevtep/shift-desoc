# SHI-225 VerifierElection lifecycle on chain
Branch feat/SHI-225/verifier-election-lifecycle (from ia/develop). Runner: forge test. Risk: item 2/3 (new restricted selector, VPT grant path, constructor change consumed by factory).

## Specs
- S1 `createElection(seats, applyWindow, voteWindow, termDuration, metadataCID)` is `restricted`; takes a membership vote snapshot (`clock()` of the membership token).
- S2 Rules come from ParamController (no shadow config): `ELECTION_MAX_SEATS`, `ELECTION_MIN_WINDOW`, `ELECTION_MIN_CANDIDATE_VOTES` (0 = disabled).
- S3 `applyAsCandidate(electionId, platformCID)` (name `apply` is a reserved Solidity word): inside the application window, once per address, non-banned, min snapshot votes.
- S4 `vote(electionId, candidate)`: after applications close, until `voteEnd`; one vote per voter; weight = `getPastVotes(voter, snapshot)`.
- S5 `finalize(electionId)`: anyone, after `voteEnd`; top `seats` by tally (ties: earlier applicant), banned excluded, zero-vote excluded; winners get 1 VPT through the existing `setVerifierSet` effect (shared internal `_setVerifierSet`); no winners leaves the roster untouched.
- S6 Docs EN/ES; ABIs; constructor now takes `(manager, vpt, communityId, paramController, communityRegistry)`; membership token resolved from the registry at call time.

## Tasks
- T1 tests (13, test/VerifierElectionLifecycle.t.sol), T2 contract, T3 factory args + hardhat deploy lib + ABIs, T4 docs.

## Log
- L1 2026-12-12 Source: Linear SHI-225 (coordinator: implement on chain). `finalize` replaces the full roster (setVerifierSet semantics): an election is a term refresh.
