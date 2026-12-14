# SHI-247 Indexer and Manager treasury page, plus the wizard Safe step UI

- Objective: the derived layers (Ponder indexer + Manager) show the community Safe, its owners, guard status, balances, optional limits and policy events, and the wizard shows the Safe step; nothing here replaces on-chain authority.
- Linear: SHI-247 (Feature, High, `domain:treasury`, `domain:manager`, `domain:indexer`, project Shift Manager). Branch: `feat/SHI-247/safe-treasury-manager-indexer` from `ia/develop`, after SHI-244 (ABIs/events) and SHI-245 (Safe and guard addresses). Mirror: Engram project `shift-desoc`, topic `odd/shi-247-safe-treasury-manager-indexer/tasks`.
- Delivery strategy: `ask-on-risk`; slices of about 400 lines; the indexer schema/handlers slice alone. Test runners: `pnpm --filter @shift/indexer run test:unit`, `check:events`, `check:compat`, `test:integration`; `pnpm --filter @shift/web test:unit`.
- Status: SPEC ONLY.

## Problem

The Manager treasury panel still says "Safe-ready transaction" and "not a wallet" (`apps/web/lib/i18n-economy-treasury.ts:6,34`, per the Linear text; VERIFIED file exists). The indexer has `treasury_policies` and `treasury_tx_builds` only (`apps/indexer/ponder.schema.ts:255,267`), no Safe, guard, spend, inflow, pause or admin-op projection. Guard and Safe are per community and created outside the factories. Existing files verified: `apps/indexer/src/economy/treasury-handlers.ts`, `src/discovery/module-keys.ts:64,103` (`treasuryVault` module key), `module-key-allowlists.ts` (`TreasuryVault` and `TreasuryAdapter` entries), `ponder.config.ts` (`makeFactoryContract("TreasuryAdapter.json")` at the contract list around `:108`), `test/integration/treasury-policy.test.ts`, `schema-compatibility-smoke.test.ts`; web: `app/communities/[communityId]/economy/treasury/page.tsx`, `components/economy/treasury-panel.tsx`, `hooks/useTreasury.ts`, `lib/economy/treasury.ts`, `lib/community-overview/access-reads.ts`.

## Owner decisions (verbatim)

Owner decisions of 2026-12-14 (verbatim; they AMEND the Linear issues and win wherever they conflict with the Linear text):

- D1: "CommunityToken is reserve-only: `depositToTreasury`, `withdrawFromTreasury` and the emergency withdrawal are removed (A1); the redemption fee goes to `treasury`, which must be the community Safe; there is no 'surplus withdrawal to the Safe'."
- D2: "Investor capital goes DIRECTLY to the Safe together with the investment SBT; cohorts that opt into staged release hold the capital in an escrow in the cohort contract and release tranches to the Safe per approved milestone (A2, SHI-293)."
- D3: "The RevenueRouter treasury share reaches the Safe as community tokens; the Safe redeems them through `CommunityToken.redeem` to hold USDC; therefore the community token must be an allowed token of the guard/adapter, and `CommunityToken.redeem(uint256)` must be a registered allowed call (`setCallAllowed`) whose balance effect is accounted correctly (per-token balance delta: the burned community tokens are the outflow, the USDC arrival is an inflow)."
- D4: "The spend limits (per-tx `capBps` and window cap) are OPTIONAL per community and OFF by default (unlimited); the community decides to enable them by governance parameter; when a limit is off the guard must skip that token's balance-delta accounting entirely (smaller attack surface and no bricking risk). The rest of the guard stays: destination/call allowlist from TreasuryAdapter (decide in the spec and state the default whether a destination allowlist remains mandatory; it is not a spending limit and is changed by a proposal, batching 'allow destination + pay' in one proposal), no delegatecall in governance state, gasPrice 0, ERC-20 only, announce-then-execute admin ops, guardian pause with auto-expiry and cooldown, Timelock `cancel` as veto. Staging deploys therefore need no window overrides."
- D5: "Off-ramp: a spend of USDC out of the Safe to the operator's account is a governance spend proposal executed by the Timelock through the Safe (SHI-248), nothing in the token; the off-ramp playbook (I23, SHI-324) documents provider-neutral steps."
- D6: "'There is no launch without the Safe': the wizard must stop accepting an arbitrary EOA as treasury once provisioning exists (SHI-303 is the stub), legacy dry runs only behind an explicit flag."
- D7: "Edit-surface order across areas: SHI-244 edits TreasuryAdapter BEFORE SHI-294 (I09 TreasuryAdapter cleanup) to avoid collisions; declare exact edit surfaces and the integration seams (Registry/Roles ids, access-matrix.json, factory-step-executor, ABIs for the indexer) and what the single redeploy needs."
- D8 (verify-before-relying items, kept as explicit first tasks): "canonical Safe v1.5.0 addresses and codehashes via safe-deployments + codehash test; Timelock exposure in CommunityRegistry; next free role id; module-guard interface ids from the 1.5.0 source."
- D9: "No external audit is planned: record 'independent audit required before any mainnet deployment' in the specs."
- D10 (Safe version, owner 2026-12-13): "use Safe v1.5.0, not 1.4.1 — overrides every mention of 1.4.1 and amendment 7" of SHI-244.

Effects on this issue: limits are OFF by default, so the page must have a first-class "no spend limit configured" state (not an empty progress bar); the community token is an allowed token and appears in Balances; investor capital and escrow tranches (D2) and the RevenueRouter share (D3) appear as inflows; there is no surplus/pot view anywhere (D1).

## Scope

A. Indexer: ABIs (`TreasuryPolicyGuard.json` new, `TreasuryAdapter.json` refreshed, minimal `Safe.json` generated from the v1.5.0 source with `ExecutionSuccess`, `ExecutionFailure`, `AddedOwner`, `RemovedOwner`, `ChangedThreshold`, `ChangedGuard`, `ChangedModuleGuard` (confirm the exact v1.5.0 name), `EnabledModule`, `DisabledModule`, `SafeReceived`, ERC-20 `Transfer`); discovery; handlers; tables; endpoints; compatibility checks.
B. Manager: wizard step UI, treasury page sections, data layer, i18n, authority gating.

## Non-goals

Contracts (SHI-244), provisioning logic (SHI-245), role wiring (SHI-246), proposals and the emergency panel actions (SHI-248), a new route (reuse the existing treasury route), any write action on this page.

## Specs

- **S1 (ABIs)** Add `apps/indexer/abis/TreasuryPolicyGuard.json`, refresh `TreasuryAdapter.json` (new `GuardSet`, new `PolicyUpdated` kinds from SHI-244 S18), add minimal `Safe.json` from the v1.5.0 ABI (SHI-244 T0 V1 output), via `scripts/copy-ponder-abis.js` (guard and adapter) and a documented generation step for the minimal Safe ABI. SHI-294 later removes `TxBuilt` from the same ABI file (order: SHI-244 -> this -> SHI-294 refreshes again).
- **S2 (discovery)** Guard and Safe addresses are per community: use dynamic discovery. Safe: `CommunityRegistry.ModuleUpdated` for the `treasuryVault` key (existing pattern `module-keys.ts:62-64,103-104`, `module-key-allowlists.ts`); guard: adapter `GuardSet` event as factory parameter. If a Safe cannot be discovered through the module registry, fall back to an explicit address-by-community registration from `ModuleUpdated(treasuryVault)`. Do NOT discover through `SafeProxyFactory.ProxyCreation` (would index every Safe on Base). First task verifies which Ponder pattern works (OQ1). Test: a Safe created by the wizard is picked up; reindex idempotent.
- **S3 (tables)** New: `treasury_safe` (communityId, safe, guard, moduleGuard, timelock, owners[], threshold, guardInstalled, modules[]), `treasury_policy_event` (guard and adapter policy events), `treasury_spend` (token, amount, windowSpent, windowCap, tx, block time), `treasury_inflow` (ERC-20 `Transfer` into the Safe for allowed tokens, including community-token revenue share, investor capital and cohort escrow tranches), `treasury_admin_op` (announced/cancelled/executed with eta), `treasury_pause` (current state + history). Spends with limits off still project from the Safe `ExecutionSuccess`/outflow `Transfer` events (the guard emits `SpendExecuted` only for tokens with an active limit, SHI-244 S9); `treasury_spend.windowCap` is nullable meaning "no limit".
- **S4 (compatibility)** Every `ponder.on("X:Y")` exists in `abis/X.json` (`check:events`, `scripts/check-handler-event-signatures.ts`); `check:compat` runs `test/integration/schema-compatibility-smoke.test.ts`: extend it for the new tables; new `test/integration/safe-treasury.test.ts` next to `treasury-policy.test.ts`. Existing tables and endpoints unchanged (additive schema only).
- **S5 (endpoints)** Following the existing API pattern: `GET /communities/:id/treasury` (addresses, owners, threshold, guard and module guard installed, paused/pausedUntil, per-token window usage or `limits: "off"`, balances), `GET /communities/:id/treasury/activity` (paginated inflows, spends, admin ops, policy changes), `GET /communities/:id/treasury/policy` (allowlists, call allowlist, caps, window params, effective values with "off" for unset). Handler unit tests per event.
- **S6 (Manager page)** Sections on the existing treasury route: **Custody** (Safe address with copy/explorer link, owners `[Timelock]` or admin owners, threshold, guard AND module guard installed with a warning banner when either slot `!=` the policy guard, or modules enabled), **Balances** (per allowed token, including the community token), **Limits** (per-tx cap and window cap per token, window spent with progress bar and reset time ONLY when active; otherwise the text "No spend limit configured (default)"; paused banner with `pausedUntil`), **Activity** (inflows, spends, admin ops with ETA and countdown, policy changes). "Treasury not yet governed" for admin-managed communities. Update the copy that says "Safe-ready transaction" / "not a wallet".
- **S7 (data layer and on-chain reads)** `hooks/useTreasury.ts`, `lib/economy/treasury.ts`; custody facts (owners, threshold, guard slot, module guard slot, modules) are read ON CHAIN so the page never depends only on the indexer; the indexer supplies history. Safe/guard addresses and canonical Safe constants come from the single constants file of SHI-245 S10.
- **S8 (wizard step UI)** `deploy-wizard.tsx`: `PROVISION_TREASURY_SAFE` step shows the Safe address, guard address, the read-only "Treasury Safe (created for you)" field, a "View in Safe{Wallet}" link, resume status copy, and the admin-owner signing hygiene warning (SHI-245 S9). Tests: `use-deploy-wizard-execution.test.tsx`, `use-deploy-resume.test.tsx`.
- **S9 (i18n)** ES and EN in `lib/i18n-economy-treasury.ts` (ES first, same file pattern); every new key in both languages (component tests in ES and EN).
- **S10 (authority)** Read-only for everyone; actions live in SHI-248; `lib/community-overview/authority.ts` gating for what is editable.

## Tasks (strict TDD)

Route: inline. Indexer slice is high risk (item 3: schema/event compatibility is always high in Shift) and its own commit; web slices are medium. Parallel writers are NOT used (shared `i18n` and `deploy-wizard.tsx`), unless the owner later splits indexer vs web into two sessions with disjoint surfaces (indexer `apps/indexer/**`; web `apps/web/**`), which is allowed because the surfaces are disjoint.

- **T0 Verify first** (S2). Determine the Ponder discovery pattern for per-community Safe/guard; confirm the v1.5.0 module-guard event name; write the finding in the Log. Risk: item 3.
- **T1 Indexer ABIs + schema + discovery** (S1-S4). RED: `check:events` for new handlers, schema smoke test for new tables, discovery test. Files: `apps/indexer/abis/*.json`, `ponder.config.ts`, `ponder.schema.ts`, `src/discovery/*`. Risk: item 3.
- **T2 Handlers** (S3). RED per event unit tests (inflow, spend with and without limits, pause, admin ops, owner/threshold/guard changes); `test/integration/safe-treasury.test.ts`. Files: `src/economy/safe-treasury-handlers.ts`. Risk: item 3.
- **T3 Endpoints** (S5). RED endpoint tests incl. limits "off". Files: `apps/indexer/src/api/**` (existing pattern), `src/economy/api-utils.ts`. Risk: item 3.
- **T4 Web data layer + page** (S6, S7, S9, S10). RED: extend `apps/web/tests/unit/economy/treasury.test.ts`; component tests for empty, paused, limits-off and healthy states in ES and EN; warning banners (guard mismatch, module guard mismatch, modules enabled, paused). Files: page, `treasury-panel.tsx`, `useTreasury.ts`, `lib/economy/treasury.ts`, `lib/i18n-economy-treasury.ts`. Risk: none (read-only UI) except shared i18n.
- **T5 Wizard step UI** (S8). Files: `deploy-wizard.tsx` and step components after SHI-245 T2 exists.
- **T6 Close**: ABIs copied, `check:events`, `check:compat`, RDD outcome and `Risk:` line, separate-session audit.

## Edit surfaces and integration seams

- Indexer: `apps/indexer/{abis,src/economy,src/discovery,ponder.config.ts,ponder.schema.ts,test}`; web: files listed above; no contract edits.
- Seam SHI-244: event list S18 and ABIs; seam SHI-245: constants file, `GuardSet` sequence, wizard session `{safe, guard}`; seam SHI-246: `RoleGranted/Revoked` for guardians; seam SHI-248: reuses `GET .../treasury`, `.../policy` for pre-flight data and the `SpendExecuted` link; seam SHI-294: `treasury_tx_builds` removal happens there and must not break the new endpoints (they do not read it); seam A4/SHI-319-320 (Manager commerce/token/investor and indexer economy fixes): the same indexer files (`treasury-handlers.ts`, `revenue-handlers.ts`) may be edited by those PRs: this issue adds a NEW file `safe-treasury-handlers.ts` to avoid collisions; the schema file is shared: rebase, additive only.
- The single redeploy needs: ABIs regenerated from the final contracts before indexer work starts (SHI-244 T9), the dynamic-discovery config reindexed from the new deploy block.

## Checks

- `pnpm --filter @shift/indexer run test:unit`, `run test:integration`, `run check:events`, `run check:compat`.
- `pnpm --filter @shift/web test:unit` (treasury, wizard, resume, i18n tests).
- QA (Base Sepolia): deploy through the wizard: the page shows the Safe, owners `[Timelock]`, threshold 1, guard and module guard installed; test USDC sent to the Safe appears in Balances and Activity within one indexer block; a spend moves the window bar only if limits are enabled, otherwise shows "no spend limit"; a guardian pause shows the banner and countdown; ES and EN complete.

## Open questions

- OQ1: Ponder factory pattern for per-community Safe discovery through `ModuleUpdated(treasuryVault)` (the event has the key and address; factory parameters cannot filter by key). Default: use the factory pattern on `ModuleUpdated` with a handler-level key filter (benign extra addresses) or the explicit registration table; decided in T0, no product decision needed.

## Risk

Risk: item 3 (indexer schema/event compatibility is always high-risk in Shift) for T0..T3; independent verifier required. Web slices: none beyond shared i18n. Independent audit of the contracts it reads is SHI-244 S21.

## Log

- L1 (2026-12-14, owner request via the parent session, verbatim excerpt): "Write the ODD feature documents (specs only, NO code changes) for the Safe treasury issues ... SHI-247 (indexer and Manager treasury page, wizard Safe step UI) ... Their Linear descriptions are the DEFINITIVE specs ... Owner decisions from 2026-12-14 that AMEND the issues ... where they conflict with the Linear text, they win" (decisions D1-D10 quoted above).
- L2 Sources: Linear SHI-247 (with the 2026-12-13 v1.5.0 update), SHI-244, SHI-245, `AGENTS.md`.
- L3 D4 effect: Limits section and `treasury_spend.windowCap` nullable (limits off by default).
- L4 Status: SPEC ONLY.
- L5 (2026-12-14, indexer pass): section A (indexer) is implemented in `odd/tasks/indexer-gap-fix.md`: new tables `treasury_safe`, `treasury_policy_event`, `treasury_spend`, `treasury_inflow`, `treasury_admin_op`, `treasury_pause`; endpoints `/treasury`, `/treasury/activity`, `/treasury/policy`; handlers in `apps/indexer/src/economy/safe-treasury-handlers.ts`. Deviations from the spec: the guard is discovered by indexing it on any address and trusting only the guard recorded from `TreasuryAdapter.GuardSet` (OQ1 resolved, a chained factory is not possible); `SafeSetup` is not indexed (owners and threshold are read on chain at registration); non-protocol ERC-20 inflows (USDC sent straight to the Safe) are not visible to the indexer. Section B (Manager) is untouched.
- L6 (2026-12-14, indexer review fixes): see `odd/tasks/indexer-gap-fix.md` L6-L8 and OQ6-OQ8. Notable: `limits` is `{enabled, tokens}`, `treasury_safe` reads go through `db.find({communityId})`, ERC-20 inflows for non-protocol tokens are still deferred (OQ6).
