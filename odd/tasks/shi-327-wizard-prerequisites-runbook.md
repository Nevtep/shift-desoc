# SHI-327 Wizard prerequisites and runbook update (run once after the redeploy)

- Objective: the wizard warns about missing prerequisites (R-04), the Admin-managed path leaves the admin wallet holding role 16 (R-07), and the Base Sepolia validation runbook is rewritten for the new model and executed once on the final deployment.
- Linear: SHI-327 (I24; findings R-04, R-07, runbook section 4.6; decisions S5, S9, S17). Branch: `imp/SHI-327/wizard-prereqs-runbook` from `ia/develop`; the code part (T1-T5) can be cut early, the runbook rewrite and run (T6-T9) only after the dependencies below.
- Delivery strategy: `ask-on-risk`; code slice (wizard + script) first, then docs slice (EN + ES runbook), then the run record.
- Test runner: `pnpm --filter @shift/web test:unit` (deploy config/executor tests under apps/web/tests/unit/lib/deploy/), `forge test` only as part of runbook section 1 (not changed here). Strict TDD for T1-T5.
- Status: SPEC (no code changed by this document).

## Problem (verified in code and docs on `ia/develop` e5c01ca)

- R-04: an Admin-managed community has zero voting power unless an initial token amount was minted. `validateFounderSetup` only errors when an amount is missing in Governance-managed mode or when founders/amount are inconsistent (apps/web/lib/deploy/config.ts:60-84); an Admin-managed deploy with no founders and no amount passes silently and the community can never reach governance later (the handoff script refuses `totalSupply == 0`, runbook 2.0).
- R-07: runbook step 2.3.9 needs role 16 (`CREDENTIAL_MANAGER_APPROVER_ROLE = 16`, contracts/libs/Roles.sol:24) which the founder/admin lacks. The script grants role 16 to the signer only temporarily and revokes it right after (scripts/hardhat/community-deploy-lib.ts:1133-1144); the wizard's Admin-managed finalization (apps/web/lib/deploy/factory-step-executor.ts:2724-) grants it only to the coordinator-bootstrapped founder through `bootstrapMembership` (`approverRole`, :2450,:2468), not as a standing role of the admin wallet.
- The runbook (docs/EN/guides/BaseSepolia-Admin-Validation-Runbook.md, mirrored in docs/ES/guides/) predates the owner decisions: it describes unbacked tokens (section 0.1 table row 2.4.1), `routeRevenue` by an EOA (2.4.3), seller-only offers and settle (2.5.2), commerce jury (0 item 3, 2.5.3), `stakeForUnit` (0.1), host-created units (2.5.4), and has no Admin-managed variant after 2.1.5, no Gov-only marks, and no activation step in 2.3.1 (R-08).
- Wallet/token requirements were fixed in docs by PR #173 (section 0.1 exists); this issue keeps and updates them for the new token model, it does not redo them.

## Scope

1. Wizard: warn (or require) initial tokens in Admin-managed mode.
2. Wizard and script: grant role 16 to the admin wallet and keep it.
3. Runbook EN and ES rewritten per triage section 4.6; executed once at the end of the fix pass.

## Non-goals

- Automating the runbook, testnet funding scripts (SHI-278, backlog: "do not build it").
- Safe provisioning and the Safe-treasury wizard rule (SHI-244..248, SHI-303); delayed grants (SHI-305); "move to governance" UI (SHI-304).
- Running the runbook before the redeploy: owner decision S9: "Do NOT run the full manual runbook now; run it once after the fix pass and the final redeploy".
- Changing contracts or role ids (role 16 is an existing role; no new sub-roles, S5).

## Specs

- S1. R-04 (owner finding wording): "wizard warns or requires initial tokens in Admin-managed (no contract change)". Default chosen here (see Open questions): in Admin-managed mode with no founder wallets and no initial token amount the wizard shows a blocking-until-acknowledged warning: "This community will have zero voting power. It can never be handed to governance until a founder receives tokens." The warning is dismissed by an explicit checkbox; entering founders + amount removes it. Governance-managed behavior is unchanged (already requires founders and amount). Validation lives in `validateFounderSetup`/`validateDeploymentConfig` (config.ts) as a typed warning, not an error, and is covered by `apps/web/tests/unit/lib/deploy/config.test.ts`.
- S2. R-07 (owner finding wording): "grant role 16 to the admin wallet in the admin-managed wizard/script (existing role, no contract change)". After an Admin-managed deploy (wizard `executeAdminManagedFinalization` and `scripts/hardhat/post-deploy-role-wiring.ts`/`community-deploy-lib.ts` flow) the admin wallet holds AccessManager role 16 with delay 0, and it still holds it after the community-member bulk grant (the script's temporary grant/revoke at community-deploy-lib.ts:1133-1144 must not revoke a role the admin already held: record `hadApprover` and only revoke when the script itself granted it AND the signer is not the admin wallet). In Governance-managed mode nothing changes (the timelock holds role 16 via the existing handoff, community-deploy-lib.ts:1187-1195). Position approval still needs ADMIN, not role 16 (note in the runbook).
- S3. `verify-community-deployment.ts` (scripts/hardhat) and the wizard on-chain verification snapshot (apps/web/lib/deploy/verification.ts) check role 16 for the admin wallet in Admin-managed mode and report it; absent role 16 is a failed check with the exact `grantRole` command in the message.
- S4. Runbook rewrite, per triage section 4.6, step by step (each bullet is a doc acceptance criterion):
  1. Add an "Admin-managed variant" after 2.1.5 and mark Gov-only steps with a `[Gov-only]` tag in the Step column.
  2. 2.1.3/2.1.5 and 2.1.7 (R-02, R-03): metadata/param writes become proposals when a timelock is registered (SHI-301 behavior); 2.1.7 pass text says the UI relabels to the proposal path or is disabled with a reason, matching the real behavior.
  3. 2.1.6 handoff is described as the Admin -> Governance transition (the script `handoff-community-governance.ts` is the path; UI button is backlog SHI-304).
  4. 2.2.2 requires initial tokens or documents the warning of S1 (R-04). 2.2.4/2.2.5 are `[Gov-only]` (R-01: the Governor cannot queue/execute in Admin-managed on a wizard deploy, by design).
  5. 2.3.1 gains the activation step (R-08: creating a valuable action leaves it pending until activated).
  6. 2.3.9: grant role 16 to the admin wallet first (S2) and a course verifier approves its own course (R-07, S14); position approval needs ADMIN.
  7. 2.3.2/2.3.3: add "press Draw jury" (SHI-299) and for 2.3.5 the appeal panel steps (SHI-309).
  8. 2.4.1/2.4.2 rewritten for the reserve-only backed token (no surplus, no `depositToTreasury`/`withdrawFromTreasury`), atomic mint+pay and investor entry = USDC straight to the community Safe (or the cohort escrow with staged release, SHI-293) plus SBT weight (S2, S3); the Safe redeems the community tokens it receives from the RevenueRouter via `CommunityToken.redeem`; remove every unbacked-token branch and the `backingMode` cast call in section 0.1.
  9. 2.4.3 replaced by "buy an offer, then claim" (R-05, S1): revenue is exercised by buying, never by a manual `routeRevenue`.
  10. Treasury steps use the Safe (S17) once SHI-244..248/SHI-303 landed: spending USDC out of the Safe is a governance spend proposal executed through the Timelock and the Safe (SHI-248); Safe spend limits are optional and OFF by default, so the staging run needs no window overrides; until then the run records the staging treasury as "staging only, not launchable".
  11. 2.5.1 offers are created by admin or proposal only (S1). 2.5.2 purchase in community tokens (mint+pay), settle by anyone after the window (D-02/SHI-290). 2.5.3 disputes: with a mock/test arbitrator set in the wizard a ruling refunds the buyer or settles for the community; without an arbitrator only the offer refund policy applies (P-01, S12). 2.5.4 unit created by governance/admin, reservation through the Marketplace (S4). 2.5.5 guest cancels from the Manager button.
  12. New steps: pause/unpause a fund module (S16) and voting-cap rejection at mint/transfer (S11), once those contract issues are on `ia/develop`.
  13. Section 0 and 0.1: wallets/tokens table re-derived from the new steps (who needs USDC, who needs community tokens), preconditions list the contract wiring that must hold after the redeploy (remove the jury `setJuryConfig` item, add the optional arbitrator); section 5 "Known gaps" refreshed; the status line says the runbook runs ONCE after the redeploy and the Safe.
  14. Automation pointer: "Automating the funding is tracked in SHI-278" stays; nothing is automated here.
- S5. The same rewrite is applied to `docs/ES/guides/BaseSepolia-Admin-Validation-Runbook.md` (Spanish, neutral register). A grep-based test or script check (`rg -n "backingMode|stakeForUnit|setJuryConfig|routeRevenue" docs/EN/guides/BaseSepolia-Admin-Validation-Runbook.md docs/ES/guides/...`) returns no match for removed concepts.
- S6. Execution (single run): after the redeploy R1 + Manager M1 + dispute D1 + Safe, an operator follows the rewritten runbook end to end on a fresh deployment; the run log lists every step result, tx hashes, balances before/after, and each failed step as a Linear issue (runbook section 4 evidence). Result recorded in this document's `## Log` and in Linear. Wallet keys never recorded.
- S7. Interim treasury note: until SHI-303 lands the run uses the deployer EOA as treasury and records "staging only, not launchable".

## Tasks

- T1 (S1). Failing config tests for the Admin-managed zero-voting-power warning, then implementation (config.ts warning type; `deploy-config-steps.tsx` founders step shows it with the acknowledge checkbox; i18n EN/ES in `apps/web/lib/i18n-deploy*.ts` or the existing deploy i18n file). Route: inline. Risk: medium (deploy flow UX, no contract change).
- T2 (S2). Failing test in `factory-step-executor.test.ts` for the Admin-managed finalization granting role 16 to the admin wallet idempotently (skip when already held), then implement in `executeAdminManagedFinalization`. Inline. Risk: item 2/5 (role wiring, deploy flow) = high: own commit; independent verifier (AGENTS.md: authority/role wiring is always high-risk).
- T3 (S2). Script path: change `community-deploy-lib.ts` approver grant/revoke so an admin wallet's role 16 persists; extend `scripts/hardhat/access-matrix.ts` expectations if it lists role 16 holders; update `apps/web/tests/unit/lib/deploy/access-matrix.test.ts`. Inline. Risk: high (same).
- T4 (S3). Verification checks in `verify-community-deployment.ts` and `apps/web/lib/deploy/verification.ts` with tests (`verification.test.ts`, `onchain-verification-snapshot.test.ts`).
- T5. Run `pnpm --filter @shift/web test:unit` and `pnpm deploy:verify-community` dry-run command referenced by the runbook only where it needs no network; record exit codes.
- T6 (S4, S5). Rewrite the EN runbook then the ES runbook (docs-only commits; `docs(odd)`/`docs(runbook)` prefix). Route: inline. Risk: low (docs) but the content depends on SHI-280..295/299/301/303/309/319/320; write steps against the final merged behavior, not this plan.
- T7 (S6). Execute the runbook once on Base Sepolia after the dependencies below (operator-run; needs funded wallets, section 0.1). The coordinator does the single redeploy; this issue never deploys.
- T8. File a Linear issue per failed step; update Linear SHI-327 and the `## Log`.

Edit surfaces (declared): `apps/web/lib/deploy/{config,verification,factory-step-executor}.ts`, `apps/web/components/home/deploy-config-steps.tsx` (founders step only), the deploy i18n file(s), `apps/web/tests/unit/lib/deploy/*`, `scripts/hardhat/{community-deploy-lib,post-deploy-role-wiring,verify-community-deployment,access-matrix}.ts`, `docs/EN/guides/BaseSepolia-Admin-Validation-Runbook.md`, `docs/ES/guides/BaseSepolia-Admin-Validation-Runbook.md`. `factory-step-executor.ts` is large and also touched by wizard issues (SHI-303 later): keep T2 diff confined to `executeAdminManagedFinalization`.
Dependencies: code slice (T1-T5) none. Runbook rewrite/run (T6-T7): "Blocked by everything else in the fix pass; at least I32 (SHI-303), I15 (SHI-301), I16 (SHI-319), I17 (SHI-320)", plus the R1 contract issues and the Safe SHI-244..248. SHI-303 is currently a stub (Safe definition pending): if it is not done when the run is due, T7 runs with the staging-only note (S7) and the owner decides whether to wait.

## Checks

- `pnpm --filter @shift/web test:unit`
- Runbook section 1 commands for the run (T7): `forge test`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`, `pnpm deploy:verify-community`, `npx tsx scripts/verify-handoff-admin-role.ts`, `node apps/web/scripts/verify-access-wiring.mjs`
- Docs check: S5 grep returns nothing; both runbooks list the same steps (diff of step ids).
- QA (Base Sepolia): "Follow the runbook end to end on a fresh deploy: prerequisites are warned in the wizard, role 16 is held by the admin wallet, and the community reaches a working state."

## Open questions

- R-04 warn vs require: default = warn with explicit acknowledgement (the owner's wording allows either; blocking would stop legitimate throwaway staging communities). Switch to a hard error only if the owner asks.
- T7 timing if SHI-303 is still a stub: default = run with the labeled staging EOA treasury (S7) rather than block the single run.

## Log

- L1 (2026-12-14, owner request via triage): "Wizard prerequisites warning (R-04), role 16 to the admin wallet (R-07), and the runbook per section 4.6 of the triage doc, executed once after the redeploy R1. Automation of the runbook is tracked separately in SHI-278 (not duplicated)." Decisions S5, S9, S17. Owner S9: "Do NOT run the full manual runbook now; run it once after the fix pass and the final redeploy".
- L2 (2026-12-14): evidence: config.ts:60-84; community-deploy-lib.ts:1133-1144,1187-1195; factory-step-executor.ts:2450,2468,2724; Roles.sol:24; runbook sections 0.1, 2.0-2.5 (all verified by reading). The claim that the wizard never leaves role 16 on the admin wallet is inferred from the finalization code path (no `grantRole(16, deployer)` found by grep) and is confirmed by the T2 RED test.
