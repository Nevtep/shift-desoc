# SHI-238 Members propose valuable actions; governance needs one activation proposal
Branch imp/SHI-238/va-member-propose (PR against ia/develop). Runner: Foundry (contracts), Hardhat (deploy lib), vitest (web), indexer unit + `check:events`/`check:compat`. Delivery: work-unit commits, one PR.
Risk: item 2/3 (contract change, authority wiring in access matrix, ABI consumed by indexer and wizard). Independent verifier required.

## Specs
- S1 "Anyone eligible (for example members, per the membership credential) can call `proposeValuableAction` and it only creates a pending action. Governance then needs exactly one proposal that calls `activateFromGovernance` for that pending action. One valuable action = one governance proposal." Decision 2026-12-12 (user): eligible = "cualquier miembro", checked in the contract as a positive `MembershipToken` balance of the caller. `proposeValuableAction` stops being `restricted`.
- S2 Spam bounds (user: "Sí, así"): a cap of pending actions per proposer (default 3), a pending expiry (default 30 days), both read from ParamController per community so governance can tune them; no deposit.
- S3 Cancellation (user: "Sí, así"): the proposer can cancel their own pending action at any time; anyone can cancel it once expired; governance can reject it before expiry (restricted); `activateFromGovernance` on an expired pending action reverts.
- S4 Signatures and events (user: "Mantener firmas"): keep `proposeValuableAction(params, proposalRef)`, `activateFromGovernance(id, proposalRef)`, and the events `ValuableActionCreated` and `ValuableActionActivated` unchanged; `proposalRef` stays an opaque single-use tag. Pending params stay immutable until activation (`update` remains restricted). New cancel/reject paths add new events only.
- S5 Authority wiring stays in one place: `apps/web/lib/deploy/access-matrix.json` drops `proposeValuableAction` from the restricted list and adds the new restricted function(s); `verify-access-wiring.mjs`, Hardhat `wireCommunityRoles`, the wizard handoff and the generated allowlist follow from it. Admin-managed vs governance-managed lifecycle stays distinct (activation caller is the admin in admin-managed mode and the timelock in governance-managed mode).
- S6 Manager: members propose from the existing valuable-actions creation form (`draft-create-form.tsx` with `ValuableActionParamsForm`, SHI-237), which sends the member's own `proposeValuableAction` transaction instead of handing off to a governance proposal; the composer no longer exposes `proposeValuableAction` (SHI-237 follow-up PR removes the `var.proposeValuableAction` JSON template); the governance composer template becomes "Activate valuable action" (picks a pending action, sends only `activateFromGovernance`); pending actions list with proposer, expiry and cancel buttons; EN/ES strings; docs EN/ES updated (`docs/EN|ES/contracts/ValuableActionRegistry.md`, Architecture).
- S7 Indexer projects the new cancel/reject events and pending/expiry state without breaking existing event compatibility.

## Findings (L2)
- Today `proposeValuableAction` and `activateFromGovernance` are both `restricted` (`contracts/modules/ValuableActionRegistry.sol`), so a governance-managed community needs two proposals per action. The access matrix lists both.
- `proposeValuableAction` is `payable` and unused as such: assumption, make it nonpayable (selector unchanged, ABI JSON changes). Flag in the PR.
- Membership token address must come from `communityRegistry.getCommunityModules(communityId)` (to verify during T1); the registry has no direct reference today.
- ParamController keys are `keccak256("NAME")` constants with per-community values; new keys needed: pending cap and pending expiry, with defaults when unset so existing communities behave.
- Behavior change to call out in docs: a community that wants the old "governance proposes" flow can set the pending cap to 0.

## Tasks
- [x] T1 (S1,S2,S3,S4) Foundry tests first, then `ValuableActionRegistry`: member check, pending bookkeeping per proposer, cap and expiry from ParamController, cancel and reject, expired activation revert; params keys and defaults.
- [x] T2 (S5) Access matrix, `verify-access-wiring`, Hardhat wiring and artifacts (`copy-web-deploy-artifacts`, ABI copies), allowlist generator; deploy-authority tests.
- [x] T3 (S7) Indexer: handlers and schema for cancel/reject and pending state; `check:events`, `check:compat`.
- [x] T4 (S6) Manager: member propose form, activate-only governance template, pending list, i18n EN/ES, tests.
- [x] T5 (S6) Docs EN/ES, Architecture, role matrix guide.

## Checks
`pnpm forge:test`, `pnpm cov:gate`, `npx hardhat test test/hardhat/*`, `pnpm --filter @shift/indexer run test:unit check:events check:compat`, `pnpm --filter @shift/web test:unit`, `node scripts/copy-web-deploy-artifacts.js --check`.

## Open questions
- None blocking. Assumption to confirm in review: nonpayable `proposeValuableAction`.

## Log
- L1 Original request (2026-12-12): "es como que en una comunidad con gobernanza hay que hacer primero una propuesta para proponer la acción valorable y después una propuesta para activar la acción valorable. Eso está medio raro, es como que cualquiera tendría que poder llamar a propose valuable action y la propuesta es para activarla".
- L2 Decisions by the user: "Sí, cualquier miembro"; spam bounds "Sí, así"; cancellation "Sí, así"; "Mantener firmas".
- L3 2026-12-13: SHI-237 session found the valuable-actions screen already has the creation form and hands off to governance through a draft; the composer's propose template is being removed. S6 updated to reuse that form as the member entry point.
- L3 Implementation decisions (2026-12-13), all within S1-S7:
  - Bootstrap and admin/governance proposals need a path that is not member-gated, so a new restricted `proposeValuableActionByAuthority(params, proposalRef)` shares the internal `_propose`; no cap, no expiry, no proposer. `BootstrapCoordinator` now borrows its role. `proposeValuableAction` keeps its signature and event and becomes nonpayable.
  - ParamController returns 0 for unset keys, so 0 means "use the default" (cap 3, expiry 30 days). The L2 finding "set cap to 0 to restore the old flow" does not hold; there is no off switch for member proposals in this issue.
  - S7: expiry is not in the (unchanged) events; the indexer projects `status` (pending/active/inactive/cancelled/rejected), `proposer`, `cancelledAtBlock`, `rejectedAtBlock`; the Manager reads `pendingProposer`/`pendingExpiresAt` on chain, which is canonical.
  - S6: the SHI-237 typed form (`ValuableActionParamsForm`) was reverted on ia/develop, so the member form is the existing `ValuableActionForm` in the valuable-actions admin panel (create flow), which already sends the connected wallet's own tx. The governance composer drops its "create" branch and keeps the activate template.
  - Gas: `VerificationLayerFactory` core step went from 10,018,511 to the value recorded in the PR (budget 12,500,000, CI about 9% above local).
