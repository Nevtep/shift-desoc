# SHI-347: count governance voting in seconds, not in blocks

Objective: a vote opens 1 day after the proposal and closes 5 days later on any EVM network, whatever its block time.
Branch: `fix/SHI-347/voting-in-seconds` from `ia/develop`. Delivery: work-unit commits, one PR. Test runners: `forge test --match-path <file>`, `pnpm hh:test`, `pnpm --filter @shift/web test:unit`.
Source of truth: Linear SHI-347. Out of scope: the juror draw, which needs real block numbers.

## Specs

- S1 The token and the Governor return `mode=timestamp`, and `clock()` equals `block.timestamp`.
- S2 A proposal becomes votable 1 day after creation and closes 5 days later, however many blocks pass. Both values are named constants in seconds in one file.
- S3 Votes borrowed and returned within one second are worth zero with the real contracts, including the automatic delegation and the holdings cap.
- S4 Quorum, multiple-choice proposals, queueing and execution still work.
- S5 Verifier elections still use the right voting power.
- S6 The Manager shows when a vote opens and closes, in English and Spanish. It never shows a block number as a date: communities deployed before this change count blocks.
- S7 `ParamController` receives the real voting times, in seconds, from the same source.
- S8 ABIs, deploy bundles and docs (EN and ES) match the contracts. No network-specific value in any contract.

Checks: `pnpm forge:test`, `pnpm hh:test`, `node scripts/copy-web-deploy-artifacts.js --check`, web and indexer unit tests, `check:events`, `git apply --check scripts/coverage-stack-depth.patch`.

## Tasks

| ID | Specs | Work | Route | Status |
|---|---|---|---|---|
| T1 | S1 S2 S3 S4 S5 | Timestamp clock, `GovernanceTiming`, tests on the real contracts | delegated | done |
| T2 | S7 | Deploy scripts and wizard read the times from the deployed Governor | delegated | done |
| T3 | S6 | Voting dates on the proposal page | delegated | done |
| T4 | S8 | ABIs, bundles, docs | delegated | done |

## Decisions

- The scripts and the wizard hold no copy of the two values: they read them from the Governor they just deployed, so they cannot drift. `VOTING_DELAY` and `VOTING_PERIOD` are no longer read from the environment: they never reached the Governor and only made `ParamController` disagree with it.
- With the minimum-votes rule on, applying to an election in the second it was created reverts (OpenZeppelin refuses to read a second that has not ended). Accepted by the issue; documented.
- The Manager shows no dates when the Governor counts blocks, the read fails, or the proposal is unknown or cancelled.

## Log

- L1 (2026-12-20, owner, in the issue): build it before the final redeploy, with code that is easy to deploy on another network.
- L2 RED: 8 of 9 tests in `test/VotingClock.t.sol` failed on the block clock (`mode=blocknumber&from=default != mode=timestamp`, deadline `86401 != 1800086401`). The ninth pins the holdings cap, which already existed. GREEN: 124 tests in the 12 governance and election suites.
- L3 RED: the deploy dry run failed against the previous scripts (`expected 7200n to equal 86400n`); the wizard test expected the Governor's values; the proposal page had no dates.
- L4 `Engagements` in the deploy bundle changes only in its metadata hash: it imports the membership token.
- L5 Full checks: `forge test` 1388 passed, 1 skipped (needs a Base Sepolia fork); `pnpm hh:test` 54 passed; web 2026 passed; indexer 196 passed; `check:events` and the bundle check pass; `tsc` keeps its 23 known errors; the coverage patch applies. The coverage gate was not run here.
- L6 (2026-12-20): `pnpm cov:gate` passed (97.96% of lines, 98.05% of branches). The independent verifier passed every spec with no blocker: 1395 Foundry tests with its own, exact boundaries, votes moved within one second, elections and resumed deploys.
- L7 (2026-12-20): fixed from its notes: labels that still said blocks, and a proposal shown as active before its vote opens. RED: 3 web tests. Left as they are: the dates do not name the time zone, and `scripts/legacy`.
- L8 (2026-12-20): Copilot review of PR #244: two findings, both valid and fixed. An open proposal page kept "Pending" after the vote opened; it now reads again every 30 seconds until then. The optional E2E suites choose blocks or seconds from `CLOCK_MODE`; they were not run.

Risk: item 3 and governance (the clock of the voting token and the Governor, read by other contracts and tools). Needs independent verification.
