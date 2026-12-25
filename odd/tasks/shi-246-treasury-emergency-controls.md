# SHI-246 Treasury emergency controls: guardian pause, governance veto and Safe recovery paths

- Objective: the role, membership, deploy wiring, governance templates, tests and runbook around the guard's pause and recovery primitives, so a community can freeze outflows in an emergency without being able to steal or freeze funds forever.
- Linear: SHI-246 (Feature, Medium, `domain:contracts`, `domain:treasury`). Branch: `feat/SHI-246/treasury-emergency-controls` from `ia/develop`, after SHI-244 (and SHI-245 for the deploy wiring). Mirror: Engram project `shift-desoc`, topic `odd/shi-246-treasury-emergency-controls/tasks`.
- Delivery strategy: `ask-on-risk`; work-unit commits of about 400 lines, high-risk units alone. Test runner: `forge test` (`pnpm forge:test`) and `pnpm --filter @shift/web test:unit`.
- Status: SPEC ONLY. The pause mechanism, cooldown, announce-then-execute and recovery primitives are implemented inside SHI-244 (`TreasuryPolicyGuard`); this issue owns the wiring and the runbook.

## Problem

The guard (SHI-244) exposes `pause()` for `TREASURY_GUARDIAN` or ADMIN, `unpause()` for ADMIN and the announce/cancel admin ops, but nobody is granted the guardian role at deploy, governance has no templates to manage guardians and there is no operational procedure for the emergencies the design targets (compromised destination, malicious queued proposal, stuck guard, compromised module, compromised guardian).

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

SHI-246 "Decisions (closed)" kept: a `TREASURY_GUARDIAN` role can pause outflows only; it can never unpause, never move funds, never change policy. Pause auto-expires after `TREASURY_PAUSE_SECONDS` (default 7 days); re-pause by a guardian is blocked for `TREASURY_REPAUSE_COOLDOWN` (default 3 days) so governance always has a window to act; governance (ADMIN) can pause at any time. Veto = the existing Timelock `cancel` on a queued proposal. Recovery uses announce-then-execute with `TREASURY_ADMIN_DELAY` (default 2 days) on top of the normal Timelock delay. Default guardians: the wizard grants `TREASURY_GUARDIAN` to the founding admin addresses; changed later through a normal role proposal; zero guardians is allowed (only governance can pause).

## Current state (verified)

- `contracts/libs/Roles.sol` ends at id 17 (`:25`); `access-matrix.json` `roles` also holds 1001. The role constant and matrix entries are created by SHI-244 T8 (seam resolution, SHI-244 Log L4); this issue does NOT re-add them.
- Role grants at deploy happen in `executeConfigureAccessPermissions` (`apps/web/lib/deploy/factory-step-executor.ts:1971`) and, for scripts, in `scripts/hardhat/community-deploy-lib.ts`. Guided templates live in `apps/web/lib/actions/guided-templates.ts`, `registry.ts`, `allowlist.ts`; role change UI in `components/roles/role-change-form.tsx` (VERIFIED existing files).
- With D1 there is no CommunityToken emergency withdrawal anymore (`executeEmergencyWithdrawal` removed by A1), so the runbook has NO token-emergency path; token-side emergency is only the A1/I25 pause of the token (SHI-284), documented as a separate switch.

## Scope

1. Deploy wiring: grant `TREASURY_GUARDIAN` to the guardian addresses (config, default = founders) in `executeConfigureAccessPermissions` and `community-deploy-lib.ts`; VERIFY checks the grants and that the Timelock keeps ADMIN; add the guardian list to the deployment config and review step.
2. Guardian management by governance: guided templates and registry entries for `grantRole`/`revokeRole(TREASURY_GUARDIAN)` (reusing `role-change-form.tsx`).
3. Tests: guardian pause semantics, veto, recovery, matrix and fixtures.
4. Runbook `docs/EN/guides/Treasury-Emergency-Runbook.md` + ES.

## Non-goals

Guard/adapter logic and the role constant (SHI-244); Safe provisioning (SHI-245); the emergency panel UI (SHI-248) and the page (SHI-247); a new veto mechanism (the Timelock `cancel` is used as is); token-side emergency functions (removed, D1).

## Specs

- **S1 (guardian default)** At deploy the wizard/script grants `TREASURY_GUARDIAN` to `config.treasuryGuardians`, default = the founder/admin addresses; an empty list is valid. The grant goes through AccessManager `grantRole(roleId, account, 0)` like the other roles. Test: web unit + `test/DeploymentRoleWiring.t.sol` (guardian can call `pause`, a stranger cannot).
- **S2 (guardian limits)** Foundry (inherits SHI-244 T4 cases and adds role-level ones): guardian can pause; guardian cannot `unpause`, cannot spend, cannot `setCallAllowed`, `announceAdminOp`, `setAllowedModule`, `bindTimelock`, or any ParamController key; pause blocks a queued spend but not inflows nor admin ops; auto-expiry and cooldown boundaries exact (block timestamp tests); governance (ADMIN) pause ignores the cooldown. Quote of the closed decision: "A `TREASURY_GUARDIAN` role can **pause outflows only**. It can never unpause, never move funds, never change policy."
- **S3 (veto)** A queued treasury spend proposal is removed by Timelock `cancel` (Governor/Timelock CANCELLER role) before execution; test with the real Governor and Timelock from SHI-244 T7 and the real Safe.
- **S4 (recovery)** Announce `setGuard(newGuard)` (and `setModuleGuard`, `enableModule`/`disableModule`, owner ops): cannot execute before ETA, executes within the 14-day grace, fails after; replacing a guard whose `checkTransaction` reverts on the spend path still works because the admin path reads no external contract (SHI-244 S13). Test with a guard-stub that reverts on adapter reads.
- **S5 (matrix and fixtures)** `access-matrix.test.ts` fixtures (`fixtures/access-matrix-before.json`), `permission-matrix.test.ts`, `timelock-surface.test.ts`, `access-inspection.test.ts`, and the `scripts/generate-draft-composer-allowlist.ts` output pass with the SHI-244 entries; `docs/EN/guides/Access-Role-Matrix.md` and `docs/permission-matrix.md` list the guardian role. This issue updates the fixtures/tests that SHI-244's entries make fail; the entries themselves are SHI-244.
- **S6 (templates)** `guided-templates.ts` + `registry.ts` entries: "Grant treasury guardian" and "Revoke treasury guardian" (target AccessManager, `grantRole/revokeRole` with the guardian role id resolved from the matrix, not hardcoded); `unpause` and `announceAdminOp`/`cancelAdminOp` templates belong to SHI-248 (emergency panel); this issue only exposes the registry entries they reuse. Test: template builds the exact calldata and passes the allowlist/timelock-surface tests.
- **S7 (VERIFY)** The VERIFY step (SHI-245 T5 file) checks: each configured guardian holds the role, no unexpected guardians beyond config, Timelock holds ADMIN in governance mode. Negative test: a missing grant fails VERIFY.
- **S8 (runbook)** `Treasury-Emergency-Runbook.md` (EN + ES) with the exact calls and expected events per scenario: (a) compromised allowlisted destination (`setDestinationAllowed(dest,false)` through a proposal; guardian `pause()` first; events `PolicyUpdated`, `TreasuryPaused`); (b) malicious proposal in the Timelock queue (`cancel`; event `CallCancelled`/Governor `ProposalCanceled`); (c) stuck guard (announce `setGuard` replacement: `AdminOpAnnounced`, wait `TREASURY_ADMIN_DELAY`, execute within 14 days: `AdminOpExecuted`, `ChangedGuard`); (d) module compromise (announce `disableModule`); (e) guardian compromise (`revokeRole`); (f) limits: how the community turns the optional limits on (`TREASURY_WINDOW_BPS`, per-token `TREASURY_WINDOW_ABS`, `capBps`) through ParamController/adapter proposals and that OFF is the default (D4); (g) off-ramp is a normal governance spend (D5), pointing to the SHI-324 playbook. States "independent audit required before any mainnet deployment" (D9). No token-emergency section (D1).

## Tasks (strict TDD)

Route: inline, sequential (shared `factory-step-executor.ts` single-writer rule with SHI-245). Tasks T1..T3 high risk (security roles, deploy flow), each own slice; T4 passive docs.

- [x] **T1 Role-level Foundry tests** (S2, S3, S4). RED first against the SHI-244 guard + real Safe harness: guardian/ADMIN matrix of calls, auto-expiry/cooldown boundaries, veto, recovery with a reverting guard stub. Files: `test/safe/TreasuryEmergency.t.sol`. Depends on SHI-244 T2..T7 merged. Risk: item 2.
- [x] **T2 Deploy wiring** (S1, S7). RED: `use-deploy-wizard-execution.test.tsx` / `communityDeployAuthorityMode.test.ts` expect the guardian grants and the VERIFY checks. Files: `apps/web/lib/deploy/{config,factory-step-executor,verification}.ts`, `scripts/hardhat/community-deploy-lib.ts`, `test/DeploymentRoleWiring.t.sol`. Order inside `factory-step-executor.ts`: SHI-245 T2/T3, then this T2, then SHI-245 T4 (single writer). Risk: item 5/2.
- [~] **T3 Templates (DEFERRED to the freeze gate, see L7) and matrix fixtures** (S5, S6). RED: template tests, fixtures and generated allowlist. Files: `apps/web/lib/actions/{guided-templates,registry,allowlist}.ts` (+ `allowlists/` generated), `apps/web/tests/unit/**` fixtures, `scripts/generate-draft-composer-allowlist.ts` output. Risk: item 3 (shared composer code, same caution as SHI-248).
- [x] **T4 Runbook and matrix docs** (S5, S8). EN + ES; structural readback (passive docs).
- **T5 Close**: record RDD outcome, `Risk:` line, separate-session audit before PR publication.

## Edit surfaces and integration seams

- Tests: `test/safe/TreasuryEmergency.t.sol`, `test/DeploymentRoleWiring.t.sol`; web `apps/web/lib/deploy/{config,factory-step-executor,verification}.ts`, `apps/web/lib/actions/**`, `apps/web/tests/unit/**`; scripts `community-deploy-lib.ts`; docs `docs/EN|ES/guides/Treasury-Emergency-Runbook.md`, `Access-Role-Matrix.md`, `docs/permission-matrix.md`.
- Does NOT edit: `Roles.sol`, `access-matrix.json` entries (SHI-244 T8), the guard, the adapter.
- Seam SHI-248: emergency panel uses the registry entries and role reads created here; seam SHI-247: guardian list appears in the page (read from AccessManager role members indexed or read on chain); seam A3 (SHI-284 pause on fund-handling modules): token pause is a different switch and is cross-linked in the runbook; seam A4 (SHI-324 off-ramp playbook): linked from the runbook.
- The single redeploy needs nothing extra beyond SHI-244's role id; guardian grants happen at deploy.

## Checks

- `forge test --match-path "test/safe/TreasuryEmergency.t.sol"`, `forge test --match-path "test/DeploymentRoleWiring.t.sol"`, then `pnpm forge:test`.
- `pnpm --filter @shift/web test:unit` (access-matrix, permission-matrix, timelock-surface, access-inspection, wizard execution tests).
- `pnpm hh:test` for `test/hardhat/communityDeployAuthorityMode.test.ts`.
- QA (Base Sepolia): guardian pauses and a queued spend reverts `PAUSED`; after 7 days or governance unpause spending works; guardian `unpause` and re-pause inside the cooldown revert; a queued malicious proposal is cancelled via the Timelock; guard rotation through an announced admin op.

## Open questions

- OQ1: where to read the guardian list on the Manager side (on-chain role member enumeration may not exist in AccessManager). Default: index `RoleGranted`/`RoleRevoked` events (SHI-247 table) and show a note that the list is derived. No blocker for this document.

## Risk

Risk: item 2 (security roles/guards) for T1/T2; item 3 (shared composer code) for T3. Independent verifier required for the feature; native review likely due per work-unit commit. Independent audit required before any mainnet deployment (guard and adapter, SHI-244 S21).

## Log

- L1 (2026-12-14, owner request via the parent session, verbatim excerpt): "Write the ODD feature documents (specs only, NO code changes) for the Safe treasury issues ... SHI-246 (guardian role, wiring, emergency runbook) ... Their Linear descriptions are the DEFINITIVE specs ... Owner decisions from 2026-12-14 that AMEND the issues ... where they conflict with the Linear text, they win" (decisions D1-D10 quoted above).
- L2 Sources: Linear SHI-246, SHI-244, `AGENTS.md`, shared notes `safe-treasury-consolidated-spec.md`.
- L3 Seam resolution: Linear SHI-246 scope item 1 (add the role to `Roles.sol` and the matrix) is consumed by SHI-244 T8 to avoid two writers on the same files; this issue keeps deploy grants, templates, fixtures, runbook.
- L4 D1 effect: no token emergency withdrawal exists; the runbook does not describe one.
- L5 Status: SPEC ONLY.
- L6 (2026-12-14, implementation) T1, T2, T4 DONE. T1: `test/safe/TreasuryEmergency.t.sol` (6 tests: guardian can only `pause`; cannot touch adapter policy, ParamController or funds; pause does not block announced admin ops; revoked guardian loses the power). Cooldown/expiry boundaries (SHI-244 `TreasuryGuardPause.t.sol`), veto (`TreasuryGovernanceFlow.t.sol::testTimelockCancelIsTheVeto`) and recovery with reverting externals (`TreasuryGuardAdminOps.t.sol::testBrokenGuardCanStillBeReplacedWhenExternalsRevert`) already exist and are not duplicated. T2: `treasuryGuardians?: string[]` in `CommunityDeployConfig` (default founder, empty list valid) with `resolveTreasuryGuardians`, grants in `wireCommunityRoles`, `verifyCommunityDeployment(..., treasuryGuardians?)` fails on a missing grant; web executor grants the role to the deployer plus founder wallets through the bootstrap `roleGrants` (`treasuryGuardianAddresses`). Hardhat `communityDeployAuthorityMode` 11/11 passing, web `tests/unit/lib/deploy` + `lib/actions` 208/208. T4: `docs/EN|ES/guides/Treasury-Emergency-Runbook.md` (scenarios a-g, audit notice, no token-emergency path). Not done: the web VERIFY step does not check guardian grants (the executor has no per-grant verification today; listed for freeze/SHI-248). Honest note: the RED for T2 was the new hardhat test calling the missing `resolveTreasuryGuardians` (compile failure), not a separate run.
- L7 T3 DEFERRED (templates "Grant/Revoke treasury guardian" and fixtures): templates depend on the committed allowlist/crucial-flows catalog regenerated from the bundled ABIs at the freeze gate (`pnpm generate:composer-allowlist`), plus `lib/roles/roles.ts` `ACCESS_ROLE_IDS` and i18n labels for role 18 (role-change form). Listed under "Integration wiring needed at freeze".
