# SHI-289 Investor entry: deposit as treasury surplus plus investment SBT with weight (I06)

Objective: let an investor enter a cohort in one transaction: their USDC becomes treasury surplus (`depositToTreasury`, nothing minted) and they receive an investment SBT whose `weight` is proportional to the capital. No investor withdrawal exists. Risk is stated plainly.
Branch: `feat/SHI-289/investor-entry` from `ia/develop`, cut AFTER SHI-281 (I05) and the A1 community-token work (I01, SHI-280) are merged. Delivery strategy: ask-on-risk; high-risk tasks get their own ~400-line slice. Test runner: `forge test` (`pnpm forge:test`).
Status: SPEC ONLY. Order: **I05 -> I06 (this) -> I07**; I09 (SHI-294) and I30 (SHI-293) come after this one.

## Objective

Close ECO-08 ("No on-chain investment deposit; `issueInvestment` is admin-only"), ECO-09 (cohort limits/terms/priority fields; the "guaranteed Target ROI" wording) and ECO-25 (the SBT carries revenue weight, not governance). Investors are a source of surplus capital for the community, not lenders: "'put money for a while and get it back' is SeedCapital: OUT of scope".

## Problem (verified by reading `origin/ia/develop` e5c01ca)

- `InvestmentCohortManager.issueInvestment` (InvestmentCohortManager.sol:75-93) is `restricted` and moves no money: an admin can mint an SBT with any `weight` without any capital behind it, and that weight earns revenue through `claimInvestment`. There is no investor-facing entry. VERIFIED.
- `weight` is `uint32` in `ValuableActionSBT.mintInvestment` (ValuableActionSBT.sol:174-192), `TokenData.weight` (:45), `IValuableActionSBT.TokenData` (:24) and `ValuableActionRegistry.issueInvestment` (:345-356), while `CohortRegistry.addInvestment` stores the same number as the invested AMOUNT (CohortRegistry.sol:140) and the router claims on it (RevenueRouter.sol:286). 6-decimal USDC raw units overflow `uint32` at 4,294.967295 USDC, so the real amounts cannot be represented. VERIFIED BY ARITHMETIC. The existing router tests use 1000e18 weights through a mock registry and never hit this.
- `Cohort.startAt` is stored (CohortRegistry.sol:21,95) but never enforced; `endAt` is enforced only in `issueInvestment` (:83). No caps exist (`maxInvestors`, `minInvestment`, `maxTotalRaise`). VERIFIED.
- Contract comments promise a guarantee: CohortRegistry.sol:8-10 "immutable terms and Target ROI tracking ... guarantee Target ROI returns". VERIFIED; the docs have the same wording (I19).
- `CommunityToken.depositToTreasury` (CommunityToken.sol:253-259) is open to any caller, pulls `USDC` from `msg.sender`, mints nothing and emits `TreasuryDeposit`; `withdrawFromTreasury` (:266-282) keeps `USDC.balanceOf >= totalSupply + amount`. So surplus semantics already exist in the token; this issue only has to use them. VERIFIED (A1/I01 will touch this contract: seam below).

## Scope

1. Investor entry in `InvestmentCohortManager`: `invest(cohortId, amount, acceptedTermsHash, metadata)` and a role-gated `investFor(investor, cohortId, amount, acceptedTermsHash, metadata)` that both pull the capital from `msg.sender`.
2. `weight` semantics and width: weight = the deposited amount in the backing token's raw units, type widened to `uint128` end to end.
3. Cohort entry terms and caps, shipped if sized (T4): `open`, `minInvestment`, `maxTotalRaise`, `maxInvestors`, enforced `startAt`/`endAt`.
4. Removal of the capital-less admin mint path.
5. Plain-language risk statement requirements (contract NatSpec/events and the text the Manager/docs must carry).

## Non-goals

- Investor withdrawal, redemption of the SBT, interest, fixed returns, "get it back" semantics (SeedCapital).
- Staged release by milestones (SHI-293), `cohortTag` routing (SHI-292), where the surplus goes (SHI-294 plus the Safe issues SHI-244..248, referenced and not duplicated).
- Membership or community tokens minted for investors (default none; optional per cohort later).
- Manager screens and docs wording (I16/I19), indexer handlers (I17), pause switches (I25).

## Specs

Owner decisions carried (register S3 and consult C5), quoted verbatim:

- "Investors cannot withdraw. Invested USDC enters as treasury surplus (`depositToTreasury`, nothing minted) and the community spends it with `withdrawFromTreasury` (only the surplus above `totalSupply` can leave), destination = community Safe / TreasuryAdapter path (SHI-244..248)."
- "The investment SBT records a proportional `weight`; the investor recovers capital from the revenue waterfall as sales happen; risk is total and must be stated plainly (docs say \"guaranteed Target ROI\": reword to a recovery target)."
- "Investor entry (deposit + SBT) does not exist today (ECO-08): include it."
- "Investment SBT mints no membership/community tokens by default (optional per cohort later)."
- "Investor protection comes from staged release by milestones (S15), not from guaranteed returns."

Requirements:

- **S1 (one-transaction entry)**: `invest(cohortId, amount, acceptedTermsHash, metadata)` pulls `amount` of the backing token (`communityToken.USDC()`) from the caller with `safeTransferFrom`, calls `communityToken.depositToTreasury(amount)`, issues the investment SBT to the caller and records the amount in `CohortRegistry`. Acceptance: after the call `communityToken.totalSupply()` is unchanged, `USDC.balanceOf(communityToken) - totalSupply()` grew by exactly `amount`, the investor's USDC dropped by `amount`, the manager holds 0 USDC.
- **S2 (weight)**: `TokenData.weight` equals `amount` (raw units, `uint128`); `CohortRegistry.getInvestmentAmountByToken(tokenId) == amount`; `InvestmentIssued` carries the `uint128` weight. A deposit of 5,000e6 (> uint32 max) works; `amount > type(uint128).max` reverts.
- **S3 (no capital-less weight)**: the old restricted `issueInvestment(to, cohortId, weight, metadata)` is removed; the only entries are `invest` and `investFor`, and both move capital from `msg.sender`. Nobody can mint weight without a deposit. `ValuableActionRegistry.issueInvestment`/`ValuableActionSBT.mintInvestment` stay `restricted` (the manager holds the role).
- **S4 (no investor withdrawal)**: no function in `InvestmentCohortManager`, `CohortRegistry`, the SBT or the router sends invested capital back to an investor. Test: an ABI/selector assertion that none of the investment-facing contracts exposes `withdraw*`/`refund*`/`redeem*` for investors, and that the SBT is non-transferable (claims go to the owner's chosen `to`, RevenueRouter.sol:276-298).
- **S5 (surplus accounting)**: surplus = `USDC.balanceOf(communityToken) - totalSupply()`; the deposit raises it by `amount` and `withdrawFromTreasury` can take at most the surplus (existing CommunityToken guard, CommunityToken.sol:272-276). Test with a 6-decimal USDC mock and an 18-decimal mock.
- **S6 (terms attestation)**: `acceptedTermsHash` must equal `cohort.termsHash`, else `InvalidInput("Terms mismatch")`. The terms document behind `termsHash` must contain the plain risk statement (S8); the hash makes the investor commit to the exact text.
- **S7 (no governance power by default)**: investing mints no MembershipToken and no community token (assert both `totalSupply` and the investor balances unchanged). The SBT has no voting power (ECO-25).
- **S8 (plain risk statement)**: required content, to be carried by the cohort terms, the Manager screen (I16) and docs (I19): "Recovery target, not a guarantee. Your capital is spent by the community and cannot be withdrawn. You recover only a share of future sales according to your weight, until the cohort's recovery target is reached. The whole amount can be lost." Contract side: NatSpec on `CohortRegistry`/`targetRoiBps` says "recovery target", never "guarantee" (CohortRegistry.sol:8-10, :17-19, :76). `targetRoiBps` keeps its name (ABI).
- **S9 (cohort closed to late money)**: `invest` reverts once the cohort has recovered anything (rule from SHI-281 S7, enforced in `CohortRegistry.addInvestment`), and when the cohort is inactive.
- **S10 (caps, if sized) [T4]**: `EntryTerms{ bool open; uint128 minInvestment; uint128 maxTotalRaise; uint32 maxInvestors; }` set by restricted `setEntryTerms(cohortId, terms)` only while `investedTotal == 0`. `invest` requires `open`, `amount >= minInvestment`, `investedTotal + amount <= maxTotalRaise` (when non-zero), `distinct investors < maxInvestors` (when non-zero), `block.timestamp >= startAt`, `block.timestamp <= endAt` (when non-zero). Each violation has its own revert string test. Default when not set: `open == false` (public entry disabled; `investFor` still works).
- **S11 (surplus destination is not decided here)**: this issue neither adds nor changes a spend path. The destination rule belongs to SHI-294 (T2 there); an arbitrary EOA must not remain a valid destination once the Safe path exists.
- **S12 (reentrancy and pause)**: `nonReentrant`; reverts when the community token is paused (depositing into a paused token would revert anyway, assert the message is clear); pause switches are I25.
- **S13 (ABI regeneration)**: `pnpm hh:compile`, regenerate web/indexer ABIs; `check:events`/`check:compat` pass with the new `InvestmentIssued` weight type.

## Tasks

All tasks RED first. Route: inline for T1-T3 (one coherent change set across `InvestmentCohortManager`, `CohortRegistry`, SBT/registry investment paths); T4 optional second slice. Risk lines: item 1 (money) and item 3 (ABI of shared investment functions, constructor of the manager).

- **T1 (S2, S13)** RED `test/InvestmentWeight.t.sol`: mint an investment SBT with weight 5_000e6 through the real SBT/registry (fails today: `uint32` overflow). Then widen `weight` to `uint128` in `IValuableActionSBT.TokenData`, `ValuableActionSBT.TokenData`/`mintInvestment`, `ValuableActionRegistry.issueInvestment`/`InvestmentIssued`, `InvestmentCohortManager` event, `CohortRegistry.addInvestment`/`investmentByToken`. Files: those five contracts + the interface. Risk: item 3 (changes `getTokenData` ABI for all consumers; positions and credentials recompile, no logic change). Own commit slice; ABI/indexer regeneration included.
- **T2 (S1, S3, S4, S5, S6, S7, S9)** RED `test/InvestorEntry.t.sol` with the real `CommunityToken` (SingleAsset, 6 decimals) + real registry/SBT/manager: invest happy path, supply unchanged, surplus delta, weight, no membership/community mint, terms mismatch, closed cohort, inactive cohort, no capital-less path, fuzz on `amount`. Then implement `invest`/`investFor`, add `communityToken` as a constructor argument (immutable) of `InvestmentCohortManager`, remove `issueInvestment`, reword NatSpec. Risk: item 1/3. Own commit slice.
- **T3 (S5 handoff)** RED test that surplus never exceeds deposits minus withdrawals and `withdrawFromTreasury` above surplus reverts (integration with the real token; no production change expected; if A1 already covers it, reference their test name in the Log instead of duplicating).
- **T4 (S10, optional "if sized")** RED `test/InvestorCaps.t.sol`, then `EntryTerms` + enforcement. Risk: item 1. Own slice. If the whole of T1-T3 already fills the ~400 lines, T4 moves to its own PR slice, still in R1.
- **T5 (S12, S13 wiring notes)** record the deploy-wiring seams in the PR description for the wizard/I24 session: constructor change, role grants below. No wizard code here.

Risk: item 1 and 3. Independent verifier required (`## Verification` = the commands under Checks).

## Interface seams assumed

- CommunityToken (A1/I01, SHI-280): keep `depositToTreasury(uint256 amount)` public, pulling from `msg.sender`, minting nothing, same `TreasuryDeposit` event; keep the backing getter `USDC()` (name kept "for ABI compatibility", CommunityToken.sol:45) and `totalSupply()`; keep decimals equal to the backing token's. If I01 renames or gates `depositToTreasury`, this spec's S1 changes and the A1 session must tell the owner of SHI-289 first. `onlyBacked` becomes a no-op once the Unbacked mode is removed.
- RevenueRouter (SHI-281): `getClaimableInvestment`/`claimInvestment(tokenId, token, to)` unchanged; cohort index divisor becomes `investedTotal`, so `weight` stays "claim weight".
- Roles: the manager already needs `COHORT_INVESTMENT_RECORDER_ROLE` (2) for `CohortRegistry.addInvestment` and the registry role for `ValuableActionRegistry.issueInvestment`; `invest` must be callable by anyone (`restricted` removed from `invest`, kept on `investFor`, whose role is not granted in R1 unless SHI-293 ships).
- Deploy wiring (wizard executor, scripts, `access-matrix.json`): manager constructor gets `communityToken`; `invest` selector is public (target function role = PUBLIC_ROLE); `investFor` gets a dedicated role. These are edits for the I24/wizard session; this spec only lists them.
- Edit surfaces (C2): `InvestmentCohortManager.sol`, `CohortRegistry.sol`, plus the investment-only paths of `ValuableActionSBT.sol`, `ValuableActionRegistry.sol`, `IValuableActionSBT.sol`. Disjoint from C1 (CommunityToken, Marketplace, CommerceDisputes) and C4 (CredentialManager, PositionManager, ParamController); the SBT/registry edits are additive to the investment functions only (declared exception, sequential after I05).

## Checks

- `forge test --match-path "test/Investor*"` and `--match-path "test/InvestmentWeight*"`, then `pnpm forge:test`.
- `pnpm forge:cov`, `pnpm cov:gate`.
- `pnpm hh:compile`, `node scripts/copy-ponder-abis.js`, `node scripts/copy-web-abis.js`, then `pnpm --filter @shift/indexer run check:events` and `pnpm --filter @shift/indexer run check:compat`; `pnpm --filter @shift/web test:unit` for the investments panel that still calls `issueInvestment` (apps/web: SHI-108 panel; owned by I16, flagged here so it is not forgotten).
- Differential: `InvestmentCohortManager.t.sol`, `CohortRegistry.t.sol`, `RevenueRouterCohort.t.sol` stay green or are migrated with the reason logged.

## Open questions (all have defaults; none blocks)

- OQ1: weight width. Default `uint128` (amount in raw backing units). Alternative: keep `uint32` and scale. Rejected: proportional weight would lose precision.
- OQ2: should the public `invest` be enabled by default on every cohort? Default: no, `open` must be set (S10); until T4 ships, cohorts are open (T2 treats missing terms as open) so the QA flow works.
- OQ3: `acceptedTermsHash` check (S6). Default: required.
- OQ4: does an investor who deposited get anything when the cohort is deactivated before recovery? Default: nothing is returned (no withdrawal, S4); the Manager shows the status. Staged release (SHI-293) is the investor-protection mechanism.

## Log

- L1 (2026-12-14) Request, verbatim from the parent session: "SHI-289 (I06 investor entry: deposit as treasury surplus + investment SBT) ... Key owner decisions to carry: investors cannot withdraw; invested USDC enters as treasury surplus via `depositToTreasury` (nothing minted) and the community spends it with `withdrawFromTreasury` (only the surplus above totalSupply can leave; destination = the community Safe / TreasuryAdapter path ...); the investment SBT records a proportional `weight` (TokenData.weight + CohortRegistry), the investor recovers capital from the revenue waterfall as sales happen, risk is total and must be stated plainly in cohort terms (the docs currently say 'guaranteed Target ROI': reword as a recovery target, not a guarantee); investment SBT mints no membership/community tokens by default (optional per cohort later)."
- L2 Source: Linear SHI-289 (Feature, High, `domain:contracts`, `domain:treasury`), triage I06. Blocked by SHI-280 (I01) and SHI-281 (I05).
- L3 Grounding: read InvestmentCohortManager.sol, CohortRegistry.sol, ValuableActionRegistry.sol:340-356, ValuableActionSBT.sol:170-195, CommunityToken.sol:253-282 on `e5c01ca`. The `uint32` overflow is arithmetic from those lines, not a run. The indexer column type for `weight` was NOT checked (T1 verifies via `check:compat`).
- L4 The audit pointed at the SBT `weight`; reading shows the router claims on `CohortRegistry.investmentByToken`, so `weight` is only informational today. This spec makes both the same number.
- L5 Implementation order: I05 -> I06 -> I07; I09 after I06 and the Safe path; I30 after I06 (R2 recommended, see SHI-293).
