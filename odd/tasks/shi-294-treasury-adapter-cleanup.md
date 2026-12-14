# SHI-294 TreasuryAdapter cleanup: remove TxBuilt, advisory capBps, Safe spend path (I09)

Objective: remove the never-emitted `TxBuilt` event with its indexer handler and table, document `capBps` as advisory validation, and give the adapter the Safe spend builders the new money model needs (redeem community tokens, withdraw the router's treasury share), without duplicating SHI-244..248.
Branch: `imp/SHI-294/treasury-adapter-cleanup` from `ia/develop`, cut after the Safe path (SHI-244..248) is merged or its adapter ABI is frozen. Delivery strategy: ask-on-risk; one ~400-line slice. Test runner: `forge test` (`pnpm forge:test`); indexer `pnpm --filter @shift/indexer run test:unit`.
Status: SPEC ONLY, revised 2026-12-14 after the owner dropped the "treasury surplus in CommunityToken" model (L5): ALL surplus-withdrawal work is removed. Order: **I05 -> I06 -> I07**; I09 (this) after the Safe path, then I32 (wizard) removes the arbitrary-EOA option; I30 is independent.

## Objective

Cover ECO-15 (`TxBuilt` declared and indexed but never emitted). The ECO-14 documentation part ("1 spend/week, 10%") belongs to I19; the contract-side consequence is that `capBps` stays advisory and spend limits live in the Safe guard.

## Problem (verified by reading `origin/ia/develop` e5c01ca)

- `event TxBuilt(...)` is declared at TreasuryAdapter.sol:21 and has no `emit`; every builder is `external view` (:123-176) so it cannot emit. The indexer still subscribes (apps/indexer/src/economy/treasury-handlers.ts:28-45) and writes `treasury_tx_builds` (apps/indexer/ponder.schema.ts:266-277). The event is also in `apps/web/abis/TreasuryAdapter.json`, `apps/web/lib/deploy/bundled-contracts/TreasuryAdapter.json` and `apps/indexer/abis/TreasuryAdapter.json`. VERIFIED (grep). No other consumer of the table was found; the Manager side was not grepped beyond ABIs (INFERRED).
- `capBps` is a per-token percentage of the treasury vault balance per transaction (TreasuryAdapter.sol:97-103) used by `validateSpend` (:105-117). It validates payloads someone builds; nothing forces a Safe to use the builders. VERIFIED. `validateSpend` returns `CAP_NOT_SET` when `capBps == 0` (:110-111), so with no cap configured every builder reverts. VERIFIED. That conflicts with the owner decision that spend limits are OPTIONAL and OFF by default (S4 below).
- The RevenueRouter treasury share is paid to `_communityTreasury` as community tokens and is withdrawn by `withdrawTreasury` only when `msg.sender == treasury` (RevenueRouter.sol:300-313); the Safe is a contract and can be that caller. The Safe turns community tokens into USDC with `CommunityToken.redeem(uint256)` (CommunityToken.sol:185, 1:1 minus the ParamController fee). Neither call has a builder in the adapter today. VERIFIED by reading.
- `TreasuryAdapter._getTreasuryVault()` reads `communityRegistry.getCommunityModules(communityId).treasuryVault` (:181-183), "Community treasury Safe" (CommunityRegistry.sol:44). VERIFIED.

## Scope

- Remove `TxBuilt` (contract, three ABIs, indexer handler and table, docs mentions).
- NatSpec: `capBps` and the validators are advisory; enforcement is the Safe guard (SHI-244).
- Make "no cap configured" mean "no per-tx cap" so limits are off by default (S4), pinned by tests.
- Two builders for the spend path: redeem community tokens, withdraw the router treasury share.

## Non-goals

- Anything about CommunityToken surplus, `depositToTreasury`, `withdrawFromTreasury`, emergency withdrawal, or restricting their destination: DROPPED by the owner (A1 removes them). No CommunityToken edit here.
- The Safe, its guard, window limits, pause/veto, handoff, provisioning, Manager spend UI: SHI-244..248. Spend limits are optional per community and OFF by default there.
- Docs wording (I19), wizard Safe-only treasury (I32).
- Staged release (SHI-293) and investor entry (SHI-289): the Safe simply receives USDC.

## Specs

Owner decisions, quoted verbatim:

- Correction of 2026-12-14 (relayed): "(SHI-294 / I09) remove any 'surplus withdrawal' work; TreasuryAdapter cleanup now covers TxBuilt removal and the Safe spend path only; spend limits live in the Safe guard (SHI-244) and are OPTIONAL per community, OFF by default. RevenueRouter treasury share goes to the Safe as community tokens; the Safe redeems them via CommunityToken.redeem (registered allowed call; the community token is an allowed token of the guard)."
- Register S15: "Remove the \"1 spend/week, 10%\" claim." S17: "there is no launch without the Safe; the treasury must always be a Safe ... Order: build the Safe path first (SHI-244..248), then remove the arbitrary-EOA treasury option (I32)." S7: "Converting treasury USDC into real-world spending is external to the contracts ... no code."

Requirements:

- **S1 (TxBuilt gone)**: `TxBuilt` is absent from `TreasuryAdapter.sol`, the three ABI JSON files and the indexer (`treasuryTxBuilds` table removed, handler removed). Tests: a Foundry test reads the compiled ABI and asserts no `TxBuilt`; an indexer unit test asserts no `TreasuryAdapter:TxBuilt` handler; `check:events`/`check:compat` pass after regenerating ABIs.
- **S2 (capBps advisory, documented)**: NatSpec on `capBps`, `setCapBps`, `maxSpendPerTx`, `validateSpend` and the builders: advisory validation of payloads built through this adapter; spending is enforced by the Safe guard (SHI-244). Existing `TreasuryAdapter.t.sol` stays green except the deliberate change in S4.
- **S3 (indexer)**: `treasury_tx_builds` removal is a schema change; `PolicyUpdated` handling stays; `GET /communities/:communityId/treasury` response shape is unchanged (test shows it does not read the table).
- **S4 (limits off by default)**: when `capBps[token] == 0`, `validateSpend` skips the per-tx cap check instead of returning `CAP_NOT_SET`; token and destination allowlists still apply; `maxSpendPerTx` still returns 0 for an unset cap but `validateSpend` no longer treats that as a cap of 0. `REASON_CAP_NOT_SET` stays in the ABI (constant) for compatibility but is no longer returned. Tests: cap 0 => ok for an allowed token/destination; cap > 0 => unchanged `AMOUNT_EXCEEDS_CAP` behavior. Differential pin on every other branch. OQ1: coordinate with SHI-244, which also specifies `capBps` (consolidated decision 3: "per-tx cap = TreasuryAdapter `capBps`"); if SHI-244 already changed this branch, drop S4 and reference its test.
- **S5 (builder: redeem community tokens)**: `buildCommunityTokenRedeemTx(uint256 tokenAmount) -> (target, value, data)` returns `communityToken.redeem(tokenAmount)` calldata with `target` read from `getCommunityModules(communityId).communityToken` and `value = 0`; reverts `TxValidationFailed(REASON_TREASURY_NOT_SET)` if no vault, `REASON_TOKEN_NOT_ALLOWED` if the community token is not an allowed token, `REASON_DEST_NOT_ALLOWED` if the token contract is not an allowed destination (the owner's "registered allowed call"). Test with a mock community token: calldata decodes to `redeem(amount)`.
- **S6 (builder: withdraw the router treasury share)**: `buildRouterTreasuryWithdrawTx(address router, address token, uint256 amount) -> (target, value, data)` returns `RevenueRouter.withdrawTreasury(token, amount, treasuryVault)` calldata, `to` fixed to the vault; requires `router` in `_destinationAllowed` and `token` allowed. Test: wrong router or token reverts with the matching reason; calldata decodes with `to == vault`. The router's own rule (caller must be the registered treasury) is unchanged and tested in SHI-281 S10.
- **S7 (no new custody)**: the adapter still holds no funds and executes nothing; both builders are `view`.
- **S8 (ABI regeneration)**: `pnpm hh:compile`, `node scripts/copy-web-abis.js`, `node scripts/copy-ponder-abis.js`, bundled contracts copy; commit only changed generated files.

## Tasks

RED first. Route: inline. Risk: item 3 (ABI, indexer event compatibility) and item 1 (treasury paths). Independent verifier required (treasury paths are always high risk in Shift).

- [x] **T1 (S1, S3, S8)** RED `test/TreasuryAdapterAbi.t.sol` (fails while the event exists) and an indexer unit test for the handler list; then remove the event, handler, table; regenerate ABIs; run `check:events`/`check:compat`. Files: `TreasuryAdapter.sol`, `apps/indexer/src/economy/treasury-handlers.ts`, `apps/indexer/ponder.schema.ts`, ABI JSONs, indexer test fixtures. Risk: item 3. Own small commit.
- [x] **T2 (S2, S4)** RED in `test/TreasuryAdapter.t.sol` additions (new file `test/TreasuryAdapterLimits.t.sol` to avoid churning existing tests): cap 0 passes, cap > 0 unchanged, differential for other reasons. Then NatSpec and the `validateSpend` change. Risk: item 1.
- [x] **T3 (S5, S6, S7)** RED `test/TreasuryAdapterSpendPath.t.sol`: redeem and router-withdraw builders with mocks; revert reasons; calldata decode. Then implement. Risk: item 1.
- [x] **T4 wiring notes** for the wizard/I24/I32 session: allowed token = community token, allowed destinations = community token and router addresses, Safe `setCallAllowed` entries for `redeem` and `withdrawTreasury` selectors (SHI-244 mechanism), `RevenueRouter.setCommunityTreasury(Safe)`. No wizard code here.
- **T5** record the review outcome (RDD on/off), the separate-session audit and the `Risk:` line in the PR.

Risk: item 1/3. Independent verifier required.

## Interface seams assumed

- CommunityToken (A1): `redeem(uint256 tokenAmount)` keeps its signature (CommunityToken.sol:185) and the registry module key `communityToken` exists. Nothing else of the token is used (surplus functions are gone).
- RevenueRouter (SHI-281): `withdrawTreasury(address token, uint256 amount, address to)` and `setCommunityTreasury(address)` keep their signatures; the treasury share is accounted in `_treasuryAccrual` as community tokens (single payment token, A1/I03).
- Safe path (SHI-244..248, not duplicated): the guard allows the community token as a token, `redeem` and `withdrawTreasury` as allowed calls, and enforces optional limits. Both specs edit `TreasuryAdapter.sol`; fixed order: SHI-244 first, this issue after (register 4.1). If SHI-244 adds `isSafeTxAllowed`, `allowedTokens`, `setCallAllowed`, `buildSafeExecTx*`, `guard()`, they are not written here; rebase T2/T3 on top.
- Edit surfaces (C5): `TreasuryAdapter.sol`, indexer treasury handler/schema, ABI JSONs. CommunityToken is NOT touched. Disjoint from C1 (CommunityToken, Marketplace, CommerceDisputes), C2 and C4/C7.

## Checks

- `forge test --match-path "test/TreasuryAdapter*"`, then `pnpm forge:test`, `pnpm forge:cov`, `pnpm cov:gate`.
- `pnpm hh:compile`, `node scripts/copy-ponder-abis.js`, `node scripts/copy-web-abis.js`.
- `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`.
- `pnpm --filter @shift/web test:unit` (ABI fixtures, `compiled-abi-usage`).

## Open questions (defaults)

- OQ1: S4 (limits off by default) overlaps SHI-244. Default: do it here unless SHI-244 already did; either way the behavior is "cap 0 means no per-tx cap".
- OQ2: should the adapter validate the redeem fee/amount? Default no (redeem is 1:1 minus the ParamController fee; the Safe guard accounts the outflow of the received USDC).
- OQ3: does the Safe path land before this issue in the single redeploy? Default yes (register 4.1); if not, T1 can ship alone.

## Log

- L1 (2026-12-14) Request, verbatim from the parent session: "SHI-294 (I09 TreasuryAdapter cleanup and treasury path) ... remove the never-emitted `TreasuryAdapter.TxBuilt` (and its indexer handler) or emit it; the '1 spend/week, 10%' TreasuryAdapter guardrail is NOT promised (spend limits belong to the Safe design) ... do NOT duplicate the Safe work; reference it."
- L2 Source: Linear SHI-294 (Improvement, High, `domain:contracts`, `domain:treasury`), triage I09 (ECO-15), S7/S17.
- L3 Grounding: TreasuryAdapter.sol full read; apps/indexer treasury handler/schema; Safe consolidated spec (shared notes). Static reading. Decision to REMOVE `TxBuilt` rather than emit it: builders are `view` and emitting would make the adapter an executor, contradicting "Does not custody funds or execute transfers".
- L4 Implementation order: I05 -> I06 -> I07; I09 after the Safe path (S0); I32 after I09.
- L5 (2026-12-14) Owner correction relayed by the parent session, verbatim: "(SHI-294 / I09) remove any 'surplus withdrawal' work; TreasuryAdapter cleanup now covers TxBuilt removal and the Safe spend path only; spend limits live in the Safe guard (SHI-244) and are OPTIONAL per community, OFF by default. RevenueRouter treasury share goes to the Safe as community tokens; the Safe redeems them via CommunityToken.redeem (registered allowed call; the community token is an allowed token of the guard)." Applied: removed the surplus view, the surplus builder and the CommunityToken destination check; added S4-S6; Non-goals and seams rewritten.
- L6 (2026-12-14, implementation, after SHI-244 in the same branch) T1-T3 DONE. TxBuilt removed from `TreasuryAdapter.sol`; indexer handler and `treasury_tx_builds` removed, the `/communities/:id/treasury` endpoint keeps `builds: []` for shape compatibility (S3); `validateSpend` treats `capBps == 0` as no per-tx cap, `REASON_CAP_NOT_SET` stays as an unused constant (S4); NatSpec marks `capBps`/`validateSpend` advisory (S2); `buildCommunityTokenRedeemTx` and `buildRouterTreasuryWithdrawTx` are `view` builders with revert reasons (S5-S7). SHI-244's pin `testValidateSpendKeepsCapNotSetBehavior` was changed deliberately to `testValidateSpendCapZeroMatchesSafePath`, and `TreasuryAdapter.t.sol` cap-0 expectation updated. Tests: `TreasuryAdapterAbi.t.sol` (reads compiled artifact, needs `fs_permissions` read of `./out`, added to foundry.toml), `TreasuryAdapterLimits.t.sol` (5), `TreasuryAdapterSpendPath.t.sol` (8); `forge test --match-path "test/TreasuryAdapter*"` 45/45. Indexer unit `treasury-txbuilt-removed.test.ts` (3) passes; `rpc-get-logs-range-limit` and `check:events`/`check:compat` cannot run in this worktree (`@ponder/core` not installed), unrelated to this change. NOT done here (freeze gate): removing `TxBuilt` from the three ABI JSONs (`apps/web/abis`, bundled contracts, `apps/indexer/abis`) and running `check:events`/`check:compat` after regeneration (S8). The ABI test passes against the compiled artifact, not the copied JSONs.
- L7 T4 wiring notes (for the wizard/I24/I32 session, nothing coded here): allowed token = community token; allowed destinations = RevenueRouter (and any payee); registered calls `setCallAllowed(communityToken, redeem selector, true)` and `setCallAllowed(router, withdrawTreasury selector, true)`; `RevenueRouter.setCommunityTreasury(Safe)`; limits stay unset (off by default). Use `buildCommunityTokenRedeemTx` / `buildRouterTreasuryWithdrawTx` to craft the inner call, then `buildSafeExecTx` to wrap it for the Timelock.
