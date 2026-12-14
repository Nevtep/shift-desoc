# SHI-301 One write-surface pattern for authority modes (direct, proposal, or disabled with a reason)

- Objective: every Manager write goes through one shared hook `useWriteSurface` that decides direct call, governance proposal, or disabled-with-reason from the contracts, never from a mode switch.
- Linear: SHI-301 (I15; findings F-01..F-08, R-02; decision S5). Branch: `imp/SHI-301/write-surface` from `ia/develop`.
- Delivery strategy: `ask-on-risk`; hook + registry first (T1-T3, own commit), then one commit per migrated surface group (T4-T8) to keep each slice near 400 changed lines.
- Test runner: `pnpm --filter @shift/web test:unit` (vitest). Strict TDD. No contract, ABI or indexer change.
- Status: SPEC (no code changed by this document).

## Problem (verified against `ia/develop` e5c01ca)

- F-07: three divergent UI patterns for the same decision: `ModuleCallForm` (apps/web/components/admin/module-call-form.tsx:53-175), `useModuleAdminAuthority`/`useModuleExecutor`/`useModuleGovernanceProposal` (apps/web/hooks/useModuleAdmin.ts:34-130), and `useValuableActionAuthorityMode` (apps/web/hooks/useValuableActionAuthorityMode.ts:20-125).
- F-01/F-04: `ModuleCallForm` falls back to a governance draft whenever `canCall` is not immediate (:103-125); disabled reason covers only a missing module or wallet (:90-93), so in Admin-managed a wallet without the role is offered "create proposal" that no timelock can execute.
- F-08: `ModuleCallForm` direct path calls `writeContractAsync` without `simulateContract` (:104-106).
- F-02: `RoleChangeForm` simulates but never reads `canCall` (apps/web/components/roles/role-change-form.tsx:91-111) and has no draft path for AccessManager.
- F-03: `CommunityTokenPanel` passes `target`/`accessManager` to the generic form (apps/web/components/economy/community-token-panel.tsx:44-52) but `communityToken` and `accessManager` are not proposal targets: `AllowlistTargetId` (apps/web/lib/actions/allowlist.ts:4-23) and `TARGET_DEFINITIONS` (lib/actions/registry.ts:~28) lack both, so only raw calldata is possible.
- F-05: the Params banner is derived from one setter only (apps/web/components/params/params-panel.tsx).
- F-06: valuable-action create/edit hard-codes `hasGovernancePath: true` (apps/web/components/valuable-actions/valuable-action-admin-panel.tsx:129,137) and `hasDirectWrite: true` for create (:128).
- R-02: once a timelock is registered, `CommunityRegistry` metadata/parent writes require the timelock (contracts/modules/CommunityRegistry.sol:326-342 `_requireCommunityTimelock`) and `ParamController` writes too (contracts/modules/ParamController.sol:115-127; before wiring a bootstrap authority may write), yet the Manager offers a direct write in Admin-managed.

## Scope

New hook and decision function; migrate every Manager write surface that calls a restricted function; extend the proposal target registry; params banner; valuable-action create.

## Non-goals

- A mode switch of any kind. Owner: "Manager has NO mode switch".
- F-09 delayed grants (schedule/execute flow) = backlog SHI-305. F-10 "move to governance" action = backlog SHI-304. `delayed` is treated as not-direct and the surface says "delayed grant: not supported yet".
- New roles, contract changes, indexer changes.
- Role matrix content (SHI-233 owns the single-source matrix); this issue only consumes it for role names.

## Specs

- S1. Owner decision S5: "Manager write surfaces: Admin-managed = direct call when the wallet can call; Governance-managed = the same action creates a proposal; disabled with a reason otherwise." Issue: "A shared `useWriteSurface` for every Manager write ... Simulate before write everywhere".
- S2. Pure decision function `decideWriteSurface(input) -> {kind:"direct"} | {kind:"proposal", proposer?} | {kind:"disabled", reason, roleId?}` (no React, unit-testable), input = `{ walletConnected, moduleResolved, walletCanCall: 'verified'|'delayed'|'unauthorized'|'unavailable'|'unknown', executorCanCall: same-set (AccessManager `canCall(timelock, target, selector)`), governorPresent, registryTimelockGate: 'none'|'timelock-required' , requiredRoleId? }`. Table (each row is a test):
  1. wallet not connected -> disabled "Connect a wallet".
  2. module/target unresolved -> disabled "This module is not available for this community".
  3. `registryTimelockGate = timelock-required` (R-02: registry metadata/param writers) -> proposal if governor present, else disabled "Writes go through the community timelock; no governor is registered"; never direct.
  4. `walletCanCall = verified` -> direct.
  5. `walletCanCall = delayed` -> disabled "Delayed grant: scheduling is not supported yet" (SHI-305).
  6. wallet cannot call AND governor present AND `executorCanCall = verified` (the timelock can execute this selector) -> proposal.
  7. wallet cannot call and the timelock cannot either (Admin-managed, F-01) -> disabled "needs role X" where X is the role name from `AccessManager.getTargetFunctionRole(target, selector)` mapped through the role matrix; if the role id cannot be read, "needs the role that guards <function>".
  8. any `unknown`/`unavailable` read -> disabled with "Checking authority..." then "Authority could not be verified" (fail closed; same as `mapCanCallToDirectAuthority`, useValuableActionAuthorityMode.ts:117).
- S3. `useWriteSurface({communityId, target: ActionTargetId | module key, functionName, abi})` returns `{surface, isChecking, execute(args, summary), prepareProposal(args, summary)}`. `execute` always simulates before sending (`publicClient.simulateContract` with the connected account) and surfaces `shortMessage` as the reason; `prepareProposal` persists the draft with the existing `persistModuleCallDraft`. Direct and proposal paths share one confirmation/error message set (i18n EN/ES).
- S4. Reads: wallet `canCall` reuses `useModuleCallAuthority` logic (apps/web/hooks/useModuleCallAuthority.ts) as the only implementation (the duplicate in `useModuleAdminAuthority` and `useVerifierAdmin` collapses into it); the executor check reuses the same read with `timelock` from `useCommunityModules`. Selectors via `resolveFunctionSelector` (lib/admin/module-call).
- S5. Proposal allowlist: add `communityToken` and `accessManager` to `AllowlistTargetId`, `TARGET_DEFINITIONS` (registry.ts) with ABIs `CommunityToken.json` and the AccessManager ABI already bundled (`SHIFT_ACCESS_MANAGER_ABI`, lib/deploy/compiled-abis), and regenerate/extend `allowlists/base-sepolia-v1.json` (+ `.meta.json`) with the restricted signatures of both targets via `scripts/generate-draft-composer-allowlist.ts`; target resolution (`lib/actions/target-resolution.ts`) resolves them from `useCommunityModules`. The allowlist hash test (existing) is updated, not bypassed.
- S6. F-02: `RoleChangeForm` (grant/revoke on AccessManager and on CommunityRegistry roles) uses `useWriteSurface` with `accessManager` as target; the Governance-managed result is a stored proposal draft (target `accessManager`).
- S7. F-03: `CommunityTokenPanel` actions (pause, mint-to if present, redeem config, treasury) use `useWriteSurface` with target `communityToken`; QA wording: "role changes and community-token admin work in both modes".
- S8. F-04/F-08: `ModuleCallForm` is rewritten on top of `useWriteSurface`; the other surfaces that use `useModuleAdminAuthority`/`useModuleExecutor`/`useModuleGovernanceProposal` (apps/web/hooks/useModuleAdmin.ts consumers: cohorts, credentials, positions, treasury adapter, marketplace/housing admin, params) migrate; the old three hooks are deleted or reduced to thin wrappers marked deprecated within the same PR (no parallel patterns left).
- S9. F-05: the Params banner states the real situation per the decision function applied to the group setter being edited AND to the community: "Direct edit allowed", "Changes go through a governance proposal", "Disabled: needs role X"; it no longer derives from one setter.
- S10. F-06: valuable-action create/edit/activate use `useWriteSurface` instead of hard-coded `hasDirectWrite: true`/`hasGovernancePath: true`; `evaluateValuableActionAuthorityMode` becomes a thin adapter or is removed with its tests moved.
- S11. R-02: registry metadata (settings page) and ParamController writes consult `registryTimelockGate`: read `CommunityRegistry.getTimelock(communityId)` (ParamController.sol:118 uses the same read); if nonzero -> row 3 of S2.
- S12. Every disabled state shows its reason in text (not color only) and is reachable by keyboard; unit tests assert the reason strings for rows 1-8 in EN and ES.

## Tasks

- T1 (S2). Failing table-driven tests for `decideWriteSurface` (`apps/web/lib/admin/write-surface.test.ts`) then implementation. Route: inline. Risk: item 2 (authority UX; no contract change) -> medium; own commit.
- T2 (S3, S4). `useWriteSurface` with mocked public client tests (simulate-before-write, revert reason, delayed). Inline.
- T3 (S5). Extend allowlist types/registry/JSON and target resolution; update the allowlist hash tests. Inline. Risk: item 3-adjacent (proposal target contract) -> medium; check `apps/web/tests/unit/lib/actions`.
- T4 (S8). Migrate `ModuleCallForm` and its callers; delete `useModuleAdmin.ts` trio when no caller remains. Inline, own commit.
- T5 (S6). `RoleChangeForm` migration + AccessManager draft path.
- T6 (S7). `CommunityTokenPanel` migration.
- T7 (S9, S11). Params panel banner and registry/settings gate.
- T8 (S10). Valuable-action admin panel.
- T9 (S12). i18n EN/ES strings and parity test.
- T10. QA text for Linear; update `AGENTS.md`-referenced docs only if a doc names the old hooks (grep `useModuleAdmin` in docs/).

Edit surfaces (declared; this issue owns them, other issues must not edit them in parallel): `apps/web/hooks/useWriteSurface.ts` (new), `apps/web/lib/admin/write-surface.ts` (new), `apps/web/hooks/useModuleAdmin.ts`, `useModuleCallAuthority.ts`, `useValuableActionAuthorityMode.ts`, `useVerifierAdmin.ts`, `apps/web/components/admin/module-call-form.tsx`, `apps/web/components/roles/role-change-form.tsx`, `apps/web/components/economy/community-token-panel.tsx`, `apps/web/components/params/params-panel.tsx`, `apps/web/components/settings/settings-panel.tsx`, `apps/web/components/valuable-actions/valuable-action-admin-panel.tsx`, `apps/web/lib/actions/{allowlist,registry,target-resolution}.ts`, `apps/web/lib/actions/allowlists/base-sepolia-v1*.json`, `apps/web/lib/i18n.ts` (additive keys only). Downstream: SHI-319 (and every new Manager write) must use `useWriteSurface`, so SHI-319 T1+ starts after this issue's T3.
Dependencies: none (can start now). Contracts: none.

## Checks

- `pnpm --filter @shift/web test:unit`
- `pnpm --filter @shift/web test:e2e` only if a surface is already covered by the Playwright scaffold (apps/web/tests/e2e/fixtures.ts); otherwise unit coverage is the gate.
- `node apps/web/scripts/verify-access-wiring.mjs` (allowlist/wiring check named in the runbook section 1).
- QA (Base Sepolia): Admin-managed community, a wallet without the role sees "disabled: needs role X"; the admin wallet writes directly with a simulation; in a Governance-managed community the same buttons create a proposal draft; grant/revoke a role and pause the community token in both modes.

## Open questions

- None blocking. Default for row 7 role names: use the role matrix labels from SHI-233 (apps/web/lib/...role matrix); if the AccessManager read of `getTargetFunctionRole` fails, show the generic reason.

## Log

- L1 (2026-12-14, owner request via triage): "A shared `useWriteSurface` for every Manager write: Admin-managed = direct call when the wallet can call (`canCall`); Governance-managed = the same action creates a proposal; disabled with a reason otherwise. Simulate before write everywhere; add `communityToken` and `accessManager` to the proposal allowlist (lib/actions/registry.ts); Params banner from the real mode; valuable-action create stops hard-coding `hasGovernancePath: true`; when a timelock is registered the Manager offers the proposal path (or disables with a reason) for registry metadata and ParamController writes." Findings F-01..F-08, R-02. Backlog: F-09 -> SHI-305, F-10 -> SHI-304.
- L2 (2026-12-14): grounded in the file:line references above (all verified by reading); the exact set of consumers of `useModuleAdmin` is to be enumerated by grep in T4 (inferred ~10 surfaces).
