# SHI-359 — the indexer believes a contract about a community that is not its own

Objective: a registration counts only for the community its contract belongs to, and events from before a registration never land in, or block, a community that did not register that contract.
Branch: `fix/SHI-359/foreign-module-claims` (from `origin/ia/develop` 49c56668). Delivery: one PR. Test runner: `pnpm --filter @shift/indexer run test:unit` (baseline 340, 1 known failure `rpc-get-logs-range-limit.test.ts`), `pnpm --filter @shift/indexer run test:integration` (baseline 229), `check:events` and `check:compat` with `COMMUNITY_REGISTRY_ADDRESS=0x0000000000000000000000000000000000000001 COMMUNITY_REGISTRY_START_BLOCK=1`.

## Specs

- S1 — Scope 1: "Events sent before the registration never stay in, or block, a community that did not register that contract."
- S2 — Scope 2: "When a module is registered, read its `communityId()` and ignore the registration if it names another community. 25 contracts have it."
- S3 — Scope 3: "ParamController is shared by all communities and is exempt."
- S4 — Scope 4: "ShiftAccessManager, ShiftGovernor, the Safe, the timelock, InvestorApproval and JuryRandomness do not have it. Define a rule for them, for example through a module of the same community that points to them, with no contract change."
- S5 — Scope 5: "A failed read is never taken for an answer."
- S6 — Acceptance 1: "A stranger who registers a module of another community gets none of its events, before or after the real registration." Includes the SHI-355 audit finding: "if another community registers a module first, a later registration by its own community no longer recovers it".
- S7 — Acceptance 2: "A normal deploy, by script and by wizard, is indexed as before."
- S8 — Acceptance 3: "A reindex gives the same rows as live indexing."
- S9 — Acceptance 4: "A false request and a real one with the same id, before and after the registration: only the real one stays." The issue also names "Verifier power can be faked in the same way."

## Design (decided before coding)

Verified in `contracts/**` and `apps/indexer/abis/**`: 25 ABIs expose `communityId()` (CohortRegistry, CommerceDisputes, CredentialManager, DraftsManager, Engagements, HousingManager, InvestmentCohortManager, Marketplace, MembershipInvites, MembershipTokenERC20Votes, PositionManager, PositionSanctions, ProjectFactory, RequestHub, RevenueRouter, SBTPermissions, StoreCatalog, TreasuryAdapter, TreasuryPolicyGuard, ValuableActionRegistry, ValuableActionSBT, VerifierElection, VerifierManager, VerifierPowerToken1155, WorkOffers). Without it: ShiftAccessManager, ShiftGovernor, Safe, the timelock, InvestorApproval, JuryRandomness, ParamController. No ABI was added.

1. Proof of a registration (`ModuleAddressUpdated(C, key, old, A)`), read at the block of the event:
   - `paramController`: exempt, always counts (shared; its events are already checked against the `paramController()` of a registered module).
   - Any other key: `A.communityId()`. `C` counts; another community: the registration is ignored (no window, no active row, no Safe projection, nothing closed), with a warning.
   - The contract refuses the read (revert, no such function, no code, data it cannot decode; `isContractRefusal`): the rule of its key below.
   - Any other failure (node, rate limit, connection): the handler throws and Ponder reads the event again. Never an answer (S5).
2. Contracts without `communityId()` (S4):
   - ShiftGovernor (`governor`): its own `token()` is the membership token of its community, set in its constructor. `token().communityId()` = C counts, another community is refused. This points from the governor to a module of the same community; a stranger cannot change it.
   - ShiftAccessManager (`accessManager`): every module is AccessManaged. It counts when a module in the registry record of C (`getCommunityModules(C)`, same block) says `communityId()` = C and `authority()` = A.
   - Safe (`treasuryVault`): its guard (Safe storage slot) is a TreasuryPolicyGuard whose `communityId()` = C and `safe()` = A. Another community or another Safe is refused. An address without code counts as before (it emits nothing). A Safe without a guard yet counts as before (first community keeps it): the script and the wizard install the guard before the registration.
   - AccessManager not proven yet (no module of C names it yet): a `pending:` window that resolves nothing. It is checked again after every later registration of C that counts. Once proven it becomes a normal registration at that moment, with catch-up up to that moment. A governor whose `token()` reverts counts as before.
   - The timelock, `countingMultiChoice` and keys that are not of Shift: no handler reads their events. First community keeps it, as before.
   - A contract of a known module key that refuses `communityId()` (older deployments): first community keeps it, as before.
   - InvestorApproval and JuryRandomness are not registry modules: their handlers already accept only a contract announced by a module of the community (CohortRegistry or Marketplace `InvestorApprovalSet`, Engagements `JuryRequested`). Those modules are now proven by `communityId()`, so the rule holds through them. No change.
3. Events before the registration (S1, S8, S9): never believed and never held. The `claim:` windows and `isCredibleClaim` go. An event of a contract with no registration at its block resolves nothing (telemetry as for any unmapped contract).
4. Catch-up at the registration (the "sync that reads past events"): when A starts to count for (C, key) and had no window of that role there before, its window starts at the block where A got its code (binary search of `getCode` from `COMMUNITY_REGISTRY_START_BLOCK`). After the rows of the registration event are saved, the logs of A from that block up to the registration log are read with `eth_getLogs` and given, in order, to the handlers of that key, each as its own event (own rows, own skip), with reads at its own block. Live indexing never receives them (Ponder learns the address at the registration); a reindex receives some of them before the registration and ignores them. Both then index the same logs at the same point, so a reindex gives the same rows as live indexing. The Safe is excluded: its registration already reads its state.
5. Diagnostics: `unmapped_emitter_alerts` can differ between a reindex and live indexing (a reindex reports the ignored early events). It is telemetry, not data; S8 is checked on the data tables and the windows.

Residual (accepted at b8242691, withdrawn by the correction below): a decoy module could prove an AccessManager for a stranger.

### Correction after the verifier and the review (C1–C8, L7)

6. Catch-up only for a contract that proved its community (`proven`: `communityId()`, the governor's token, the Safe's guard, the AccessManager's role wiring) and that never counted before in any community or role; never for a contract only `kept` (first community keeps it). The ParamController is read once, at its first registration. `eth_getLogs` in ranges below `PONDER_RPC_MAX_BLOCK_RANGE`, shrinking to `Max range: N - 1` on a range error; one `eth_getBlockByNumber(n, true)` per block with logs (sender from its transactions), no per-log calls. Past `INDEXER_CATCH_UP_MAX_BLOCKS` (1,000,000) or `INDEXER_CATCH_UP_MAX_LOGS` (10,000): no catch-up, the contract counts from its registration, an `unmapped_emitter_alerts` row `catch-up skipped: ...`. Any other node failure throws (Ponder retries).
7. AccessManager proof: `getTargetFunctionRole(M, selector)` is not 0 (ADMIN, the default) for the function `WIRED_FUNCTIONS[field]` of a module M in the registry record of C, and M says `communityId()` = C and `authority()` = A. Only A's admin can write that (deploy `wireCommunityRoles`, wizard `BootstrapCoordinator.configureAccessManager`). The script wires after the registration, so a new handler `ShiftAccessManager:TargetFunctionRoleUpdated` re-checks the pending registrations of that emitter; the window keeps the registration's id and starts at the proving event's block and logIndex.
8. One contract counts for one community at a time (ParamController excepted): a registration whose contract has an active `open:` window of another community is ignored. A pending registration of another community does not block (it proves nothing; letting it block lets any stranger who registers first block the real community, the verifier's decoy probe). Ignored, refused and pending registrations close the previous module of the role.
9. Windows are ordered by start block, logIndex, then id (deterministic). `later` jobs run outside the skip of their event; a pending re-check has its own skip.
10. `creationBlock` treats "the node does not have the code of the registry" as no code, so a start block below the registry is harmless. `abiOfContract` throws on a missing ABI.

## Tasks

- T1 (S2, S3, S5, S6) inline — proof of a registration by `communityId()`, refusal ignored, failed read throws; ParamController exempt. Status: done, b8242691.
- T2 (S4, S6, S7) inline — rules for ShiftGovernor, ShiftAccessManager and Safe, pending AccessManager re-checked at later registrations. Status: done, b8242691.
- T3 (S1, S8, S9, S7) inline — drop claims; catch-up of past logs at a registration that counts; live and reindex give the same rows. Status: done, b8242691.
- T4 inline — README and log. Status: done, b8242691.
- T5 (S1, S4, S7, S8, S9) inline — correction batch C1–C8 of the independent verifier and code review (Design 6–10), docs EN/ES checklist. Status: done, 4c085cfa (see L7–L9).

T1-T3 share `src/discovery/registration.ts` and one test file; no intermediate state passes the old tests without the catch-up, so they land as one work unit.

## Log

- L1 (issue SHI-359, verbatim): Title: The indexer can believe a contract about a community that is not its own

  Problem: The indexer gives a contract to the first community that registers it. Between the deploy of a module and its registration, the admin of any other community can register that contract with one transaction. Its later events then go to the wrong community or are skipped, and the real community can only recover with a new module.
  Reproduced by the verifier of SHI-355 with a real DraftsManager. Only the data of the indexer is affected: funds and permissions live in the contracts.

  Second case: events before the registration. Moved here from SHI-355, where its audit found it. It existed before that change.
  1. A hostile contract emits `RequestCreated` with the number of community 1, which has no request hub yet, and the ids 1 and 50.
  2. Community 1 registers its real hub, and its members create the requests 1 and 2.
  3. The indexer keeps the false 1 and 50 and the real 2. The real request 1 is lost and nothing is logged. Verifier power can be faked in the same way.
  Cause: `isCredibleClaim` in `apps/indexer/src/discovery/resolve-or-alert.ts` believes a contract with no registration while the community has no module in that role. Real deploys need this, because their modules emit events before the registration. It needs a sync that reads past events, as in a reindex.

  Scope:
  * Events sent before the registration never stay in, or block, a community that did not register that contract.
  * When a module is registered, read its `communityId()` and ignore the registration if it names another community. 25 contracts have it.
  * ParamController is shared by all communities and is exempt.
  * ShiftAccessManager, ShiftGovernor, the Safe, the timelock, InvestorApproval and JuryRandomness do not have it. Define a rule for them, for example through a module of the same community that points to them, with no contract change.
  * A failed read is never taken for an answer.

  Acceptance criteria:
  1. A stranger who registers a module of another community gets none of its events, before or after the real registration.
  2. A normal deploy, by script and by wizard, is indexed as before.
  3. A reindex gives the same rows as live indexing.
  4. A false request and a real one with the same id, before and after the registration: only the real one stays.

  QA (Base Sepolia): With a script, register a module of community 1 in a test community. Community 1 still shows its new drafts in the Manager.
  Risk: Indexer only: no contract change. Do it before mainnet.

  Extra context from the SHI-355 audit (PR 253): one order got worse there — if another community registers a module first, a later registration by its own community no longer recovers it. This issue must fix that too (criterion 1 covers it).
- L2 (2026-12-20) Exploration: Ponder 0.7.17 learns a factory child at its `ModuleAddressUpdated`. Live (realtime) it never delivers logs of earlier blocks of that child; the historical sync delivers the earlier logs of the same interval only. So today live and reindex already differ for early events. The deploy script deploys every module (and the AccessManager, whose constructor emits `RoleGranted`) before `registerCommunity`, then registers them in one `setModuleAddresses`; the treasury guard is installed and `GuardSet` emitted before the registration.
- L3 (2026-12-20) Design change while coding: the Safe without a guard and the governor whose `token()` reverts keep today's rule instead of pending, so the existing Safe test and guardless treasuries stay as before; only the AccessManager pends. No `GuardSet` re-check is needed.
- L4 RED: `test/integration/foreign-module-claims.test.ts` 24 tests, 22 failed on 49c56668 in both stores (only "the ParamController is shared" passed, as expected): stranger first got the events of community 1's RequestHub, governor (proposal row `2:1`), AccessManager (role row of community 2) and Safe (`treasurySafeAddresses` of community 2); the false requests 1 and 50 stayed and the real 1 was lost; fake verifier power `99` stayed; a hostile contract that says community 1 was registered by community 2; the node failure on `communityId()` was not thrown; live indexing lost the early request of a normal deploy, so live and reindex differed.
- L5 GREEN: 24 passed. Existing tests updated because claims are gone: `draft-actions` and `unstorable-values` register the module first; `inconsistent-events` "a community, named by a contract that nobody registered" now leaves 2 alerts and no error (the community it names is never read), and "naming a community before it is registered in its own" attributes request 5 to community 2 (the contract's own community, by catch-up).
- L6 Checks: test:unit 340, 339 passed, 1 failed (the known `rpc-get-logs-range-limit` baseline); test:integration 38 files, 253 passed (229 + 24); check:events "ABI/event compatibility check passed for 33 contracts"; check:compat build ok, smoke 2 passed; `tsc --noEmit` 555 errors, same as base (Ponder virtual modules).
- L7 (2026-12-20) Correction requested (coordinator, verifier + code review of ca9f4ec6): C1 unbounded `eth_getLogs` crash loop past `PONDER_RPC_MAX_BLOCK_RANGE`; C2 decoy AccessManager proof and a second community taking an emitter; C3 catch-up re-delivering logs of an emitter that already counted, nondeterministic tie of windows; C4 a refused registration left the previous module active; C5 pending re-check used the original logIndex at the current block, `later` jobs inside the skip; C6 criterion 3 fails for the script deploy (ParamController set before registration), compare every data table; C7 `getCode` below the registry threw; fix the EN/ES checklist line on `SHIFT_FORCE_REDEPLOY_SHARED_INFRA`; C8 tests for node errors, re-registration, fallback without catch-up, ABI load errors.
- L8 RED (verifier probes copied into `test/integration/foreign-module-claims-probes.test.ts`, the decoy probe adapted: MODULE registered as `membershipToken` and wired with `chain.wire`, since only wiring proves; author tests added): with the src of ca9f4ec6, 31 of 56 failed (both stores): the three probes, the all-tables reindex test, script/wizard deploy, AccessManager, 11 new catch-up tests (range limit, node errors on getLogs/getBlock, log cap alert, fallback not caught up, held by another community, re-registration read once, refused closes previous, proven-later logIndex, wiring before registration, ParamController once, start block below registry) and the ABI error unit test. `test/unit/ponder.test.ts` later-job test failed on the old `src/ponder.ts`.
- L9 GREEN and checks: foreign-module-claims + probes 54 passed; test:unit 353, 352 passed, 1 failed (the known `rpc-get-logs-range-limit` baseline); test:integration 39 files, 283 passed; check:events "ABI/event compatibility check passed for 33 contracts"; check:compat build ok, smoke 2 passed; `tsc --noEmit` 557 (555 + 2: the new `TargetFunctionRoleUpdated` handler's untyped `{ event, context }`, like every handler without Ponder codegen). The real-anvil harness could not be re-run: the saved anvil state (3.6 MB) is refused by `anvil --load-state` (not a JSON state) and by `anvil_loadState` (request too large); criterion 3 is covered by the all-tables live-vs-reindex test with the script deploy order (AccessManager, ParamController setting, modules, registration, role wiring).
