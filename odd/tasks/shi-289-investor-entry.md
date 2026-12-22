# SHI-289 Investor entry: USDC straight to the treasury Safe plus investment SBT with weight (I06)

> Superseded (2026-12-18): money goes into an escrowed round in InvestmentCohortManager and reaches the treasury at close or on milestone release, and investors can withdraw if the round fails, see odd/tasks/shi-333-investor-revenue-share.md

Objective: let an investor enter a cohort in one transaction: their USDC is transferred DIRECTLY to the community treasury Safe (the `treasury` address, always a Safe) and the same call issues an investment SBT whose `weight` is proportional to the capital. No investor withdrawal exists. Risk is stated plainly, with no guaranteed return.
Branch: `feat/SHI-289/investor-entry` from `ia/develop`, cut AFTER SHI-281 (I05) is merged. Delivery strategy: ask-on-risk; high-risk tasks get their own ~400-line slice. Test runner: `forge test` (`pnpm forge:test`).
Status: IMPLEMENTED except T4 caps (deferred) and T5 wiring notes (below); previously: SPEC ONLY, revised 2026-12-14 after the owner dropped the "treasury surplus in CommunityToken" model (see L6). Order: **I05 -> I06 (this) -> I07**; I09 (SHI-294) and I30 (SHI-293) come after.

## Objective

Close ECO-08 ("No on-chain investment deposit; `issueInvestment` is admin-only"), ECO-09 (cohort limits/terms/priority fields; the "guaranteed Target ROI" wording) and ECO-25 (the SBT carries revenue weight, not governance). Investors fund the community; they are not lenders: "'put money for a while and get it back' is SeedCapital: OUT of scope".

## Problem (verified by reading `origin/ia/develop` e5c01ca)

- `InvestmentCohortManager.issueInvestment` (InvestmentCohortManager.sol:75-93) is `restricted` and moves no money: an admin can mint an SBT with any `weight` without capital behind it, and that weight earns revenue through `claimInvestment`. There is no investor-facing entry. VERIFIED.
- `weight` is `uint32` in `ValuableActionSBT.mintInvestment` (ValuableActionSBT.sol:174-192), `TokenData.weight` (:45), `IValuableActionSBT.TokenData` (:24) and `ValuableActionRegistry.issueInvestment` (:345-356), while `CohortRegistry.addInvestment` stores the same number as the invested AMOUNT (CohortRegistry.sol:140) and the router claims on it (RevenueRouter.sol:286). 6-decimal USDC raw units overflow `uint32` at 4,294.967295 USDC. VERIFIED BY ARITHMETIC. Existing router tests use 1000e18 weights through a mock registry and never hit it.
- `Cohort.startAt` is stored (CohortRegistry.sol:21,95) but never enforced; `endAt` is enforced only in `issueInvestment` (:83). No caps exist. VERIFIED.
- Contract comments promise a guarantee: CohortRegistry.sol:8-10 "immutable terms and Target ROI tracking ... guarantee Target ROI returns". VERIFIED; docs have the same wording (I19).
- The community treasury address lives in `CommunityRegistry` modules as `treasuryVault` ("Community treasury Safe", CommunityRegistry.sol:44; read by TreasuryAdapter.sol:181-183). VERIFIED. CommunityToken is becoming reserve-only (A1 removes `depositToTreasury`/`withdrawFromTreasury`/emergency withdrawal, per the owner's correction), so the capital must not pass through it.

## Scope

1. Investor entry in `InvestmentCohortManager`: `invest(cohortId, amount, acceptedTermsHash, metadata)`: transfers the investment token from the caller straight to the treasury Safe, then issues the SBT and records the amount.
2. `weight` semantics and width: weight = the invested amount in the investment token's raw units, `uint128` end to end.
3. Cohort entry terms and caps, shipped if sized (T4).
4. Removal of the capital-less admin mint path.
5. The plain-language risk statement requirements.

## Non-goals

- Investor withdrawal, SBT redemption, interest, fixed returns, "get it back" (SeedCapital).
- Any treasury-surplus model, `depositToTreasury`/`withdrawFromTreasury` (dropped; see L6) and CommunityToken changes.
- Staged release by milestones (SHI-293; those cohorts do NOT send capital to the Safe at entry), `cohortTag` routing (SHI-292), Safe provisioning/guard/spend limits (SHI-244..248, referenced only).
- Membership or community tokens for investors (default none).
- Manager screens and docs wording (I16/I19), indexer handlers (I17), pause switches (I25).

## Specs

Owner decisions carried, quoted verbatim:

- Correction of 2026-12-14 (relayed): "investor entry transfers USDC DIRECTLY to the community treasury Safe (the `treasury` address, always a Safe) in the same call that issues the investment SBT with `weight`; no investor withdrawal; risk wording plain, no guaranteed return." and "Capital that already reached the Safe is not retrievable by a cohort."
- Register S3 (still in force, minus the superseded surplus mechanism): "Investors cannot withdraw." "The investment SBT records a proportional `weight`; the investor recovers capital from the revenue waterfall as sales happen; risk is total and must be stated plainly (docs say \"guaranteed Target ROI\": reword to a recovery target)." "Investor entry (deposit + SBT) does not exist today (ECO-08): include it." "Investment SBT mints no membership/community tokens by default (optional per cohort later)."

Requirements:

- **S1 (one-transaction entry)**: `invest(cohortId, amount, acceptedTermsHash, metadata)` does `investmentToken.safeTransferFrom(msg.sender, treasury, amount)` where `treasury = communityRegistry.getCommunityModules(communityId).treasuryVault`, then issues the SBT to the caller and records the amount in `CohortRegistry`. Acceptance: the investor's balance drops by `amount`, the Safe's balance rises by `amount`, the manager holds 0, `CommunityToken.totalSupply()` and its USDC reserve are unchanged (the token is never touched). Reverts `ZeroAddress` if no treasury is configured. The transfer goes to the Safe address as configured; the contract does not check that it is a Safe (the wizard/I32 enforces it; the staging EOA interim of S17 still works).
- **S2 (weight)**: `TokenData.weight == amount` (raw units, `uint128`); `CohortRegistry.getInvestmentAmountByToken(tokenId) == amount`; `InvestmentIssued` carries the `uint128` weight. A deposit of 5,000e6 works; `amount > type(uint128).max` reverts.
- **S3 (no capital-less weight)**: the restricted `issueInvestment(to, cohortId, weight, metadata)` is removed. The only entries are `invest` and, inside the same contract, the internal issuance used by the staged-release escrow of SHI-293. Nobody can mint weight without moving capital. `ValuableActionRegistry.issueInvestment`/`ValuableActionSBT.mintInvestment` stay `restricted` (the manager holds the role).
- **S4 (no investor withdrawal)**: no function in `InvestmentCohortManager`, `CohortRegistry`, the SBT or the router sends invested capital back to an investor. Test: ABI/selector assertion over those contracts (the only refund path in the system is the governance-triggered refund of never-released escrow in SHI-293, which is not part of this issue). The SBT is non-transferable.
- **S5 (recovery path)**: the investor recovers only through the waterfall: the router pays community tokens (SHI-281); `claimInvestment` sends them to the investor, who may redeem them 1:1 through `CommunityToken.redeem` (A1). Test with a 6-decimal USDC mock: an investment of X, sales routed through the real router, claims never exceed the cohort's payments.
- **S6 (terms attestation)**: `acceptedTermsHash` must equal `cohort.termsHash`, else `InvalidInput("Terms mismatch")`. The terms behind `termsHash` carry the plain risk statement (S8).
- **S7 (no governance power by default)**: investing mints no MembershipToken and no community token (assert supplies and balances unchanged). The SBT has no voting power (ECO-25).
- **S8 (plain risk statement)**: required content for the cohort terms, the Manager screen (I16) and docs (I19): "Recovery target, not a guarantee. Your capital goes to the community treasury and is spent by the community; it cannot be withdrawn. You recover only a share of future sales according to your weight, until the cohort's recovery target is reached. The whole amount can be lost." NatSpec on `CohortRegistry`/`targetRoiBps` says "recovery target", never "guarantee" (CohortRegistry.sol:8-10, :17-19, :76). `targetRoiBps` keeps its name (ABI).
- **S9 (cohort closed to late money)**: `invest` reverts once the cohort has recovered anything (SHI-281 S7, enforced in `CohortRegistry.addInvestment`) and when the cohort is inactive.
- **S10 (caps, if sized) [T4]**: `EntryTerms{ bool open; uint128 minInvestment; uint128 maxTotalRaise; uint32 maxInvestors; }` set by restricted `setEntryTerms(cohortId, terms)` only while `investedTotal == 0`. `invest` requires `open`, `amount >= minInvestment`, `investedTotal + amount <= maxTotalRaise` (when non-zero), distinct investors `< maxInvestors` (when non-zero), `startAt <= now` and `now <= endAt` (when non-zero). Each violation has its own revert test.
- **S11 (staged cohorts are not investable here)**: a cohort bound to a staged plan (SHI-293) rejects `invest` with `InvalidInput("Staged cohort")`; its capital goes to the cohort escrow, never straight to the Safe. Until SHI-293 ships the check is a no-op mapping lookup.
- **S12 (reentrancy and pause)**: `nonReentrant`; pause switch is I25 (the investor entry is a fund-handling function and must honor it when added).
- **S13 (ABI regeneration)**: `pnpm hh:compile`, regenerate web/indexer ABIs; `check:events`/`check:compat` pass with the new `InvestmentIssued` weight type and the removed `issueInvestment`.

## Tasks

All RED first. Route: inline for T1-T3; T4 optional second slice. Risk lines: item 1 (money) and item 3 (shared investment-function ABI, manager constructor).

- [x] **T1 (S2, S13)** RED `test/InvestmentWeight.t.sol`: mint an investment SBT with weight 5_000e6 through the real SBT/registry (fails today: `uint32` overflow). Then widen `weight` to `uint128` in `IValuableActionSBT.TokenData`, `ValuableActionSBT`, `ValuableActionRegistry`, the manager event and `CohortRegistry`. Risk: item 3 (changes `getTokenData` ABI for all consumers; no logic change). Own commit slice with ABI/indexer regeneration.
- [x] **T2 (S1, S3-S7, S9, S11)** RED `test/InvestorEntry.t.sol` with a 6-decimal USDC mock, real registry/SBT/cohort registry/manager, a Safe-like contract as treasury and an EOA treasury case: funds land at the treasury, manager balance 0, weight, terms mismatch, closed and inactive cohorts, no membership/community mint, no capital-less path, fuzz on `amount`, end-to-end claim through the real router. Then implement `invest`, add `communityRegistry` and `investmentToken` constructor arguments (immutable) to `InvestmentCohortManager`, remove `issueInvestment`, reword NatSpec. Risk: item 1/3. Own commit slice.
- [x] **T3 (S4)** ABI assertion test (no investor-facing outflow function). No production change expected.
- **T4 (S10, optional "if sized")** RED `test/InvestorCaps.t.sol`, then `EntryTerms` + enforcement. Risk: item 1. Own slice (still R1).
- **T5 wiring notes** in the PR description for the wizard/I24/I32 session: manager constructor, `invest` as a public selector, deploy check `investmentToken == communityToken.USDC()` and `communityRegistry.treasuryVault == communityToken treasury` (no code here).

Risk: item 1 and 3. Independent verifier required.

## Interface seams assumed

- CommunityToken (A1/I01): reserve-only; no entry here. The backing token address is passed to the manager at construction (not read from the token), and the deploy verifier asserts it equals `communityToken.USDC()`. `redeem(uint256 tokenAmount)` stays the 1:1 exit used by investors after claiming (S5).
- CommunityRegistry: `getCommunityModules(communityId).treasuryVault` is the Safe address and is set before the first investment.
- RevenueRouter (SHI-281): `claimInvestment(tokenId, token, to)` unchanged; cohort index divisor becomes `investedTotal`.
- Roles: the manager needs `COHORT_INVESTMENT_RECORDER_ROLE` (2) for `CohortRegistry.addInvestment` and the registry role for `ValuableActionRegistry.issueInvestment`; `invest` is a public selector (PUBLIC_ROLE target function role) in the deploy wiring.
- Edit surfaces (C2): `InvestmentCohortManager.sol`, `CohortRegistry.sol`, plus the investment-only paths of `ValuableActionSBT.sol`, `ValuableActionRegistry.sol`, `IValuableActionSBT.sol` (declared exception, sequential after I05). Disjoint from C1 (CommunityToken, Marketplace, CommerceDisputes), C4 and C7. CommunityToken is no longer touched by this issue.

## Checks

- `forge test --match-path "test/Investor*"`, `--match-path "test/InvestmentWeight*"`, then `pnpm forge:test`; `pnpm forge:cov`; `pnpm cov:gate`.
- `pnpm hh:compile`, `node scripts/copy-ponder-abis.js`, `node scripts/copy-web-abis.js`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`; `pnpm --filter @shift/web test:unit` (the SHI-108 investments panel still calls `issueInvestment`; owned by I16, flagged).
- Differential: `InvestmentCohortManager.t.sol`, `CohortRegistry.t.sol`, `RevenueRouterCohort.t.sol` stay green or are migrated with the reason logged.

## Open questions (defaults; none blocks)

- OQ1: weight width. Default `uint128` raw units.
- OQ2: public `invest` default. Default: until T4 ships, cohorts without entry terms are open; once T4 ships `open` must be set.
- OQ3: `acceptedTermsHash` required. Default yes.
- OQ4: an investor in a cohort deactivated before recovery gets nothing back (S4). Staged release (SHI-293) is the investor-protection mechanism.
- OQ5: the manager does not verify that the treasury is a Safe. Default: no (staging EOA interim, enforced by I32 in the wizard).

## Log

- L1 (2026-12-14) Request, verbatim from the parent session: "SHI-289 (I06 investor entry: deposit as treasury surplus + investment SBT) ... investors cannot withdraw; ... the investment SBT records a proportional `weight` (TokenData.weight + CohortRegistry), the investor recovers capital from the revenue waterfall as sales happen, risk is total and must be stated plainly in cohort terms ... investment SBT mints no membership/community tokens by default (optional per cohort later)."
- L2 Source: Linear SHI-289 (Feature, High, `domain:contracts`, `domain:treasury`), triage I06. Blocked by SHI-281 (I05); SHI-280 (I01) only for the unchanged `redeem`.
- L3 Grounding: InvestmentCohortManager.sol, CohortRegistry.sol, ValuableActionRegistry.sol:340-356, ValuableActionSBT.sol:170-195, CommunityRegistry.sol:44 on `e5c01ca`. The `uint32` overflow is arithmetic from those lines, not a run. The indexer column type for `weight` was NOT checked (T1 verifies via `check:compat`).
- L4 The router claims on `CohortRegistry.investmentByToken`, so SBT `weight` was only informational; this spec makes both the same number.
- L5 Implementation order: I05 -> I06 -> I07; I09 after the Safe path; I30 after I06 (R2 recommended).
- L6 (2026-12-14) Owner correction relayed by the parent session, verbatim: "The 'treasury surplus in CommunityToken' model is DROPPED: CommunityToken is reserve-only (A1 removes depositToTreasury/withdrawFromTreasury/emergency withdrawal). New model: (SHI-289 / I06) investor entry transfers USDC DIRECTLY to the community treasury Safe (the `treasury` address, always a Safe) in the same call that issues the investment SBT with `weight`; no investor withdrawal; risk wording plain, no guaranteed return." Applied: S1, S5, S12, seams and tasks rewritten; every `depositToTreasury`/surplus requirement removed; the CommunityToken seam shrank to `redeem`. Supersedes the earlier L-entries' surplus wording.
- L7 (2026-12-14) Implemented (A2 session).
  - T1 `efd5682`: RED = `test/InvestmentWeight.t.sol` did not compile (`5_000e6` does not fit `uint32`, as predicted in L3). GREEN after widening `weight` to `uint128` in `IValuableActionSBT`, `ValuableActionSBT`, `ValuableActionRegistry`, manager event; `forge test` over InvestmentWeight, ValuableAction*, InvestmentCohortManager, Wiring, DeploymentRoleWiring, Engagements, MarketplaceRevenueRouter, RevenueRouterCohort = 154 passed, 0 failed.
  - T2/T3 `bb9506d`: RED = `test/InvestorEntry.t.sol` (14 tests) written against the not-yet-existing `invest` and 7-arg constructor (compile failure). GREEN: InvestorEntry 14, InvestmentCohortManager 6, Wiring 4 = 24 passed, 0 failed. Covers S1 (Safe-like contract and EOA, manager balance 0), S2, S3 (selector `issueInvestment` gone; SBT and registry minters restricted), S4 (no withdraw/refund/redeem/exit/burn selectors on manager, registry, SBT, vaRegistry; SBT non-transferable), S5 (claims bounded by the 150% target through the real router), S6, S7, S9; fuzz on amount.
  - Existing tests migrated (reason: `issueInvestment` removed and constructor changed): `InvestmentCohortManager.t.sol`, `Wiring.t.sol` (treasury now legitimately holds the 1_000 invested units).
  - Deviations: **T4 (entry caps, S10) deferred** ("if sized"; default OQ2 stays "cohorts are open"). **S11** (`Staged cohort` rejection) is added by SHI-293 in the same manager. S12 pause switch belongs to I25. `startAt` is still not enforced (only with T4).

### Integration wiring needed at freeze

- `InvestmentCohortManager` constructor is now `(accessManager, cohortRegistry, valuableActionRegistry, sbt, communityId, communityRegistry, investmentToken)`; deploy check: `investmentToken == communityToken.USDC()` and `communityRegistry.getCommunityModules(id).treasuryVault` is the Safe (or the staging EOA) BEFORE the first `invest`.
- Selector `invest(uint256,uint256,bytes32,bytes)` must be `PUBLIC_ROLE`; `issueInvestment` selector is gone from the manager function-role list. The manager still needs `ADMIN_ROLE`-equivalent on `CohortRegistry.createCohort/setCohortActive`, `COHORT_INVESTMENT_RECORDER_ROLE` (2), and the `ValuableActionRegistry` issuer role + `setIssuanceModule(manager, true)`.
- ABI changes: `getTokenData`/`TokenData.weight` is `uint128`; `InvestmentIssued(..., uint128 weight)` on manager and registry; new `InvestorEntered(investor, cohortId, tokenId, treasury, amount)`. Indexer column type for `weight` must hold uint128 (not verified; `check:compat`). Manager SHI-108 investments panel still calls `issueInvestment` (I16 owns it).

- L-int (integration session) `EconomicLayerFactory.deployLayer` encoded the old 5-arg `InvestmentCohortManager` constructor; after merging A1+A2 the factory test failed with "create failed". Fixed: it now appends `communityRegistry` and `treasuryStableToken` (investors pay the backing stablecoin straight to the treasury vault). T4 (entry caps) stays deferred by design (OQ2 default: cohorts are open).
