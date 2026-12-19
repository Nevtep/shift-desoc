# SHI-342: cover contract failure paths and enforce the coverage gate everywhere

Objective: every guard that matters has a test that fails when the guard is removed, and `pnpm cov:gate` enforces it on every contract.
Branch: `imp/SHI-342/contract-guard-coverage` from `ia/develop`. Delivery: work-unit commits, one PR. Test runners: `forge test --match-path <file>`, `pnpm forge:test`, `pnpm cov:gate`, `pnpm cov:gate:test`.
Source of truth: Linear SHI-342. Builds on SHI-340.

## Specs

- S1 Failure-path tests for contracts that hold or move money.
- S2 Failure-path tests for work, role and verifier contracts.
- S3 Tests for untested branches that are not reverts.
- S4 Failure-path tests for factories, bootstrap and token contracts.
- S5 `pnpm cov:gate` fails when any contract is below the line minimum or the branch minimum.
- S6 `test/RevenueRouter.t.sol.backup` is deleted.
- S7 Each test asserts the specific error with its arguments, or the observable result.
- S8 Nothing under `contracts/` changes. A bug found while testing is reported, not fixed here.
- S9 Branches left uncovered are listed with the reason.

Checks: `pnpm forge:test`, `pnpm cov:gate`, `pnpm cov:gate:test`, `git diff origin/ia/develop -- contracts` empty.

## Tasks

| ID | Specs | Work | Route | Status |
|---|---|---|---|---|
| T1 | S6 | Delete the leftover file | inline | done |
| T2 | S1 S3 S7 | RevenueRouter, CohortRegistry, InvestmentCohortManager, InvestorApproval | inline | in progress |
| T3 | S1 S3 S7 | Commerce, treasury and policy contracts | delegated (parallel unit) | in progress |
| T4 | S2 S3 S7 | Work, role and membership contracts | delegated (parallel unit) | in progress |
| T5 | S2 S3 S4 S7 | Verifier contracts, factories, bootstrap, tokens | delegated (parallel unit) | in progress |
| T6 | S5 | Gate every contract on lines and branches | inline | pending |
| T7 | S8 S9 | Full suite, measured coverage, uncovered list | inline | pending |

## Uncovered on purpose

## Log

- L1 (2026-12-19, owner): "I merged the PR, can you look into enhancing coverage for all contracts? why is revenue router at 34%?" Then, on the proposed order: "yes write the tests and fix that .backup file, it was probably a left over of some change and shouldn't have been commited to git"
- L2 Baseline at 3d0a9c22: 95.76% lines, 68.75% branches (869/1264). 395 uncovered branches, about 84% of them reverts.
