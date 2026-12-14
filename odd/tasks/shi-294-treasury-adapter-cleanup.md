# SHI-294 TreasuryAdapter cleanup: remove TxBuilt, advisory capBps, Safe withdrawal path (I09)

Objective: remove the never-emitted `TxBuilt` event with its indexer handler and table, document `capBps` as advisory validation, and point the withdrawal of invested surplus at one destination (the community treasury, a Safe once the Safe path exists) through the TreasuryAdapter, without duplicating SHI-244..248.
Branch: `imp/SHI-294/treasury-adapter-cleanup` from `ia/develop`, cut after SHI-289 (I06) and after the Safe path (SHI-244..248) is merged or at least its adapter ABI is frozen. Delivery strategy: ask-on-risk; one ~400-line slice. Test runner: `forge test` (`pnpm forge:test`); indexer `pnpm --filter @shift/indexer run test:unit`.
Status: SPEC ONLY. Order: **I05 -> I06 -> I07**; I09 (this) after I06 and after the Safe path, then I32 (wizard, SHI-Manager) removes the arbitrary-EOA option.

## Objective

Cover ECO-15 (`TxBuilt` declared and indexed but never emitted). The ECO-14 documentation part ("1 spend/week, 10%" claim) belongs to I19; the contract-side consequence is that `capBps` stays advisory. Make the surplus withdrawal rule of S3 enforceable and visible on-chain.

## Problem (verified by reading `origin/ia/develop` e5c01ca)

- `event TxBuilt(...)` is declared at TreasuryAdapter.sol:21 and has no `emit` anywhere; every builder is `external view` (:123-176), so it cannot emit. The indexer still subscribes: `ponder.on("TreasuryAdapter:TxBuilt")` (apps/indexer/src/economy/treasury-handlers.ts:28-45) writes `treasury_tx_builds` (apps/indexer/ponder.schema.ts:266-277). The event also sits in `apps/web/abis/TreasuryAdapter.json`, `apps/web/lib/deploy/bundled-contracts/TreasuryAdapter.json` and `apps/indexer/abis/TreasuryAdapter.json`. VERIFIED (grep). No other consumer of `treasury_tx_builds` was found; the Manager side was not grepped beyond ABIs (INFERRED).
- `capBps` is a per-token percentage of the treasury vault balance per transaction (`maxSpendPerTx`, TreasuryAdapter.sol:97-103; `validateSpend`, :105-117). It only validates payloads that someone builds; nothing forces a Safe to use the builders. The docs do not say "advisory". VERIFIED. The window limit and the enforcing guard are SHI-244 (Safe consolidated spec decision 3: "per-tx cap = TreasuryAdapter `capBps`").
- `CommunityToken.withdrawFromTreasury(recipient, amount, reason)` (CommunityToken.sol:266-282) is `restricted` but takes ANY `recipient`; only the surplus above `totalSupply` can leave. The token also has a `treasury` address (CommunityToken.sol:75, `setTreasury` :358). So surplus can be sent to an arbitrary wallet today. VERIFIED. The register wants the destination to be the community Safe: "destination = community Safe / TreasuryAdapter path (SHI-244..248)" and "there is no launch without the Safe, so an arbitrary EOA must not remain a valid destination once the Safe path exists".
- `TreasuryAdapter._getTreasuryVault()` reads `communityRegistry.getCommunityModules(communityId).treasuryVault` (:181-183) and `CommunityRegistry.treasuryVault` is described as the "Community treasury Safe" (CommunityRegistry.sol:44). VERIFIED.

## Scope

- Remove `TxBuilt` (contract, ABIs, indexer handler and table, docs mentions).
- Document `capBps` and the validation functions as advisory in NatSpec.
- Add a read-only/builder pair for the surplus withdrawal and make the token path destination-bound (cross-file, see seams).

## Non-goals

- The Safe, its guard, window limits, pause/veto, handoff, provisioning and the Manager spend UI: SHI-244..248 (referenced only).
- Removing the arbitrary-EOA treasury choice in the wizard: I32.
- Docs wording ("1 spend/week, 10%", STUB): I19.
- Staged release of capital (SHI-293) and investor entry (SHI-289).

## Specs

Owner decisions carried, quoted verbatim:

- S3: "the community spends it with `withdrawFromTreasury` (only the surplus above `totalSupply` can leave), destination = community Safe / TreasuryAdapter path (SHI-244..248)."
- S15: "Remove the \"1 spend/week, 10%\" claim."
- S17: "there is no launch without the Safe; the treasury must always be a Safe ... Order: build the Safe path first (SHI-244..248), then remove the arbitrary-EOA treasury option (I32). Interim: staging only, a deployer EOA treasury is accepted and labeled \"staging, not launchable\"."
- S7: "Converting treasury USDC into real-world spending is external to the contracts ... no code."
- Brief: "the '1 spend/week, 10%' TreasuryAdapter guardrail is NOT promised (spend limits belong to the Safe design)".

Requirements:

- **S1 (TxBuilt gone)**: `TxBuilt` is absent from `TreasuryAdapter.sol`, from all three ABI JSON files, from `ponder.config`/handlers and `ponder.schema.ts` (`treasuryTxBuilds` table removed). Test: Foundry test reads the compiled ABI JSON and asserts no `TxBuilt` event; indexer unit test/`check:events` shows no handler for it; `check:compat` passes after regenerated ABIs.
- **S2 (capBps advisory, documented)**: NatSpec on `capBps`, `setCapBps`, `maxSpendPerTx`, `validateSpend` and the builders states: advisory validation of payloads built through this adapter; enforcement of spending is the Safe guard (SHI-244). No behavior change: existing `TreasuryAdapter.t.sol` stays green unchanged. Differential test pins `validateSpend` results before/after.
- **S3 (surplus is a first-class number)**: new view `communityTokenSurplus() -> uint256` returning `backing.balanceOf(communityToken) - communityToken.totalSupply()` (0 if negative), reading the token from `communityRegistry.getCommunityModules(communityId).communityToken`. Test with a 6-decimal USDC mock: equals deposits minus withdrawals after SHI-289 deposits.
- **S4 (builder for the surplus withdrawal)**: `buildSurplusWithdrawalTx(uint256 amount, string reason) -> (target, value, data)` returns the calldata for `communityToken.withdrawFromTreasury(treasuryVault, amount, reason)` with `recipient` fixed to the registry `treasuryVault`; reverts `TxValidationFailed(REASON_TREASURY_NOT_SET)` if no vault, `TxValidationFailed(bytes32("AMOUNT_EXCEEDS_SURPLUS"))` if `amount > communityTokenSurplus()`. It is a builder only (view), like the others: governance proposals use it to prefill (Manager is SHI-248/I16). Acceptance: surplus above `totalSupply` can be withdrawn only to the configured vault through the built payload; anything above reverts.
- **S5 (token-side destination bound; cross-file, T3)**: `CommunityToken.withdrawFromTreasury` rejects any `recipient` other than the token's configured `treasury` (`InvalidInput("Recipient must be the community treasury")`). The token's `treasury` and the registry `treasuryVault` must be the same address (deploy wiring invariant, asserted by the deploy verifier script, not by the contract). In staging the treasury is the deployer EOA (S17 interim); the wizard (I32) later requires a Safe, so no contract has to know whether the treasury is a Safe. Emergency withdrawal (`executeEmergencyWithdrawal`) gets the same bound. This is the only edit to a C1 file and is gated on A1/I01 having merged (OQ1).
- **S6 (no new custody)**: the adapter still holds no funds and executes nothing; the function-role map of the adapter is unchanged except for removing nothing (`TxBuilt` has no function).
- **S7 (indexer)**: `treasury_tx_builds` removal is a schema change; the handler file keeps `PolicyUpdated` handling; the unit test for `treasury-handlers` no longer references `TxBuilt`; `GET /communities/:id/treasury` response shape is unchanged (verify by test: it does not read the table).
- **S8 (ABI regeneration)**: run `pnpm hh:compile`, `node scripts/copy-web-abis.js`, `node scripts/copy-ponder-abis.js`, copy bundled contracts as the repo scripts do; commit only the regenerated files that changed.

## Tasks

RED first. Route: inline (small, one concern per task). Risk: item 3 (ABI and indexer event compatibility) and item 1 (treasury path, T2/T3). Independent verifier required (treasury paths are always high risk in Shift).

- **T1 (S1, S7, S8)** RED: Foundry ABI assertion `test/TreasuryAdapterAbi.t.sol` (fails while the event exists) and an indexer unit test that the handler list has no `TreasuryAdapter:TxBuilt`. Then remove the event, handler, table, regenerate ABIs; run `check:events`/`check:compat`. Files: `TreasuryAdapter.sol`, `apps/indexer/src/economy/treasury-handlers.ts`, `apps/indexer/ponder.schema.ts`, ABI JSONs, any indexer test fixture. Risk: item 3. Own small commit.
- **T2 (S2, S3, S4)** RED `test/TreasuryAdapterSurplus.t.sol` (surplus view; builder; revert above surplus; vault-fixed recipient; unchanged `validateSpend` differential). Then implement the NatSpec, `communityTokenSurplus()` and `buildSurplusWithdrawalTx`. Files: `TreasuryAdapter.sol` (C5). Risk: item 1.
- **T3 (S5)** RED in the CommunityToken test file (the A1-owned test; add one new file `test/CommunityTokenTreasuryDestination.t.sol` to avoid touching theirs): `withdrawFromTreasury(otherAddress, ...)` reverts; to `treasury` succeeds; emergency withdrawal same. Then add the recipient check. Files: `CommunityToken.sol` (single function + emergency function). Only after A1/I01 is merged; sequential, never parallel with an A1 writer. Risk: item 1 (treasury path).
- **T4 wiring notes** for the wizard/I24/I32 sessions: `CommunityToken.setTreasury(vault)` and registry `treasuryVault` set to the same address at deploy; a verifier check in the deploy script; I32 later requires a Safe.
- **T5** record the review outcome (RDD on/off), separate-session audit, and the `Risk:` line in the PR.

Risk: item 1/3 (treasury paths, ABI, indexer event compatibility). Independent verifier required.

## Interface seams assumed (A1 and the Safe issues)

- CommunityToken (A1/I01): `withdrawFromTreasury(address recipient, uint256 amount, string reason)` keeps its signature and the `USDC.balanceOf >= totalSupply + amount` rule; `treasury` and `setTreasury(address)` stay; `getCommunityModules(...).communityToken` is the module key the adapter reads. If I01 or I25 (pause) change the modifiers, T3 adapts; if I01 removes `treasury`, T3 uses the registry `treasuryVault` instead (OQ1).
- Safe path (SHI-244..248, not duplicated): the adapter keeps `validateSpend`, `buildERC20TransferTx`, `capBps`; the guard calls it as in the Safe consolidated spec (decision 3). If SHI-244 adds adapter functions (`isSafeTxAllowed`, `allowedTokens`, `setCallAllowed`, `buildSafeExecTx*`, `guard()`), they are NOT written here; T1/T2 must be rebased on top. Both specs edit `TreasuryAdapter.sol`; the order is fixed: SHI-244 first, this issue after (S0 -> I09 -> I32, register 4.1).
- RevenueRouter: `withdrawTreasury(token, amount, to)` already requires `msg.sender == communityTreasury` (RevenueRouter.sol:300-313); unchanged here. Its isolation guarantee is SHI-281 S10.
- Edit surfaces (C5): `TreasuryAdapter.sol`, indexer treasury handler/schema, ABI JSONs; T3 touches `CommunityToken.sol` (C1) in one function after I01. Disjoint from C2 (router/registry/manager) and C4/C7.

## Checks

- `forge test --match-path "test/TreasuryAdapter*"`, `--match-path "test/CommunityToken*"`, then `pnpm forge:test`; `pnpm forge:cov`, `pnpm cov:gate`.
- `pnpm hh:compile`, `node scripts/copy-ponder-abis.js`, `node scripts/copy-web-abis.js`.
- `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`.
- `pnpm --filter @shift/web test:unit` (ABI fixtures and `compiled-abi-usage` tests).

## Open questions (defaults)

- OQ1: where does the destination bound live? Default: in `CommunityToken` against its own `treasury` (S5), because the token is where the surplus sits and the check cannot be bypassed by skipping the adapter. Alternative (adapter-only builder) leaves the token open to any restricted caller; rejected for that reason. If A1 changes the token, T3 follows the A1 shape.
- OQ2: does the Safe path land before this issue in the single redeploy? Default: yes (register 4.1); if not, ship T1+T2 now and keep T3 for when the Safe exists, since T3 is harmless with an EOA treasury.
- OQ3: should `buildSurplusWithdrawalTx` also be callable by a Safe module? Default: no; it is a view for proposals.

## Log

- L1 (2026-12-14) Request, verbatim from the parent session: "SHI-294 (I09 TreasuryAdapter cleanup and treasury path) ... remove the never-emitted `TreasuryAdapter.TxBuilt` (and its indexer handler) or emit it; the '1 spend/week, 10%' TreasuryAdapter guardrail is NOT promised (spend limits belong to the Safe design) ... destination = the community Safe / TreasuryAdapter path, there is no launch without the Safe, so an arbitrary EOA must not remain a valid destination once the Safe path exists ... do NOT duplicate the Safe work; reference it."
- L2 Source: Linear SHI-294 (Improvement, High, `domain:contracts`, `domain:treasury`), triage I09 (ECO-15), S7/S17.
- L3 Grounding: TreasuryAdapter.sol full read; CommunityToken.sol:253-358; apps/indexer treasury handler/schema; Safe consolidated spec (shared notes folder). Static reading. Decision to emit vs remove `TxBuilt`: REMOVE (builders are `view` and cannot emit; emitting would require turning them into transactions, which would make the adapter an executor, contradicting "Does not custody funds or execute transfers").
- L4 Implementation order: I05 -> I06 -> I07; I09 after I06 and after the Safe path (S0); I32 after I09.
