# SHI-203 community initialization step

Objective: a freshly deployed community can end *configured*: initial voting power, verifier roster and a starter valuable action, in one extra transaction. Branch: feat/SHI-203/community-initialization. Delivery: single PR into ia/develop. Runner: forge test, vitest.

## Specs
- S1 `BootstrapCoordinator.bootstrapInitialization(accessManager, InitializationConfig)` mints initial membership tokens, sets the verifier roster and activates valuable actions; caller and coordinator must be AccessManager admins; each section is skipped when its array is empty.
- S2 Idempotent: members already holding tokens, an already-populated roster and actions whose bootstrap ref was used are skipped; the coordinator borrows a restricted selector's role only for the call and returns it.
- S3 `MembershipTokenERC20Votes` self-delegates a holder on first receipt so minted members can vote and propose immediately (open question 2c).
- S4 Valuable actions use the deterministic bootstrap ref `keccak256(abi.encode("shift.bootstrap.valuable-action", communityId, index))` (open question 3); reachable only while the coordinator holds ADMIN_ROLE.
- S5 Wizard form (optional): `initialMembersCsv` (`0xaddr[:tokens]`, default 1 token), `initialVerifiersCsv` (weight 1 each), `includeStarterAction`. Empty form = no extra transaction and an empty but valid community (open question 6).
- S6 The transaction is planned (`bootstrapInitialization`) only when the form has content, sits before `setExtensionModule` and before `FINALIZE_AUTHORITY_MODE` (open question 5); sent transactions equal the planned list.

## Tasks
- T1 (S1-S4) contracts + `test/InitializationBootstrap.t.sol`, 6 tests. Route: inline.
- T2 (S5-S6) web: `lib/deploy/initialization.ts`, config validation, planned tx, executor, step list, i18n, form. Route: inline.

## Log
- L1 Request: implement SHI-203 autonomously; decisions recorded here and in Linear.
- L2 Decisions: Q1 list of initial members (deployer may include itself); Q2 contract auto-delegate (2c); Q3 documented bootstrap ref; Q4 minimum roster is user-chosen, weight 1 each, starter action uses jurorsMin 2 / panel 3; Q5 inside step 3, a visible planned transaction; Q6 skipped form = empty valid community.
- L3 Evidence: forge test 579 passed; web vitest 516 passed. Test written after the contract (not a strict RED for T1); T2 had a RED run for `initialization.test.ts`.
- Risk: item 2 (roles borrowed on AccessManager) and item 3 (token transfer semantics now auto-delegate); contract change requires the single Base Sepolia redeploy.
