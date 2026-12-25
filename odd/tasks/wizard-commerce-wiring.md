# Wizard commerce wiring, SHI-303 treasury input, SHI-327 prerequisites

Branch `fix/wizard-commerce-wiring` from `ia/develop`; delivery `single-pr`; runners: `pnpm --filter @shift/web exec vitest run tests/unit/lib/deploy`, `pnpm deploy:rehearse`, `npx hardhat test test/hardhat/...`.

## Specs

- S1 "The web deploy wizard does not wire commerce: it never calls marketplace.setCommunityActive, setCommunityToken, revenueRouter.setSupportedToken, and there is no step for CommerceDisputes setDisputeReceiver / setArbitrator, so dispute finalize/cancel reverts NoReceiver. Wire it in the wizard (and match scripts/hardhat), add verification checks."
- S2 "For the arbitrator, follow what the contracts and Linear SHI-295/SHI-290 require (it is optional per the spec; do not invent one)." Acceptance (SHI-295 S12): optional `setArbitrator`, default none; no jury role for CommerceDisputes.
- S3 "Fix the stale setJuryConfig row in apps/web/lib/deploy/access-matrix.json."
- S4 "SHI-303: remove the editable \"Treasury vault\" input that is silently ignored."
- S5 "SHI-327: R-04 zero-token warning also in admin-managed".
- S6 "R-07 role 16 kept on the admin wallet plus verification checks".
- S7 "update the runbook docs EN/ES for anything you change" and add the manual steps to wire the already deployed community (id 1) to the runbook.

## Tasks

- [x] T1 (S1-S3, S7) commerce wiring: wizard, hardhat lib, verification, runbook. Inline. Commit 374e99a.
- [x] T2 (S4) treasury vault input. Inline. Commit d9aab05.
- [x] T3 (S5-S7) zero-power warning, role 16, checks, runbook. Inline. Commit fc969ba.

## Log

- L1 (2026-12-14) Request, verbatim: see S1-S7. "The owner already deployed a community (id 1) with these gaps: give in your report the exact manual steps (Manager screen or cast command, without any private key) to wire that existing community, and add them to the runbook." "No transactions on real networks (local hardhat only)."
- L2 Verified against code: the wizard does send `setCommunityActive`, `setCommunityToken` and `setSupportedToken(<USDC>)` through `BootstrapCoordinator._applyRuntimeBootstrap` (contracts/core/BootstrapCoordinator.sol). The real gaps, in wizard and script alike, are `setSupportedToken(<community token>)` (purchases revert `RoutingUnavailable`, Marketplace `_requirePurchasable`) and, in the wizard only, `setDisputeReceiver` and the optional arbitrator.
- L3 (2026-12-14) Evidence: RED observed before each implementation. `vitest run tests/unit/lib/deploy tests/unit/components/home` green; `hardhat test test/hardhat/*.test.ts` 44 passing; `pnpm deploy:rehearse` OK. `vitest run tests/unit`: 1372 passing, 5 failing in files outside the edit surfaces (planned transaction counts grew).
- L4 Coordinator: leave `apps/web/tests/unit/components/deploy-*.test.tsx` untouched and report the failures; the coordinator updates them.
- L5 `DeployConfigForm` (the form with the vault input) is not imported by any route; the wizard uses `DeployConfigSteps`.
- L6 Pending: parent runs the independent verifier (high-risk items 2 and 5); the 5 assertions above.
