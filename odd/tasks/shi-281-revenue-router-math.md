# SHI-281 RevenueRouter math: tests first, then fix (I05)

Objective: prove with Foundry tests whether the RevenueRouter cohort/position math and `withdrawTreasury` are broken (ECO-04/05/06, ECO-20, ECO-23 verification part, N-08), then fix only what the tests prove.
Branch: `fix/SHI-281/revenue-router-math` from `ia/develop`. Delivery strategy: ask-on-risk, high-risk units get their own ~400-line commit slice. Test runner: `forge test` (`pnpm forge:test`).
Status: IMPLEMENTED on branch `claude/a2-revenue-investors-a9137d` (see Log L7+). Implementation order: **I05 (this) -> I06 -> I07**; I09 and I30 sit after I06 (see their docs).

## Objective

The RevenueRouter must be a pull-based, solvent splitter: nobody is overpaid, no funds are stranded beyond a documented dust bound, shares are pro rata by weight, a late participant earns only revenue routed after it joined, and the treasury withdrawal can never touch worker or investor entitlements. It is the replacement for the Whitepaper CommunityVault (S19), so the "guarantee must hold".

## Problem (verified vs inferred)

The audit findings were INFERRED, not tested. This document records what reading the code on `origin/ia/develop` (e5c01ca) shows; **a Foundry test decides each one** and a finding that the test does not reproduce gets no fix.

| ID | Reading (file:line) | Status |
|---|---|---|
| ECO-06 positions | `registerPosition` (RevenueRouter.sol:104-117) never writes `positionIndexPaid[tokenId][token]`; `claimPosition` pays `points * (_positionsIndex[token] - positionIndexPaid)` (:264-268), so a position registered after a sale claims the whole history since index 0. | VERIFIED BY READING; test proves it |
| N-08 / ECO-06 knock-on | The router holds all tokens in one balance; a late position's claim (previous row) is paid from the commingled balance, i.e. from treasury and investor entitlements. `withdrawTreasury` itself is capped by `_treasuryAccrual` (:306-310) but the cap is meaningless if the balance is already short. | INFERRED, test decides |
| extra: unregistered positions | `claimPosition` never checks `positionRegistered` and reads live `data.points` (:258-268). A never-registered or unregistered POSITION SBT can claim, and after `unregisterPosition` it keeps earning index growth that was divided over a smaller `_activePositionPoints` (overpay). | VERIFIED BY READING; test proves it |
| ECO-04 divisor vs claim weight | `_distributeToCohorts` uses `weight = unrecovered * priorityWeight` (CohortRegistry.sol:254-259) both to split the pool across cohorts and as the index divisor (RevenueRouter.sol:216-220). `claimInvestment` multiplies the index delta by `getInvestmentAmountByToken` (:286-292), i.e. the invested amount. Sum of claims = `cohortPayment * investedTotal / (unrecovered * priorityWeight)`. It equals `cohortPayment` only when `investedTotal == unrecovered * priorityWeight`. | VERIFIED BY ARITHMETIC; test confirms. Example: invested 100, target 150%, priority 1 => 1/3 of every payment is stranded; after a partial recovery unrecovered < invested => claims exceed the payment (overpay). |
| ECO-04 overshoot | `cohortPayment = pool * weight / totalWeight` is not capped at the cohort's unrecovered amount (:216); a single cohort receives the whole pool even if far above its remaining target (`markRecovered` just flips `active` once target is passed, CohortRegistry.sol:156-164). With priorityWeight > 1 a cohort can exceed its target next to others. | VERIFIED BY READING; test proves it |
| ECO-05 pro rata by amount | Within one cohort the claim is proportional to `investmentByToken`, which is correct as a ratio; the defect is only the divisor (row above). | test decides |
| late investor in a cohort | `addInvestment` (CohortRegistry.sol:120-144) neither snapshots `cohortIndexPaid` nor closes the cohort; `cohortIndexPaid[tokenId][token]` defaults to 0, so an investor entering after revenue claims the cohort history. Raising `investedTotal` also raises the cohort target (:159) while `recoveredTotal` already includes payments the newcomer never earned. | VERIFIED BY READING; test proves it |
| existing tests hide it | `test/RevenueRouterCohort.t.sol` uses `CohortRegistryMock2` with hand-set weights (:71) and never the real `CohortRegistry`, so the divisor mismatch cannot show. | VERIFIED |
| rounding dust | `amount * 1e18 / totalPoints` and `cohortPayment * 1e18 / weight` truncate; dust stays in the router and belongs to nobody. | INFERRED, fuzz measures it |
| double event | `withdrawTreasury` emits `TreasuryAllocated` again (:312) so Manager revenue totals double count (ECO-21 bug, indexer part in I17). | VERIFIED BY READING |

## Scope

- New Foundry tests (unit, fuzz, invariant) against the REAL `CohortRegistry`, `ValuableActionSBT` and `ParamController` (not the mocks) plus the existing mock pattern for speed where only router math matters.
- Fixes limited to what the tests prove: `RevenueRouter.sol` and `CohortRegistry.sol` (C2 files).
- Optional small event fix for `withdrawTreasury` (see open question OQ2).

## Non-goals

- Investor entry, deposits and weight scale (SHI-289), `cohortTag` routing and the priority-scheme wiring (SHI-292), TreasuryAdapter (SHI-294), staged release (SHI-293).
- The Marketplace payout call and the community-token payment (A1 session: I01/I03). This spec only documents the seams it assumes.
- Pause switches (I25), indexer handlers (I17).

## Specs

Owner decisions carried (register, `odd/audits/2026-12-gap-audit-triage.md`), quoted verbatim:

- S1: "Every sale goes entirely to the RevenueRouter waterfall (workers by position points = salaries, treasury for operations, investors by cohort)."
- S3: "the investor recovers capital from the revenue waterfall as sales happen".
- S19: "a TEST-FIRST item confirms `withdrawTreasury` cannot touch worker or investor entitlements (N-08)" and "CommunityVault ... is replaced by the RevenueRouter pull-based worker pool (`claimPosition`, RevenueRouter.sol:256)".

Requirements (every one is a test; `[decides]` = the test decides whether code changes):

- **S1 (late position) [decides]**: a position registered after a sale claims 0 of that sale and only revenue routed after registration. Acceptance: A registered, route 1000, B registered, `getClaimablePosition(B) == 0`, route 1000 again, B gets `points_B/(points_A+points_B)` of the second routing only.
- **S2 (claim requires registration) [decides]**: `claimPosition` reverts or pays 0 for a POSITION SBT that is not currently registered after settling what was earned while registered. Revenue routed while unregistered is never claimable by it. Position points used for payment equal the points registered (`positionPoints[tokenId]`), not live SBT data.
- **S3 (unregister settles) [decides]**: `unregisterPosition` freezes the accrued amount (owed stays claimable, nothing more accrues); re-registering snapshots the current index again.
- **S4 (cohort divisor equals claim weight) [decides]**: for any cohort, sum over tokens of `claimable` after a routing equals that cohort's payment within the dust bound. Fixed form: the index divisor is the cohort `investedTotal` (the sum of claim weights), the cross-cohort split keeps using the cohort weight. Scenarios: priorityWeight 1/2/10; invested 100 with target 150%; after a partial recovery; two cohorts with different invested/target/priority.
- **S5 (pro rata by weight) [decides]**: two investors in one cohort with amounts 100 and 300 split any payment 25/75 within 1 wei per investor, in either issuance order.
- **S6 (no payment above the target) [decides]**: a cohort never receives more than its `getUnrecoveredAmount`; the excess goes to the spillover pool (existing `spilloverTarget` policy) and `recoveredTotal` never exceeds `investedTotal * targetRoiBps / 10000`.
- **S7 (late investor)**: a cohort accepts new investment only while `recoveredTotal == 0`; after the first recovery `addInvestment` reverts with `InvalidInput("Cohort closed to new investment")`. Rationale: cohort-level target and index cannot treat a newcomer fairly after payments started; with this rule `cohortIndexPaid` snapshots are always 0. (Default decision, OQ1.)
- **S8 (conservation, fuzz)**: for any amount and any policy (treasury bps, positions bps, spillover 0/1/2, 0-3 cohorts, 0-3 positions): `treasuryAllocated + positionsAllocated + cohortDistributed + remainder == amount`; no negative remainder; `routeRevenue` never reverts for arithmetic reasons given `minTreasuryBps + minPositionsBps <= 10000`.
- **S9 (solvency invariant)**: after any sequence of `routeRevenue`, `registerPosition`, `unregisterPosition`, claims and `withdrawTreasury`: `token.balanceOf(router) >= treasuryAccrual + sum(claimablePosition) + sum(claimableInvestment)`; and `balance - (that sum) <= dustBound` where `dustBound = number of routings * (number of positions + number of cohort tokens)` wei (stated in the test; any larger leak fails).
- **S10 (withdrawTreasury isolation, N-08) [decides]**: the treasury can withdraw at most `treasuryAccrual(token)`; after withdrawing the maximum, every worker and investor can still claim their full claimable amount; a withdrawal above the accrual reverts `InsufficientBalance`; interleaving claims and withdrawals in a fuzz sequence never makes a claim revert for lack of balance. Also: `withdrawTreasury` cannot be called by anyone but the configured treasury.
- **S11 (claims are idempotent)**: a second claim in a row pays 0 and does not change balances.
- **S12 (event integrity, optional OQ2)**: `withdrawTreasury` emits a distinct `TreasuryWithdrawn(communityId, token, amount, to)` and not `TreasuryAllocated`; `routeRevenue` events are unchanged.

## Tasks

Strict TDD: each task starts with the RED test, then the fix, then GREEN. Route: inline (small contiguous change set of two contracts; no Writer-trigger reason). Verifier: independent, because the Risk line names item 1.

- [x] **T1 (S1, S2, S3, S11)** RED `test/RevenueRouterPositions.t.sol` unit + fuzz: late position, unregistered/never-registered claim, post-unregister accrual, double claim. Run first; record in `## Log` which tests failed (that is the proof of ECO-06 and of the extra finding). Then fix: `address[] _tokenList` (bounded, pushed in `setSupportedToken` the first time), snapshot `positionIndexPaid` for every listed token in `registerPosition`, `claimPosition` requires `positionRegistered` (or owed > 0), pay with `positionPoints`, `unregisterPosition` settles into `positionOwed[tokenId][token]`. Files: `contracts/modules/RevenueRouter.sol`, tests. Risk: item 1 (money). Own commit slice.
- [x] **T2 (S4, S5, S6, S7, S8)** RED `test/RevenueRouterCohortMath.t.sol` against the real `CohortRegistry` + fuzz of the conservation law. Then fix: divisor = `cohortRegistry.getCohort(id).investedTotal`; cap each `cohortPayment` at `getUnrecoveredAmount`, leftover to the spillover pool; `CohortRegistry.addInvestment` reverts after the first recovery. Files: `RevenueRouter.sol`, `CohortRegistry.sol`, tests. Existing `RevenueRouterCohort.t.sol` mock tests are migrated to the real registry or kept only for pure router wiring. Risk: item 1. Own commit slice.
- [x] **T3 (S9, S10)** RED `test/RevenueRouterInvariants.t.sol` (Foundry invariant handler with actors: distributor, position owners, investors, treasury) + `test/RevenueRouterTreasury.t.sol` (unit). Written after T1/T2 so the invariants run on the fixed code; if the withdrawal isolation already holds once T1/T2 are green, T3 adds only tests (no production change) and the log says so. Risk: item 1 (test only). Own commit.
- [x] **T4 (S12, optional)** event split, decided in OQ2. Files: `RevenueRouter.sol`, test. Risk: item 3 (event ABI consumed by the indexer; run `check:events`/`check:compat`).
- **T5 close**: update `docs/EN/contracts/RevenueRouter.md` notes only if the owner of I19 has not; otherwise leave docs to I19. Record the review outcome (RDD on/off) as evidence.

Risk: item 1 (money paths, cohort/position math). T4 adds item 3. Independent verifier required; separate-session completeness audit before PR.

## Interface seams assumed (A1 and neighbours)

- RevenueRouter payout call: `routeRevenue(address token, uint256 amount)`, `restricted` to `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (6), pulls `safeTransferFrom(msg.sender, router, amount)` (RevenueRouter.sol:135-143). A1/I03 keeps this signature and removes the Marketplace seller fallback (Marketplace.sol:445-467). SHI-292 adds an overload, not a change.
- Payment token: the router's supported token is the community token (S1/S2). This spec is token-agnostic; tests use a 6-decimal mock and an 18-decimal mock.
- Registration callers keep `registerPosition(uint256)`/`unregisterPosition(uint256)` under `REVENUE_ROUTER_POSITION_MANAGER_ROLE` (7); no new role.
- `CohortRegistry.markRecovered` stays `restricted` to the router's role (`COHORT_REVENUE_ROUTER_ROLE` 1).
- Edit surfaces: `RevenueRouter.sol`, `CohortRegistry.sol` (+ tests). Disjoint from C1 (CommunityToken, Marketplace, CommerceDisputes), C4 (CredentialManager, PositionManager, ParamController) and C7. `InvestmentCohortManager.sol` is untouched here (SHI-289).

## Checks

- `forge test --match-path "test/RevenueRouter*"` while iterating, then `pnpm forge:test`.
- `pnpm forge:cov`, `pnpm cov:gate`.
- Indexer (only if T4): `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`.
- Differential check per ODD: existing `RevenueRouterCohort.t.sol`, `MarketplaceRevenueRouter.t.sol`, `CohortRegistry.t.sol` stay green or are migrated with the reason logged.

## Open questions (defaults let the implementer proceed)

- OQ1: close a cohort to new investment after its first recovery? Default: YES (S7). Alternative (per-token weight checkpoints) is more code and is only needed if SHI-293 adds weight after recovery started; SHI-293 owns that.
- OQ2: add `TreasuryWithdrawn` and stop re-emitting `TreasuryAllocated`? Default: YES (it fixes the double count at the source; I17 updates the indexer handler). If I17 prefers to dedupe in the indexer, drop T4.
- OQ3: dust policy. Default: leave dust in the router, bounded (S9), no sweep. A sweep into `_treasuryAccrual` is a possible follow-up.

## Log

- L1 (2026-12-14) Request, verbatim from the parent session: "SHI-281 (I05 RevenueRouter cohort/position math: tests first, then fix) ... The audit findings ECO-04/05/06/20 about RevenueRouter cohort math were INFERRED, not tested: SHI-281 must be test-first (a Foundry test decides whether each is a real bug); list the exact scenarios (position registered after a sale, divisor vs claim weight, no overpay, no stranded funds, pro-rata by weight)." and "the RevenueRouter must also be verified: `withdrawTreasury` (RevenueRouter.sol ~:300) cannot touch the worker pool or unclaimed worker/investor entitlements (add a test-first task)."
- L2 Source: Linear SHI-281 (Bug, High, `domain:contracts`, `workflow:needs-spec`), triage section 3 I05.
- L3 Grounding: read `contracts/modules/RevenueRouter.sol`, `CohortRegistry.sol`, `InvestmentCohortManager.sol` and `test/RevenueRouterCohort.t.sol` on `e5c01ca`; nothing executed. Findings marked VERIFIED BY READING/ARITHMETIC are static; no Foundry run has been done yet.
- L4 Decision log (spec author): cohort index divisor = `investedTotal` rather than per-token checkpoints, because S7 closes the cohort to late money; payment capped at unrecovered.
- L5 Implementation order: I05 -> I06 -> I07; I05 merges before I06/I07 (Linear dependency).
- L6 (2026-12-14) Owner correction relayed (surplus model dropped, CommunityToken reserve-only, investor capital goes straight to the Safe, treasury share goes to the Safe as community tokens and is redeemed via `CommunityToken.redeem`). Checked against this spec: the RevenueRouter seams did NOT change. `withdrawTreasury` already works with a Safe as the registered treasury caller (RevenueRouter.sol:300-313) and S10 covers it with community-token mocks; no `depositToTreasury` appears in this document. No spec edit needed besides this note.
- L7 (2026-12-14) Implemented (A2 session). RED observed first, then GREEN:
  - T1 `b073a9c`: `forge test --match-path test/RevenueRouterPositions.t.sol` RED = 4 of 6 failed on the old code (late position claimed history: 3000e18 != 0; never-registered position claimed 1000e18; unregistered kept accruing; fuzz overpay). ECO-06 and the extra unregistered finding are REAL. GREEN 6/6.
  - T2 `b2ea6c7`: `test/RevenueRouterCohortMath.t.sol` (real CohortRegistry, 6-decimal token) RED = 8 of 8 failed (claims 40e6 != 60e6 for invested 100 / target 150%; 27.7e6 after partial recovery; 25.3e6 vs 199.9e6 for two cohorts; cohort received 500e6 against a 100e6 target; late investor accepted). ECO-04 divisor, ECO-04 overshoot, late investor are REAL. ECO-05 (pro rata) was only wrong through the divisor. GREEN 8/8 incl. fuzz conservation (dust <= 8 wei per routing). `RevenueRouterCohort.t.sol` mock gained `getUnrecoveredAmount` (router now reads it) with no assertion changed.
  - T3 `54fd2f7` + `fbc5c62`: `test/RevenueRouterInvariants.t.sol` (256 runs x 500 depth, handler with policy, routings, (un)register, claims, withdrawals, late investment): solvency and dust-bound invariants PASS; `test/RevenueRouterTreasury.t.sol`: N-08 isolation holds with NO production change (max withdrawal leaves all entitlements claimable; over-accrual reverts `InsufficientBalance`; only the treasury can call). N-08 is NOT a bug.
  - T4 `fbc5c62`: `withdrawTreasury` emits new `TreasuryWithdrawn(communityId, token, amount, to)` and no longer `TreasuryAllocated` (RED: `testWithdrawEmitsWithdrawnNotAllocated`).
  - Differential: `RevenueRouterCohort`, `MarketplaceRevenueRouter`, `CohortRegistry`, `InvestmentCohortManager` suites green.
  - Deviations: ECO-20 dust is left in the router (OQ3 default). `_tokenList` is capped at `MAX_LISTED_TOKENS = 16` (revert `InvalidInput("Too many tokens")`). Spillover of capped excess uses the existing policy; capped excess is NOT re-split to other cohorts (SHI-292 does that for tagged sales). T5 docs left to I19.

### Integration wiring needed at freeze

- New event `TreasuryWithdrawn(uint256 indexed communityId, address indexed token, uint256 amount, address indexed to)`: indexer `apps/indexer/src/economy/revenue-handlers.ts` must stop counting `TreasuryAllocated` on withdrawal (it no longer fires) and add a handler for the new event; regenerate ABIs (`pnpm hh:compile`, copy scripts) and run `check:events`/`check:compat`.
- `ICohortRegistry` gained `getUnrecoveredAmount(uint256)` (already on `CohortRegistry`): any other implementer/mock must add it.
- `CohortRegistry.addInvestment` now reverts `InvalidInput("Cohort closed to new investment")` once `recoveredTotal > 0`; Manager must hide the invest action for such cohorts.
- RevenueRouter constructor and roles unchanged.
