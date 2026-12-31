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
| T1 | S6 | Delete the leftover file | inline | done 81b4af5d |
| T2 | S1 S3 S7 | RevenueRouter, CohortRegistry, InvestmentCohortManager, InvestorApproval | inline | done ff86c052 |
| T3 | S1 S3 S7 | Commerce, treasury and policy contracts | delegated (parallel unit) | done 2a7ff9d5 |
| T4 | S2 S3 S7 | Work, role and membership contracts | delegated (parallel unit) | done f54896e0 |
| T5 | S2 S3 S4 S7 | Verifier contracts, factories, bootstrap, tokens | delegated (parallel unit) | done 880f222f |
| T6 | S5 | Gate every contract on lines and branches | inline | done |
| T7 | S8 S9 | Full suite, measured coverage, uncovered list | inline | done |

## Uncovered on purpose

25 of 1272 branches. Line numbers as of 98aba751.

Cannot be reached (an earlier check always stops the call first, or the value cannot occur):

- `CommerceDisputes:492`, `CredentialManager:213`, `PositionManager:200`, `Engagements:346`: an earlier check rejects the same case.
- `Engagements:684`: a panel that fully voted has already resolved.
- `Engagements:894`, `GovernanceLayerFactory:89`: number-to-text helpers never called with 0.
- `DraftsManager:454`: a draft always has a first version.
- `CommunityRegistry:972`: a registered timelock always has code.
- `RevenueRouter:272`: the contract's own comment says it never binds; it protects against an underflow.
- `SafeHandoffHelper:38`: a Safe with one owner has threshold 1.
- `VerifierManager:315`: selected verifiers always have power.
- `VerifierPowerToken1155:251`: an account with a balance is already in the roster.
- "empty init code" in the five layer factories: checked after the constructor arguments are appended, so it never fires (see Findings).

Tested, but `forge coverage` does not credit them: `InvestmentCohortManager:359`, `DraftsManager:605`, `Marketplace:306`, `VerifierElection:200` and `:448` (else side), `ProjectFactory:53` (both sides of a constructor `require`).

## Findings (S8)

Fixed separately and already in `ia/develop`:

- Engagements panels read the action's live `jurorsMin`: raising it mid-vote blocked jurors (SHI-343).
- `HousingManager.createUnit` accepted a cancellation refund above 100%, which blocked every cancellation of that unit (SHI-344).
- `RequestHub._requireCommunityAdmin` was dead code; removed.

Fixed separately in SHI-345:

- The layer factories accepted empty creation code and recorded a module without code.
- `VerifierElection._setVerifierSet` accepted a repeated address and then emitted a total power that did not match the balances.

## Log

- L1 (2026-12-19, owner): "I merged the PR, can you look into enhancing coverage for all contracts? why is revenue router at 34%?" Then, on the proposed order: "yes write the tests and fix that .backup file, it was probably a left over of some change and shouldn't have been commited to git"
- L2 Baseline at 3d0a9c22: 95.76% lines, 68.75% branches (869/1264). 395 uncovered branches, about 84% of them reverts.
- L3 Guard tests pin behavior that already exists, so there is no natural RED. Proof for T2: with every one-line revert guard removed from the three contracts, 36 of 39 tests fail; the other 3 assert returned values. T3-T5: branch hits measured in lcov plus exact error assertions, no mutation run.
- L4 T6 gate tests: 5 of 11 failed against the old gate, then all pass. A flat branch percentage failed `GovernanceLayerFactory` (2 unreachable of 9), so the rule is 95% or at most 2 uncovered.
- L5 Measured: 97.83% lines (4408/4506), 97.94% branches (1237/1263), RevenueRouter 34.69% to 97.96%. `pnpm forge:test`: 1342 passed, 0 failed, 1 skipped (network).
- L6 Native review mode is off in this clone. Risk: none (tests, gate script and docs; `contracts/` unchanged).
- L7 Merged `ia/develop` twice (SHI-329, SHI-343, SHI-344). Measured at 98aba751: 97.95% lines (4452/4545), 98.03% branches (1247/1272), gate passes; `pnpm forge:test`: 1367 passed, 0 failed, 1 skipped (network); `pnpm cov:gate:test`: 12 passed. Only this document and STATUS_REVIEW.md changed after that measurement.
