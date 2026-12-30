# SHI-441 Community authority from the community's AccessManager
Objective: every check of who administers a community reads the roles of that community's AccessManager. Branch `fix/SHI-441/access-manager-authority` (base `ia/develop`). Delivery: single PR, work-unit commits.
Runners: `pnpm forge:test`, `npx hardhat compile`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run test:unit`, `check:events`, `check:compat`.
Risk: items 2, 3 and 5 (authority, contracts others consume, deploy). Independent verifier required.

## Specs
- S1 Owner: "cuando se está queriendo setear un valor para la comunidad X, tienen que ir a ver cuál es el Access Manager de esa comunidad X, quién tiene el rol de admin en esa comunidad X y validar usando el patrón de diseño de Access Manager. No guardar admins o guardar time locks". The 10 `ParamController` setters and every admin function of `CommunityRegistry` require `ADMIN_ROLE`, without execution delay, in the AccessManager of the community.
- S2 Owner: "no importa si es el time lock, si es la wallet, si es el founder". A registered timelock, or its absence, never changes who may call. The infrastructure deployer has no power over communities.
- S3 `CommunityRegistry` keeps no list of admins, moderators or curators and has no function to grant them.
- S4 `registerCommunity` receives the AccessManager; the caller must hold `ADMIN_ROLE` in it. `bootstrapCommunity` uses `modules.accessManager`. A replacement needs `ADMIN_ROLE` in the current and in the new one.
- S5 An admin of community X cannot write to community Y.
- S6 `RequestHub` moderation accepts `COMMUNITY_MODERATOR_ROLE` (AccessManager role 25) or `ADMIN_ROLE` of its community.
- S7 `DraftsManager.updateProposalOutcome` accepts the author, contributors or a caller the AccessManager allows.
- S8 `ValuableActionRegistry` does not require a registered timelock or Governor to accept actions.
- S9 Scripts, wizard, handoff, Manager, indexer, docs and runbook use the AccessManager roles; the separate registry admin transfer disappears from the handoff.
- S10 Hardhat and Forge compile and all ABIs are regenerated.
- S11 An AccessManager belongs to one community: registering or setting one that another community uses reverts. A replaced one is free again. No such rule for the other modules.
- S12 `BootstrapCoordinator` writes only to modules whose `authority()` is the AccessManager passed by the caller, and rejects a caller whose `ADMIN_ROLE` has an execution delay.
- S13 `ValuableActionRegistry` has no moderator list: `isModerator`, `setModerator`, `ModeratorUpdated`, its constructor argument, role 17 and the `timelock` argument of `VerificationLayerFactory.deployCore` are removed everywhere. Role id 17 is not reused.
- S14 The ABIs of the Manager and the indexer and the bytecode bundled in the wizard equal the compiled contracts.
- S15 `ValuableActionRegistry` has no founder list: `addFounder`, `founderWhitelist`, `getCommunityFounders`, the `founder` field of `RuntimeBootstrapConfig` and the "Add founder" proposal of the Manager are removed everywhere. The founders of the wizard still receive membership tokens, the member credential and the guardian role.

## Non-goals
- The Governor settings and the Timelock delay (OpenZeppelin: governance only).
- When the Timelock is deployed: it no longer affects authority, so it stays in the deploy.

## Tasks
- [x] T1 (S1-S5) CommunityRegistry and ParamController with tests. Inline.
- [x] T2 (S6-S8) RequestHub, DraftsManager, ValuableActionRegistry with tests. Inline.
- [x] T3 (S9) Deploy scripts, handoff and VERIFY.
- [x] T4 (S9) Wizard, Manager handoff, write surface, roles screen.
- [x] T5 (S9) Indexer projection.
- [x] T6 (S9, S10) ABIs, docs and runbook.
- [x] T8 (S12) `BootstrapCoordinator` authority with tests. Inline.
- [x] T9 (S13, S14) Moderator list removed; ABIs, wizard bundles and allowlist regenerated. Inline.
- [x] T10 (S15, S14) Founder list removed; copies regenerated. Inline.
- [x] T7 Independent verification and full suites.

## Open questions
None.

## Log
- L1 (2026-12-30) Owner, verbatim: "La verificación que hacen Param Controller y Community Registry por fuera del Access Manager es porque tienen que chequear los Access Manager de la comunidad en cuestión. Entonces, para saber si es el admin, lo que tienen que hacer es tanto el Param Controller como el Community Registry, cuando se está queriendo setear un valor para la comunidad X, tienen que ir a ver cuál es el Access Manager de esa comunidad X, quién tiene el rol de admin en esa comunidad X y validar usando el patrón de diseño de Access Manager. No guardar admins o guardar time locks, etc. [...] Ese es el relevamiento que hay que hacer, donde hay verificaciones en todos los contratos que estén usando validaciones que no sean a través del Access Manager de cada comunidad para el admin. [...] Lo que importa es el rol. Hace un análisis bien profundo y documenta en este bug que creaste que hay que hacer esas correcciones y hagámoslas ahora porque hay que volver a redesplegar la infraestructura compartida".
- L2 The survey of all contracts is in SHI-441.
- L3 Supersedes the per-community admin list of SHI-286 (S2) and the `timelockGated` rule of SHI-301 (R-02).
- L4 (2026-12-30): Owner, verbatim: "el access manager es de cada comunidad si, no hay uno global de infraestructura, los roles de cada comunidads viven en el access manager de cada comunidad". The wizard and the deploy script create one per community.
- L5 (2026-12-30): Owner, verbatim: "Bueno, dale, si ya estamos modificando los contratos, agrega la unicidad del Access Manager entonces" (S11). Uniqueness of every module was analysed and rejected: modules are deployed before the community is registered, so anyone could register their addresses first and block the owner, and ParamController is shared by design. Nobody can take an AccessManager that way, because the caller must be admin in it.
- L6 (2026-12-30): Evidence. Forge, 9 suites (authority, registry, parameters, RequestHub, DraftsManager): 166 passed. Manager unit: 3062 of 3066 passed, the 4 failures (one handoff step less) fixed and their areas rerun, 968 passed. Indexer unit 403 passed, integration 317 passed, `check:events` passed. Pending: the rest of Forge, Hardhat, ABIs, independent verification, commits.
- L7 (2026-12-30): Independent verification. `BootstrapCoordinator` trusted the AccessManager the caller passed: while the wizard keeps it as admin, a stranger with a fake manager could write to the modules of the community (reproduced). It also skipped execution delays. Both predate this change and contradict S1 and S5, so they are fixed here (S12). Documented as consequences of the design: the last admin can give up its role, and an admin with a delay cannot write to the registry. Out of scope: SHI-442 (roles of a replaced AccessManager).
- L8 (2026-12-30): Evidence. Full Forge suite: 1432 passed, 35 failed, every failure in a fixture that used the old authority or shared one AccessManager between communities; all of them fixed and their suites rerun. Hardhat: 64 tests, the one that used a removed function was fixed; `communityDeploySafe` failed while the compiler was rewriting artifacts and passed alone (19). Rehearsal of the full deploy: OK, governance-managed. Hardhat and Forge compile; only 4 ABIs change (`CommunityRegistry`, `ICommunityRegistry`, `ParamController`, `Roles`). `check:events` passed; `check:compat` needs indexer environment variables that are not set here, its smoke test ran with the integration suite.
- Risk: items 2, 3 and 5 (authority, a contract interface consumed by the Manager and the indexer, and the deploy flow).
- L9 (2026-12-30): Commits: 6e2f559d (T1, T2, T8), c5d662b1 (T6, ABIs), 46b943c8 (T3), 94caad5f (T5), 60a4db95 (T4), 2acd0fbe (T6, docs). Native review mode is off (clone). Next: separate-session completeness audit, then PR when the owner says so.
- L10 (2026-12-30): Owner, verbatim: "Borrala" / "Quito isModerator y setModerator en todos lados, recompilo y regenero los ABIs" (S13).
- L11 (2026-12-30): Owner, verbatim: "ok asegurate de que esten copiados los abi actualizados y todo lo que haga falta para que el indexer y el manager tengan actualizados los contratos" (S14). The earlier commits had not regenerated `apps/web/lib/deploy/bundled-contracts`, so the wizard would have deployed old bytecode; `scripts/copy-web-deploy-artifacts.js --check` detects it.
- L12 (2026-12-30): The metadata hash of `CommunityTokenAddon` changed because a source it imports changed, so the pinned hash of its creation code was updated. The Manager recognises tokens by that exact code. No created token can exist: the last community on Base Sepolia dates from 2026-12-12 and add-ons entered the contracts on 2026-12-18. After the redeploy, a change like this one would need the old code kept.
- L13 (2026-12-30): Evidence for T9 on the final contracts. Full Forge suite: 1557 passed, 0 failed, 2 skipped. Hardhat: 148 passed. Rehearsal: OK, 94,545,153 gas. Manager unit: 3057 of 3059, the 2 failures (grant count, token code hash) fixed and their areas rerun, 659 passed. Indexer unit 403, integration 317, `check:events` passed. The 67 contract ABIs of each app equal the build, and `copy-web-deploy-artifacts.js --check` verifies the 37 bundles after `hardhat compile --force`; an incremental compile gives other bytecode for some contracts.
- Risk (T9): items 3 and 5 (a constructor and a factory function lose an argument; the deploy flow changes).
- L14 (2026-12-30): Commit 50196859 (T9), pushed. Owner, verbatim: "para que necesitamos una lista de founders? suena como algo que en todo caso tendria que operarse desde el manage dando roles o mintieando tokens". The list let a founder skip governance for the first actions; commit 7b166ec3 (2025-12-21) removed that check and left the list without effect.
- L15 (2026-12-30): Owner, verbatim: "si borrala, corregí \"alrededor\" osea esa propuesta de add founder no va, y revisá tambien el wizard que hace si uno agrega founders exactamente?" (S15). The wizard never used the list for them: it recorded only the deployer.
- L16 (2026-12-30): Owner, verbatim: "quiero que dejes el pr listo y despliegues con los cambios de esta rama, cuando la auditoria termine y no haya mas correcciones y el pr esté listo para merge hacé el redeploy de la shared infra y dejame todas las variables listas". Addresses that stay stored next to a role, on purpose: `ParamController.systemAdmin` (links the registry once), `CohortRegistry.revenueRouter` and `cohortManager` (an admin cannot replace them without the investors that are owed), `TreasuryPolicyGuard.timelock` (the Safe is in governance state).
- L17 (2026-12-30): Preliminary audit of 50196859 (separate session): no way around the authority in the contracts. Corrected with T10: role 17 still offered by the Manager roles page (S13); `manage-communities.ts` required a `communityToken` that current deploys do not record; the CLI guides said that registering grants the admin role, and did not say that `create` needs an unused AccessManager (S9, S11); selector rows of the checklist (141); moderators and curators stored in the registry in the agent instructions (S9).
- L18 (2026-12-30): Evidence for T10 on the final contracts, after a forced Hardhat compile. Forge: 1555 passed, 0 failed, 2 skipped (two tests of the list removed). Hardhat: 148 passed. Rehearsal: OK, governance-managed, 181 transactions, 94,346,205 gas. Indexer: unit, integration and `check:events` passed. Manager: 3058 of 3059; the failure used the retired role 17 and passes after the correction. 67 ABIs per app and 37 wizard bundles equal the build. Not run: indexer `check:compat` (missing environment). Native review is off for this clone.
- L19 (2026-12-30): Owner, verbatim: "si usa el .env de la carpeta principal pero desplegá solo la shared infra y dame los valores de start block los registries las factories y el coordinator para poder actualizar mi .env antes de desplegar la comunidad 1".
- L20 (2026-12-30): Audit of 63ac4490 (separate session): no gap in the contracts; incomplete for two details outside them. Corrected: `contracts/FEATURES.md` still announced the founder whitelist (S15); `manage-communities.ts create` sent a module list without `storeCatalog`, `sbtPermissions` and `positionSanctions` and with the removed `communityToken`, so it always failed after registering (S9, an older defect). `create` and `grant-role` now complete against a local chain. Also removed `founderVerified` and `requiresGovernanceApproval` from the agent instructions: no contract has them. Full Manager run on 63ac4490: 3059 of 3059. No contract source changed.
