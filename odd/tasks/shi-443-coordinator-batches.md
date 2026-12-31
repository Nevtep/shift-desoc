# SHI-443 Create a community with 10 signatures through the BootstrapCoordinator
Objective: the wizard sends 10 transactions for an admin-managed community and 11 for a governance-managed one, instead of 35 and 41. Branch `imp/SHI-443/coordinator-batches` (stacked on `fix/SHI-441/access-manager-authority`). Delivery: single PR, work-unit commits.
Runners: `pnpm forge:test`, `npx hardhat compile`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run test:unit`.
Risk: items 2, 3 and 5 (authority, contracts others consume, deploy). Independent verifier required.

## Specs
- S1 Owner: "las 5 para desplegar el safe e instalar el guard tiene que ser una. Y conectar los módulos entre sí tiene que ser una. Podés crear un issue y implementarlo en el Bootstrap Coordinator". Owner, on the 10-signature design: "actualiza el issue con este diseño de 10 firmas [...] Mirá ahora el traspaso de gobernanza y definamos bien cómo se hace cada cosa y a implementarlo todo de una".
- S2 `prepareCommunity` creates the AccessManager (admins: the caller and the coordinator) and the treasury Safe owned by the wallet in one transaction.
- S3 `installTreasuryGuard` runs only by delegatecall from a Safe, signed by its owner. It creates the guard and installs it; in a governance-managed community it also leaves the timelock as the only owner. A guard of another Safe reverts.
- S4 `connectModules` writes every module connection, the registry extensions, the guard binding and the optional arbitrators. It is idempotent.
- S5 Permissions, founders, initial members, connections and the admin-managed close travel in one `multicall`. Extra founders, initial members and arbitrators add no signature.
- S6 Admin-managed close: the wallet keeps ADMIN_ROLE, the approver role and the timelock admin role; the coordinator keeps nothing.
- S7 Governance-managed close: one separate signature, after the wizard checks the wiring on chain. The Governor proposes, executes and cancels; the timelock is the only ADMIN_ROLE holder and its own admin.
- S8 Nobody writes to a community they do not administer: modules, registry entries, timelock or Safe.
- S9 The timelock is deployed with the community AccessManager as its admin.
- S10 A resumed deploy sends only what is missing.
- S11 No transaction exceeds 16,777,216 gas, measured with initial members.
- S12 The announced signatures match what is sent; a test fails if the total grows.
- S13 The SafeHandoffHelper is one per network: the coordinator deploys it in its constructor and exposes `handoffHelper()`. Nothing to configure.
- S15 Owner, on `SafeHandoffHelper.completeHandoff`: "podes inicializar owners antes del loop y actualizarlo al final del loop, un while(true) te parece una buena practica?". The loop condition is `owners.length > 1`, with the same result; the helper is redeployed with the coordinator. Owner: "mové el helper a la carpea core si es shared infra": the contract lives in `contracts/core`.
- S14 ABIs, wizard bundles, composer allowlist, docs and redeploy checklists match the contracts.

## Non-goals
- Factories, registry and existing communities do not change. The Hardhat scripts keep their own path.

## Tasks
- [x] T1 (S2-S9, S11, S15) BootstrapCoordinator and SafeHandoffHelper with tests. Inline.
- [x] T2 (S1, S5, S10, S12, S13) Wizard and announced signatures with tests. Inline.
- [x] T3 (S14) Generated copies, docs and checklists. Inline.
- [x] T4 Full suites and independent verification.

## Open questions
None.

## Log
- 2026-12-30 L1 Owner: see S1. Design closed in Linear SHI-443.
- 2026-12-30 The governance close stays a separate signature because it cannot be undone and the wizard checks the chain first.
- 2026-12-30 Owner: "vamos a redesplegar esta mal esto, el bootstraopcoordinstor le faltan cosas y hay que redesplegarlo". S15 added to T1.
- 2026-12-30 Independent verification (read-only) of T1-T3: no way for a stranger to write to another community, no module write lost against the previous executor. Fixed from its findings:
  - The proof that a coordinator created an AccessManager also needs that its address derives from the coordinator and one of its nonces; the event alone could be forged.
  - A session of an earlier wizard is refused at the start of CONFIGURE and FINALIZE, before any signature or advice.
  - `deploy-shared-infra.ts` also compares the SafeHandoffHelper, which lives in the constructor code of the coordinator.
  - The hash of `prepareCommunity` is saved when it is sent, so a lost confirmation does not sign it again (S10).
  - FINALIZE requires the guard connected and, with governance, the timelock as the only owner of the Safe.
  - The EOA flow announces two signatures in CONFIGURE, the ones it sends.
- 2026-12-30 Not changed: EXECUTOR_ROLE of third parties in the timelock is not checked by the wizard (it was not before either).
- 2026-12-30 Limit by gas: founders, initial members and verifiers travel in the setup transaction, so the wizard accepts at most 13 founders and rejects before the deploy a list over 16,777,216 / 1.2 gas (59 members with one founder). `test/CommunityCreation.t.sol` measures both largest cases.
- 2026-12-30 Checks: Forge 1571 passed, 2 skipped; Manager 3047 passed; Hardhat 150 passed; indexer unit, integration, `check:events` and `check:compat` passed (the last one with COMMUNITY_REGISTRY_ADDRESS and COMMUNITY_REGISTRY_START_BLOCK set); `deploy:rehearse` OK, 180 transactions and 96,281,553 gas (shared infra 9 and 15,209,288).
- 2026-12-30 Native review is off in this clone (user-owned).
- 2026-12-30 Recheck of the fixes: all closed. Base Sepolia: only the coordinator was redeployed, `0xc1a0Ee6995f1cADD85b238E6dB936A7bBd74ecC9`, with its SafeHandoffHelper `0xfF3376641bcDF797587e15cCB5c5a1e09F92489A`.
- 2026-12-30 Completeness audit at 67105af8: blocked. Contracts and S1-S9, S11-S15 satisfied; S10 partial (a layer whose confirmation was lost was deployed again) and the Engram mirror was not the full document. Fixed: the wizard saves every transaction when it is sent (`lastSentTx`) and settles it before any step runs, which replaces the special case of `prepareCommunity`.
- 2026-12-30 Known limit: a transaction replaced in the wallet (speed up) while the page is closed has another hash, so Resume can ask for it again.

Risk: item 2 (roles and treasury ownership) and item 3 (BootstrapCoordinator interface).
