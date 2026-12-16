# SHI-247 and SHI-287: Manager leftovers (tracked-token inflows, ProjectFactory composer target)
Branch `feat/shi-247-287-manager` from `origin/ia/develop`, PR against `ia/develop`. No Solidity changes. Runners: indexer vitest (`pnpm --filter @shift/indexer run test:unit|test:integration|check:events|check:compat`), web vitest, `pnpm --filter @shift/web build`. Delivery: single PR.

## Specs
- S1 "SHI-247: treasury/revenue views in Manager+indexer must also show non-community inflows (balances/inflows that do not come through the community's own marketplace flow)." Scope here: ERC-20 transfers sent straight to a community Safe, which no protocol event explains (OQ6 of `odd/tasks/indexer-gap-fix.md`). The Manager activity endpoint already serves `treasury_inflow` rows and balances are read on chain, so only the indexer projection is missing.
- S2 The indexer watches the ERC-20 addresses in `TREASURY_TRACKED_TOKENS` (comma separated, validated at startup, empty = inert placeholder) and records a `token_transfer` inflow when the recipient is a registered community `treasuryVault`; other recipients, outflows and zero amounts are ignored; replay is idempotent.
- S3 "SHI-287: ProjectFactory must be selectable as a proposal-composer target in the Manager ... with its extended struct (cohort, goal, status, links) where already supported by the contract ABI. Do NOT change Solidity." Allowlisted signatures: `create(string,address,uint256,uint256,string[],uint8)`, `updateProject(uint256,string,address,uint256,uint256,string[])`, `setProjectStatus(uint256,uint8)`; each must exist in the ABI; address resolves from the community module `projectFactory`.

## Tasks
- [x] T1 (S2) indexer: `tracked-tokens.ts`, `abis/TrackedToken.json`, `TrackedToken` contract in `ponder.config.ts`, handler in `safe-treasury-handlers.ts`, `.env.example`. Inline. Tests: `test/unit/tracked-tokens.test.ts`, `test/unit/safe-treasury-handlers.test.ts`. RED observed (missing module, no handler), then GREEN.
- [x] T2 (S3) web: `projectFactory` target in `lib/actions/{allowlist,registry,target-resolution}.ts` and `lib/governance/direct-proposal-guards.ts`. Inline. Test: `tests/unit/lib/actions/project-factory-target.test.ts`. RED observed (3 of 4 failed), then GREEN.
- [x] T3 Close: checks below, PR, Copilot review request.

## Findings that changed scope
- The Linear texts describe larger work that already landed: SHI-247 indexer tables/endpoints/Manager page (PR 203 and `indexer-gap-fix`), SHI-287 contract and panel (`cb7f69d1`, `e3e54dc`). Only the two open leftovers above remained (`manager-open-gaps.md` L3, `indexer-gap-fix.md` OQ6).
- `lib/deploy/access-matrix.json` is NOT edited for S3: ProjectFactory stays in `unwired` (the deploy flow does not grant its restricted functions; they fall back to AccessManager ADMIN_ROLE). Making it a wired entry would change deploy role wiring (contracts/deploy scope). The composer uses the static supplemental allowlist (same pattern as `communityToken`), so the proposal is only executable once the timelock holds the admin role on that target.
- No UI strings were added (target label/description come from the registry like the other targets), so no i18n change.

## Needs from contracts
None. Optional policy decision (not a contract change): wire ProjectFactory's restricted functions to a dedicated role in the deploy flow if governance should reach them without the timelock being AccessManager admin.

## Checks
- indexer: `check:events` passed (28 contracts), `check:compat` passed (codegen + schema smoke), `test:unit` 172 passed, `test:integration` 130 passed.
- web: vitest excluding `engagement-lifecycle.test.tsx` (OOMs on base): 314 files, 1940 tests passed; `pnpm --filter @shift/web build` passed.

## Log
- L1 2026-12-15 Request: "SHI-247: treasury/revenue views in Manager+indexer must also show non-community inflows ... SHI-287: ProjectFactory must be selectable as a proposal-composer target in the Manager (lib/deploy/access-matrix.json and the composer target registry), with its extended struct ... Do NOT change Solidity."
- L2 Deployment note: set `TREASURY_TRACKED_TOKENS` (for example the Base Sepolia USDC) in the indexer environment and reindex from `COMMUNITY_REGISTRY_START_BLOCK`; on high-volume mainnet tokens the handler filters per transfer by recipient (one DB lookup per log), so list only the tokens a community actually receives.
- L3 Risk: item 3 (indexer event/config compatibility, always high-risk in Shift): additive only (new contract and ABI, existing handlers untouched); `check:events`/`check:compat` pass. Independent verifier still required by repo policy.
- L4 2026-12-16 PR 209 review (6 Copilot comments), all accepted:
  - S2: `copy-ponder-abis.js` keeps `TrackedToken.json`. Tracked transfers resolve the community by primary key in the new `treasury_safe_address` table (no mapping-window scan; an index would not help, Ponder creates indexes after the backfill). Equal movements in one tx take numbered rows; new nullable `treasury_inflow.causeLogIndex` pairs each protocol event with one transfer. Both changes are additive and ride the reindex of L2.
  - S3 (requirement added): a composer offers and submits a ProjectFactory call only when `canCall(timelock, factory, selector)` is immediate; otherwise the target is disabled with an EN/ES reason. The draft composer now maps `projectFactory`; a zero address is an unconfigured module. The projects panel copy no longer says the module is not in the composer.
  - Checks: indexer unit 176, integration 130, `check:events`, `check:compat`; web 1946 passed (excluding `engagement-lifecycle.test.tsx`), build passed. RED observed before each fix. Risk: item 3 (additive indexer schema).
- L5 2026-12-16 Second PR 209 review (5 comments on `c815fc4e`), all fixed; owner asked for no further Copilot review. Inflows count only while the recipient is the active `TREASURY_VAULT` mapping; a protocol event pairs with the nearest preceding unmatched transfer from the same sender; both composers go busy before the authority check; a queued ProjectFactory action must target the current community's factory and is checked at its stored address; the executor is read from `factory.authority()` and the executing Governor's `timelock()` (`DraftsManager.governor()` for drafts), not from registry entries. Supersedes the `canCall` inputs described in L4.
