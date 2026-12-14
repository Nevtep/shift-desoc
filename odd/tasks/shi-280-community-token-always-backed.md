# SHI-280 Community token is always USDC-backed and redeems 1:1 (I01)

Linear: SHI-280 (Bug, Shift Protocol, `domain:contracts`, `workflow:needs-spec`). Delivery branch: `fix/SHI-280/community-token-always-backed` (PR against `ia/develop`). Delivery strategy: `ask-on-risk`, work-unit commits, high-risk slices alone. Test runner: Foundry (`pnpm forge:test`); web `pnpm --filter @shift/web test:unit`; indexer `check:events`/`check:compat`.
Batch position: C1 step 1 of `I01 -> I03 -> I04 -> I35 -> I02 -> I08`. Sources: `odd/audits/2026-12-gap-audit-triage.md` (S2, S16, rows CR-17, ECO-18, ECO-19, N-02, N-05), Engram `decisions/commerce-community-token`.

## Objective

The community token is ALWAYS backed 1:1 by a stablecoin (USDC on Base), has the same decimals as the backing token, can never be issued without a deposit, redeems 1:1 with the redemption fee going to the treasury, and the reserve invariant `USDC.balanceOf(token) >= totalSupply()` is proven by an invariant test.

## Problem (verified in code, `contracts/tokens/CommunityToken.sol`)

- Unbacked mode exists: `enum BackingMode { Unbacked, SingleAsset }` (:43), constructor `_usdc == address(0)` selects Unbacked (:133), `onlyBacked` modifier (:142), `NotBacked` (:102). In Unbacked mode `mintTo` is free issuance (:226-245 only deposits when SingleAsset). Contradicts S2.
- No `decimals()` override: OZ ERC20 default is 18, while `mint` is 1:1 in raw units (`tokensAmount = usdcAmount`, :158). With USDC (6 decimals) 10 USDC = 10e6 raw units shown as 0.00000000001 tokens (N-02).
- `EconomicLayerFactory` hardcodes `maxSupply = 1000000 ether` (:79) and documents Unbacked via `treasuryStableToken == address(0)` (:50).
- No invariant test: `test/CommunityToken.t.sol` has 44 example tests (`testMint`, `testRedeemWithFee` :354, `testEmergencyWithdrawalCannotDrainBackedSupply` :399) but no fuzz/invariant for `balance >= totalSupply` (N-05).
- Verified OK already (keep, pin with tests): `withdrawFromTreasury` (:266-280) and `executeEmergencyWithdrawal` (:325-328) only release the surplus above `totalSupply`; `redeem` sends the fee to `treasury` (:211-214), fee read from ParamController `FEE_ON_WITHDRAW`, capped at `MAX_REDEMPTION_FEE` = 10% (:476-482). ECO-19 therefore needs a test, not new logic (inferred from reading; confirm RED/GREEN in T1).

## Scope

In: CommunityToken backing/decimals/mint paths/views, EconomicLayerFactory argument handling, existing tests, new invariant test, ABI regeneration and minimal consumer updates so nothing references `backingMode`/`NotBacked`.
Out of scope: the pausing of other fund modules and the pause roles (I25/SHI-284), investor deposit entry (I06/SHI-289), mint-and-pay (I02/SHI-291), docs EN/ES rewrites (I19/I20/I21), any LogOS unbacked case ("LogOS can handle its own case later").

## Non-goals

- No transfer freeze (owner C4): pause covers mint/redeem/treasury withdrawal only; do not touch pause semantics.
- No migration: clean redeploy at R1 (SHI-186 open question 3).
- No new roles; no change to who can call restricted functions.

## Specs

- S1 (owner S2, verbatim) "The community token is ALWAYS backed 1:1 by a stablecoin (USDC on Base); remove the unbacked mode (added by SHI-186 for LogOS, which is out of scope)." Acceptance: `BackingMode`, `backingMode`, `onlyBacked`, `NotBacked` no longer exist; the constructor reverts `Errors.ZeroAddress` when `_usdc == address(0)`; no code path mints without receiving the backing asset.
- S2 (owner S2, verbatim) "Decimals must equal the backing token's decimals (`CommunityToken.mint` is 1:1 in raw units, no `decimals()` override)." Acceptance: `decimals()` returns the backing token's `decimals()` (read once in the constructor and stored as immutable; the constructor reverts if the backing token does not answer `decimals()`); with a 6-decimals mock, `mint(10e6)` gives balance `10e6` and `decimals() == 6`; with an 18-decimals mock `decimals() == 18`.
- S3 (owner S2) "Reserve invariant: USDC balance >= totalSupply at all times, with a Foundry invariant test." Acceptance: an invariant test with a handler (mint, mintTo, redeem, depositToTreasury, withdrawFromTreasury, request/executeEmergencyWithdrawal, direct USDC donations, fee changes 0..MAX) asserts `USDC.balanceOf(token) >= totalSupply()` after every call; also a fuzz test per entry point.
- S4 (owner S2) "A community token redeems 1:1 into USDC; the redemption fee from ParamController goes to the treasury." Acceptance: test `redeem(x)` with fee `f` bps pays `x - x*f/10000` to the caller, `x*f/10000` to `treasury()`, burns `x`, and reduces the reserve by exactly `x`; fee above `MAX_REDEMPTION_FEE` is capped; `treasury` changes via restricted `setTreasury` are honored.
- S5 `mintTo(address,uint256)` stays only as a RESTRICTED path that pulls a 1:1 deposit from `msg.sender` (current SingleAsset behavior, :235-241) so rewards can never be minted from nothing (owner S2/S13: "the community token can never be a verifier or worker reward minted from nothing"). The unbacked branch is deleted. Acceptance: `mintTo` without prior approval reverts; with approval, reserve and supply rise by the same amount; non-restricted callers revert. (Open question Q1 covers removing it entirely.)
- S6 Surplus-only treasury movement is preserved: `withdrawFromTreasury` and `executeEmergencyWithdrawal` never leave `balance < totalSupply` (existing tests :399, :465, :542 must keep passing; add the fuzz case).
- S7 `maxSupply` is expressed in whole tokens at the factory: `EconomicLayerFactory` computes `1_000_000 * 10 ** decimals(treasuryStableToken)` and reverts `ZeroAddress` for `treasuryStableToken == address(0)` (the only consumer of that argument, SHI-186 S4 reversed). The CommunityToken constructor signature stays unchanged (`_usdc` keeps its name; the public `USDC` getter keeps its name to limit ABI churn for indexer/Manager).
- S8 Views simplified: `getBackingRatio` returns `10000` when supply is 0 else `balance*10000/supply` (no Unbacked branch); `calculateRedemption`/`getAvailableTreasuryBalance` lose their Unbacked branches. Behavior with backing is unchanged.

## Tasks (strict TDD: each task starts with its failing test)

- T1 (S1-S4, S6) RED tests in `test/CommunityToken.t.sol` + new `test/CommunityTokenInvariant.t.sol`: constructor zero asset reverts; replace `testConstructorZeroAssetDeploysUnbackedToken`, `testUnbackedMintToIssuesWithoutDeposit`, `testUnbackedCannotBeBoughtRedeemedOrFunded` with revert/absence tests; add 6-decimals mock tests (`decimals()`, mint/redeem raw amounts); fee-to-treasury test; invariant + handler. Route: inline. Evidence: observe RED before T2. Risk: item 1/3 (money, ABI).
- T2 (S1, S2, S5, S8) CommunityToken implementation. Route: inline. Own commit slice (high risk). Risk: item 1/3. Commit message `fix(contracts): back the community token 1:1 with decimals parity`.
- T3 (S7) EconomicLayerFactory + scripts that build the constructor args: `contracts/modules/factories/EconomicLayerFactory.sol`, `scripts/hardhat/community-deploy-lib.ts` (constructor args / maxSupply), `test/CoordinationLayerFactory.t.sol`/`test/Wiring.t.sol` fixtures that pass `address(0)` (grep before editing). Route: inline. Risk: item 5/3 (deploy flow).
- T4 (S8, ABI) `pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `node scripts/copy-web-abis.js`, `node scripts/copy-ponder-abis.js`; remove dead `backingMode` branches in `apps/web/lib/economy/community-token.ts`, `apps/web/hooks/useCommunityTokenState.ts`, `apps/web/components/economy/community-token-panel.tsx`, `token-member-panel.tsx`, i18n keys, and update `apps/web/tests/unit/economy/community-token.test.ts`; indexer ABI copy only (no handler uses `backingMode`: confirm with `grep -rn backingMode apps/indexer/src`). Route: inline. Risk: item 3 (ABI consumed by indexer/Manager).
- Task docs (I19/I20) are NOT in this issue.

## Edit surfaces (C1-exclusive; no other worktree may touch them while this runs)

`contracts/tokens/CommunityToken.sol`, `contracts/modules/factories/EconomicLayerFactory.sol`, `test/CommunityToken.t.sol`, `test/CommunityTokenInvariant.t.sol` (new), fixtures under `test/` that construct CommunityToken, `scripts/hardhat/community-deploy-lib.ts` (token args only), generated ABI files listed in T4, the web/indexer consumers named in T4.

## Checks

```
forge test --match-path "test/CommunityToken*.t.sol"
pnpm forge:test
pnpm forge:cov
pnpm cov:gate
pnpm hh:compile
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
```

## Interface seams other areas depend on

- ABI change (rides R1): `CommunityToken` loses `backingMode()`, `BackingMode`, `NotBacked`; gains `decimals()` override. A4 (Manager/indexer) must regenerate ABIs and drop Unbacked UI branches beyond what T4 minimally does.
- `mint(uint256 usdcAmount)` (public, mints to `msg.sender`, pulls USDC from `msg.sender`) is the primitive that I02/SHI-291 uses from the Marketplace (no role needed). Do not make it restricted.
- A2 (I06/SHI-289 investor entry): `depositToTreasury(uint256)` keeps minting nothing and stays callable by anyone; `withdrawFromTreasury` stays `restricted` with surplus-only semantics.
- A3 (I25/SHI-284 pausing): pause gates stay `mint`, `redeem`, `mintTo`, `withdrawFromTreasury` (`whenNotPaused`); `depositToTreasury` and emergency functions are NOT gated today (:253, :288, :307). I25 decides; this issue changes nothing there.

## Open questions

- Q1 Keep a restricted backed `mintTo`? Default: keep (S5), because Safe/treasury operators may mint to a recipient after funding; owner statement "`mintTo` without backing no longer exists" is satisfied. If the owner wants it gone entirely, delete it with T2 (no other task depends on it; grep `mintTo` in `contracts/` first).

## Risk

Risk: item 1/3 (money path and ABI of the community currency). Independent verifier required (high-risk slice T2), plus the mandatory separate-session completeness audit before PR.

## Log

- L1 (2026-12-14) Owner request, verbatim from the parent session: "Write the ODD feature documents (specs only, NO code changes) for Linear issues SHI-280 (I01 community token always USDC-backed, decimals, reserve invariant) ... Key owner decisions to carry ...: the community token is ALWAYS backed 1:1 by a stablecoin (unbacked mode removed), decimals equal the backing token's decimals, reserve >= totalSupply invariant, redemption fee goes to the treasury, outsiders enter with an atomic mint+pay function (one approval, one call), governance holds every restricted function with no permanent god-admin".
- L2 (2026-12-14) Grounding: read `CommunityToken.sol` 1-483, `EconomicLayerFactory.sol:25-110`, `test/CommunityToken.t.sol` test names. Verified from code: unbacked branches, missing decimals override, surplus-only treasury math, fee-to-treasury. Inferred (to prove in T1): ECO-19 needs only a test.
- L3 Spec-only document; no code changed. Mirror: Engram topic `odd/shi-280-community-token-always-backed/tasks`.
