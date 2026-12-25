# SHI-280 Community token is always USDC-backed and redeems 1:1 (I01)

> Superseded (2026-12-16): the core has no CommunityToken; a community can install the optional CommunityTokenAddon, an unbacked token paid only when a WORK SBT is issued, see odd/tasks/shi-330-community-token-addon.md

Linear: SHI-280 (Bug, Shift Protocol, `domain:contracts`, `workflow:needs-spec`). Delivery branch: `fix/SHI-280/community-token-always-backed` (PR against `ia/develop`). Delivery strategy: `ask-on-risk`, work-unit commits, high-risk slices alone. Test runner: Foundry (`pnpm forge:test`); web `pnpm --filter @shift/web test:unit`; indexer `check:events`/`check:compat`.
Batch position: C1 step 1 of `I01 -> I03 -> I04 -> I35 -> I02 -> I08`. Sources: `odd/audits/2026-12-gap-audit-triage.md` (S2, S16, rows CR-17, ECO-18, ECO-19, N-02, N-05), Engram `decisions/commerce-community-token`.

## Objective

The community token is ALWAYS backed 1:1 by a stablecoin (USDC on Base), has the same decimals as the backing token, can never be issued without a deposit, holds ONLY the 1:1 reserve (no surplus, no treasury pot), redeems 1:1 with the redemption fee going to the community Safe, and the reserve invariant `USDC.balanceOf(token) >= totalSupply()` is proven by an invariant test.

## Problem (verified in code, `contracts/tokens/CommunityToken.sol`)

- Unbacked mode exists: `enum BackingMode { Unbacked, SingleAsset }` (:43), constructor `_usdc == address(0)` selects Unbacked (:133), `onlyBacked` modifier (:142), `NotBacked` (:102). In Unbacked mode `mintTo` is free issuance (:226-245 only deposits when SingleAsset). Contradicts S2.
- No `decimals()` override: OZ ERC20 default is 18, while `mint` is 1:1 in raw units (`tokensAmount = usdcAmount`, :158). With USDC (6 decimals) 10 USDC = 10e6 raw units shown as 0.00000000001 tokens (N-02).
- `EconomicLayerFactory` hardcodes `maxSupply = 1000000 ether` (:79) and documents Unbacked via `treasuryStableToken == address(0)` (:50).
- No invariant test: `test/CommunityToken.t.sol` has 44 example tests (`testMint`, `testRedeemWithFee` :354, `testEmergencyWithdrawalCannotDrainBackedSupply` :399) but no fuzz/invariant for `balance >= totalSupply` (N-05).
- Verified OK already (keep, pin with tests): `redeem` sends the fee to `treasury` (:211-214), fee read from ParamController `FEE_ON_WITHDRAW`, capped at `MAX_REDEMPTION_FEE` = 10% (:476-482). ECO-19 therefore needs a test, not new logic (inferred from reading; confirm RED/GREEN in T1).
- Misleading treasury pot (owner correction 2026-12-14): `depositToTreasury` (:253), `withdrawFromTreasury` (:266-280), `requestEmergencyWithdrawal` (:288), `executeEmergencyWithdrawal` (:307), `EMERGENCY_DELAY` (:58), the `emergencyWithdrawals` state (:61-69), `TreasuryDeposit/TreasuryWithdrawal/EmergencyWithdrawal*` events (:84-87), views `getAvailableTreasuryBalance` (:434) and `isEmergencyWithdrawalReady` (:452). Here "treasury" meant the token's own USDC pot, which is not a concept the owner wants: the token holds only the reserve.

## Scope

In: CommunityToken backing/decimals/mint paths/views, EconomicLayerFactory argument handling, existing tests, new invariant test, ABI regeneration and minimal consumer updates so nothing references `backingMode`/`NotBacked`.
Out of scope: the pausing of other fund modules and the pause roles (I25/SHI-284), investor deposit entry (I06/SHI-289), mint-and-pay (I02/SHI-291), docs EN/ES rewrites (I19/I20/I21), any LogOS unbacked case ("LogOS can handle its own case later").

## Non-goals

- No transfer freeze (owner C4): pause covers `mint`, `redeem` and `mintTo` only (no treasury withdrawal exists any more); do not touch other pause semantics.
- Investor capital NEVER enters the token (A2 owns the investor path, see seams).
- No migration: clean redeploy at R1 (SHI-186 open question 3).
- No new roles; no change to who can call restricted functions.

## Specs

- S1 (owner S2, verbatim) "The community token is ALWAYS backed 1:1 by a stablecoin (USDC on Base); remove the unbacked mode (added by SHI-186 for LogOS, which is out of scope)." Acceptance: `BackingMode`, `backingMode`, `onlyBacked`, `NotBacked` no longer exist; the constructor reverts `Errors.ZeroAddress` when `_usdc == address(0)`; no code path mints without receiving the backing asset.
- S2 (owner S2, verbatim) "Decimals must equal the backing token's decimals (`CommunityToken.mint` is 1:1 in raw units, no `decimals()` override)." Acceptance: `decimals()` returns the backing token's `decimals()` (read once in the constructor and stored as immutable; the constructor reverts if the backing token does not answer `decimals()`); with a 6-decimals mock, `mint(10e6)` gives balance `10e6` and `decimals() == 6`; with an 18-decimals mock `decimals() == 18`.
- S3 (owner S2) "Reserve invariant: USDC balance >= totalSupply at all times, with a Foundry invariant test." Acceptance: an invariant test with a handler (mint, mintTo, redeem, direct USDC donations, fee changes 0..MAX, `setTreasury`) asserts `USDC.balanceOf(token) >= totalSupply()` after every call; also a fuzz test per entry point. With the pot removed, the only ways USDC leaves the token are `redeem` (burning the same amount) and the fee transfer inside it.
- S4 (owner S2) "A community token redeems 1:1 into USDC; the redemption fee from ParamController goes to the treasury." Owner correction 2026-12-14: `treasury` MUST be the community Safe, set at deploy (Safe provisioning: SHI-244/245/303); an EOA is accepted only as the labeled staging interim (triage S17). Acceptance: test `redeem(x)` with fee `f` bps pays `x - x*f/10000` to the caller, `x*f/10000` to `treasury()`, burns `x`, and reduces the reserve by exactly `x`; fee above `MAX_REDEMPTION_FEE` is capped; `treasury` changes via restricted `setTreasury` are honored. Documented flow (docs I19, NatSpec now): the Safe receives community tokens from the RevenueRouter waterfall treasury share and calls `redeem` on them to obtain USDC; the redemption fee on that redemption lands back at `treasury` (the Safe itself), so it is a no-op for the Safe (test: Safe redeems, balance accounting holds).
- S5 `mintTo(address,uint256)` stays only as a RESTRICTED path that pulls a 1:1 deposit from `msg.sender` (current SingleAsset behavior, :235-241) so rewards can never be minted from nothing (owner S2/S13: "the community token can never be a verifier or worker reward minted from nothing"). The unbacked branch is deleted. Acceptance: `mintTo` without prior approval reverts; with approval, reserve and supply rise by the same amount; non-restricted callers revert. (Open question Q1 covers removing it entirely.)
- S6 (owner correction 2026-12-14, verbatim) "REMOVE `depositToTreasury`, `withdrawFromTreasury` and the emergency-withdrawal request/execute path ... naming was misleading: 'treasury' there meant the token's own USDC pot". Acceptance: those functions, `EMERGENCY_DELAY`, `EmergencyWithdrawal` struct/state/events/errors (`InsufficientTreasuryBalance`, `InvalidWithdrawalAmount`, `EmergencyWithdrawal*`), `TreasuryDeposit/TreasuryWithdrawal` events, `getAvailableTreasuryBalance` and `isEmergencyWithdrawalReady` no longer exist (selector-absence test); the token's `TREASURY_ROLE`/`EMERGENCY_ROLE` constants are removed from the contract (the `Roles.sol` constants stay until A3/I25 decides; remove any deploy-script role grants/function-role mappings for the removed selectors). Tests `testDepositToTreasury`, `testWithdrawFromTreasury*`, `testRequestEmergencyWithdrawal*`, `testExecuteEmergencyWithdrawal*`, `testEmergencyWithdrawalCannotDrainBackedSupply`, `testIsEmergencyWithdrawalReady`, `testGetAvailableTreasuryBalance` are deleted or replaced by the absence test.
- S7 `maxSupply` is expressed in whole tokens at the factory: `EconomicLayerFactory` computes `1_000_000 * 10 ** decimals(treasuryStableToken)` and reverts `ZeroAddress` for `treasuryStableToken == address(0)` (the only consumer of that argument, SHI-186 S4 reversed). The CommunityToken constructor signature stays unchanged (`_usdc` keeps its name; the public `USDC` getter keeps its name to limit ABI churn for indexer/Manager).
- S8 Views simplified: `getBackingRatio` returns `10000` when supply is 0 else `balance*10000/supply` (no Unbacked branch); `calculateRedemption` loses its Unbacked branch. Behavior with backing is unchanged.

## Tasks (strict TDD: each task starts with its failing test)

- [x] T1 (S1-S4, S6) RED tests in `test/CommunityToken.t.sol` + new `test/CommunityTokenInvariant.t.sol`: constructor zero asset reverts; replace `testConstructorZeroAssetDeploysUnbackedToken`, `testUnbackedMintToIssuesWithoutDeposit`, `testUnbackedCannotBeBoughtRedeemedOrFunded` with revert/absence tests; selector-absence test for the removed pot functions; add 6-decimals mock tests (`decimals()`, mint/redeem raw amounts); fee-to-treasury test and Safe-redeems-its-community-tokens test; invariant + handler. Route: inline. Evidence: observe RED before T2. Risk: item 1/3 (money, ABI).
- [x] T2 (S1, S2, S5, S6, S8) CommunityToken implementation (including deleting the treasury pot and emergency path). Route: inline. Own commit slice (high risk). Risk: item 1/3. Commit message `fix(contracts): back the community token 1:1 with decimals parity`.
- [x] T3 (S7) EconomicLayerFactory + scripts that build the constructor args: `contracts/modules/factories/EconomicLayerFactory.sol`, `scripts/hardhat/community-deploy-lib.ts` (constructor args / maxSupply), `test/CoordinationLayerFactory.t.sol`/`test/Wiring.t.sol` fixtures that pass `address(0)` (grep before editing). Route: inline. Risk: item 5/3 (deploy flow).
- [~] T4 (S6, S8, ABI) `pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `node scripts/copy-web-abis.js`, `node scripts/copy-ponder-abis.js`; update EVERY consumer of the removed API (grep 2026-12-14 for `depositToTreasury|withdrawFromTreasury|requestEmergencyWithdrawal|executeEmergencyWithdrawal|getAvailableTreasuryBalance|isEmergencyWithdrawalReady|EmergencyWithdrawal|TreasuryDeposit|TreasuryWithdrawal|backingMode`): code and tests `contracts/tokens/CommunityToken.sol`, `test/CommunityToken.t.sol`, `apps/web/lib/economy/community-token.ts`, `apps/web/hooks/useCommunityTokenState.ts`, `apps/web/components/economy/community-token-panel.tsx` (treasury deposit/withdraw/emergency forms and the available-balance view go away; show reserve, supply, ratio, fee and the treasury/Safe address), `token-member-panel.tsx`, `apps/web/lib/i18n-economy-token.ts`, `apps/web/lib/i18n-economy-token-member.ts`, `apps/web/tests/unit/economy/community-token.test.ts`, `apps/indexer/src/economy/community-token-handlers.ts` (remove handlers/tables for the removed events; keep `TokensMinted/TokensRedeemed`), generated ABIs `apps/web/abis/CommunityToken.json`, `apps/web/lib/deploy/bundled-contracts/CommunityToken.json`, `apps/indexer/abis/CommunityToken.json`; deploy scripts that grant `TREASURY_ROLE`/`EMERGENCY_ROLE` function mappings for the removed selectors (grep `scripts/` before editing); docs and specs that mention them (owned by I19/SHI-321 EN and I21 ES, listed here so they are not missed): `contracts/SECURITY_AUDIT.md`, `docs/EN/contracts/CommunityToken.md`, `docs/EN/Layers.md`, `docs/ES/contracts/CommunityToken.md`, `docs/ES/Layers.md`, `docs/ES/Tokenomics.md`, `specs/004-single-community-architecture/data-model.md`, and the runbook expectations in `docs/EN/guides/BaseSepolia-Admin-Validation-Runbook.md` (mint/redeem steps only; the Safe redeems community tokens received from the router). Route: inline. Risk: item 3 (ABI consumed by indexer/Manager).
- Task docs (I19/I20) are NOT in this issue.

## Edit surfaces (C1-exclusive; no other worktree may touch them while this runs)

`contracts/tokens/CommunityToken.sol`, `contracts/modules/factories/EconomicLayerFactory.sol`, `test/CommunityToken.t.sol`, `test/CommunityTokenInvariant.t.sol` (new), `apps/indexer/src/economy/community-token-handlers.ts`, fixtures under `test/` that construct CommunityToken, `scripts/hardhat/community-deploy-lib.ts` (token args only), generated ABI files listed in T4, the web/indexer consumers named in T4.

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
- A2 (I06/SHI-289 investor entry, owner correction): investor capital NEVER enters the token; `CommunityToken` has no deposit or treasury-withdraw function after this issue, so I06 must route the investor deposit to the community Safe/TreasuryAdapter path (SHI-244..248), not to the token. Sale proceeds reach the Safe as community tokens via the RevenueRouter treasury share and the Safe redeems them 1:1 minus fee (S4).
- A3 (I25/SHI-284 pausing): the token's pause gates are `mint`, `redeem`, `mintTo` (`whenNotPaused`); no treasury/emergency function remains. I25 decides pause roles and the other fund modules; this issue changes nothing else there.

## Open questions

- Q1 (resolved) Keep a restricted backed `mintTo`? Owner correction 2026-12-14: `mintTo` stays restricted and, when backed, requires the USDC deposit (no unbacked mint). Resolved; keep (S5), no open question remains.

## Risk

Risk: item 1/3 (money path and ABI of the community currency). Independent verifier required (high-risk slice T2), plus the mandatory separate-session completeness audit before PR.

## Log

- L1 (2026-12-14) Owner request, verbatim from the parent session: "Write the ODD feature documents (specs only, NO code changes) for Linear issues SHI-280 (I01 community token always USDC-backed, decimals, reserve invariant) ... Key owner decisions to carry ...: the community token is ALWAYS backed 1:1 by a stablecoin (unbacked mode removed), decimals equal the backing token's decimals, reserve >= totalSupply invariant, redemption fee goes to the treasury, outsiders enter with an atomic mint+pay function (one approval, one call), governance holds every restricted function with no permanent god-admin".
- L2 (2026-12-14) Grounding: read `CommunityToken.sol` 1-483, `EconomicLayerFactory.sol:25-110`, `test/CommunityToken.t.sol` test names. Verified from code: unbacked branches, missing decimals override, surplus-only treasury math, fee-to-treasury. Inferred (to prove in T1): ECO-19 needs only a test.
- L3 (2026-12-14) Owner correction relayed by the parent session, verbatim: "CommunityToken holds ONLY the 1:1 reserve (USDC >= totalSupply, invariant); there is no surplus concept. REMOVE `depositToTreasury`, `withdrawFromTreasury` and the emergency-withdrawal request/execute path (CommunityToken.sol ~:253-300; naming was misleading: 'treasury' there meant the token's own USDC pot) ... The redemption fee goes to `treasury` which MUST be the community Safe (set at deploy; Safe provisioning is SHI-244/245/303). Redeem stays 1:1 minus fee; the Safe redeems community tokens it receives from the RevenueRouter to obtain USDC ... Investor capital NEVER enters the token (see A2). `mintTo` stays restricted and, when backed, requires the USDC deposit ... The pause scope for the token is mint/redeem/mintTo only". Applied to Objective, Problem, Non-goals, S3, S4, S6, S8, T1, T2, T4, seams and Q1. Supersedes the earlier S6 (surplus-only treasury movement).
- L4 Spec-only document; no code changed. Mirror: Engram topic `odd/shi-280-community-token-always-backed/tasks`.
- L5 (2026-12-14, implementation, branch `claude/a1-token-storefront-e50309`) T1+T2 commit e7671be: `forge test --match-path "test/CommunityToken*.t.sol"` RED first (4 new tests failing: zero-asset constructor, decimals, no-decimals backing, pot-selector absence), then GREEN 39 passed + invariant `invariant_reserveCoversSupply` (256 runs, 128000 calls, 0 reverts). T3 commit 633805b: new `test/EconomicLayerFactory.t.sol` RED (`maxSupply` 1e24 != 1e12, zero stable token did not revert `ZeroAddress`) then GREEN 2 passed. Full `forge test`: 655 passed, 0 failed.
- L6 Deviation (T4 / DEPLOY WIRING RULE): generated ABIs (`apps/web/abis`, `apps/web/lib/deploy/bundled-contracts`, `apps/indexer/abis`), `scripts/hardhat/community-deploy-lib.ts` and every web/indexer consumer of the removed API are NOT touched in this session; they are listed under "Integration wiring needed at freeze" and done once at the freeze gate / Manager session. The grep of 2026-12-14 was re-run: no `scripts/` or `access-matrix.json` entry maps the removed selectors; remaining consumers are the web files and the indexer handler named in T4 plus `contracts/SECURITY_AUDIT.md` (docs I19/I20/I21).
- L7 Spec nuance: `TREASURY_ROLE`/`EMERGENCY_ROLE` constants removed from the contract; tests use `Roles.COMMUNITY_TOKEN_*` for `setTreasury` and `pause/unpause` mapping (roles unchanged in `Roles.sol`). `mintTo` still deposits 1:1; `mint` still adjusts for fee-on-transfer assets.

## Integration wiring needed at freeze

- `CommunityToken` ABI: removed `backingMode()`, `BackingMode`, `NotBacked`, `TREASURY_ROLE()`, `EMERGENCY_ROLE()`, `depositToTreasury`, `withdrawFromTreasury`, `requestEmergencyWithdrawal`, `executeEmergencyWithdrawal`, `emergencyWithdrawals`, `emergencyWithdrawalCount`, `EMERGENCY_DELAY`, `getAvailableTreasuryBalance`, `isEmergencyWithdrawalReady`, events `TreasuryDeposit/TreasuryWithdrawal/EmergencyWithdrawal{Requested,Executed}` and their errors; added `decimals()` override. Constructor signature unchanged but `_usdc == address(0)` reverts and `_usdc` must implement `decimals()`.
- `EconomicLayerFactory.deployLayer`: reverts `ZeroAddress` when `treasuryStableToken == address(0)`; maxSupply is `1_000_000 * 10**decimals`.
- `scripts/hardhat/community-deploy-lib.ts:839` still passes `ethers.parseEther("1000000")` as maxSupply and `:292` can set `treasuryStableToken: founderAddress` (an EOA has no `decimals()`, deploy now reverts): pass `1_000_000 * 10**decimals(stable)` and a real USDC/mock token.
- Wizard/deploy must set `treasury` to the community Safe (labeled EOA interim only in staging).
- Indexer: remove `CommunityToken:TreasuryDeposit` and `CommunityToken:TreasuryWithdrawal` handlers/tables in `apps/indexer/src/economy/community-token-handlers.ts`; keep `TokensMinted/TokensRedeemed`.
- Web: drop `backingMode` reads and the treasury deposit/withdraw/emergency forms in `community-token-panel.tsx`, `token-member-panel.tsx`, `useCommunityTokenState.ts`, `lib/economy/community-token.ts`, i18n files and `tests/unit/economy/community-token.test.ts`; show reserve, supply, ratio, fee and treasury(Safe) address.
- Docs: `contracts/SECURITY_AUDIT.md`, `docs/EN|ES/contracts/CommunityToken.md`, `docs/*/Layers.md`, `docs/ES/Tokenomics.md`, `specs/004-single-community-architecture/data-model.md`, BaseSepolia runbook (owned by I19/I20/I21).
