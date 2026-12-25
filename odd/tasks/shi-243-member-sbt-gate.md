# SHI-243 Gate member valuable action proposals on the member SBT
Branch imp/SHI-243/member-sbt-gate (PR against ia/develop). Runner: Foundry (contracts), vitest (web), indexer unit + `check:events`/`check:compat`. Delivery: work-unit commits, one PR. Implement after SHI-241 merges (both change `proposeValuableAction`, so they must not produce two conflicting ABI changes).
Risk: item 2/3 (membership semantics of a public entrypoint, ABI/behavior consumed by the Manager). Independent verifier required.

## Specs
- S1 `proposeValuableAction` requires that the caller holds the member SBT: `CredentialManager.isMember(msg.sender)`, with the CredentialManager address read from `communityRegistry.getCommunityModules(communityId).credentialManager`. The `MembershipToken` balance check is removed. A caller without the credential reverts with `Errors.NotAuthorized(msg.sender)`.
- S2 Voting power stays exclusively in the MembershipToken (ERC20Votes). Membership (join) is exclusively the `community-member` credential. The registry never reads a token balance to decide membership.
- S3 All other SHI-238 behavior is unchanged: per-proposer pending cap and expiry from ParamController, cancel/reject rules, `proposeValuableActionByAuthority(params, proposalRef)` (restricted, no member check), `activateFromGovernance(uint256,bytes32)` and every event. Events and selectors do not change in this issue.
- S4 A member whose credential is later revoked keeps their pending actions: the proposer can still cancel them, anyone can cancel them after expiry, governance can reject them (rules from SHI-238 S3). Revocation never makes a pending action activatable by itself and never blocks cleanup.
- S5 Manager: member-facing errors and hints say the member credential is required (not governance tokens): the valuable-actions creation form and the admin panel direct write handle the `NotAuthorized` revert with a clear message in EN and ES. The admin-managed deployer, who holds the SBT since SHI-236, can propose from the admin panel without holding tokens.
- S6 Docs EN/ES state the model in one place: join = member SBT (bootstrap, invitations, requests), governance power = MembershipToken; update `ValuableActionRegistry.md`, the membership guide and `Architecture.md` (and ES counterparts).

## Findings (L2)
- Current check: `IMembershipBalance(modules.membershipToken).balanceOf(msg.sender) == 0` reverts in `proposeValuableAction` (`contracts/modules/ValuableActionRegistry.sol`). `IMembershipBalance` becomes unused and is replaced by a minimal interface for `isMember(address)`.
- `CredentialManager.isMember(account)` is `credentialTokenId[MEMBER_COURSE][account] != 0`; the module address is already in `CommunityRegistry.ModuleAddresses.credentialManager`.
- Tokens are minted only by completing valuable actions (`Engagements`) or bootstrap `memberAmounts`, so an invited member (SBT, zero tokens) could not propose the first action under the current check.
- Test setup in `test/ValuableActionRegistry.t.sol` wires a mock membership token in the module addresses; it needs a credential source (real `CredentialManager` or a minimal mock) so the member check can be exercised.
- Revoked-credential policy (S4) needs no new contract state: `cancelPendingValuableAction` already accepts the proposer regardless of membership.

## Tasks
- [x] T1 (S1,S2,S3,S4) Foundry tests first (invited member with SBT and zero tokens proposes; token holder without SBT reverts; revoked credential cannot propose but can cancel; authority path unaffected; existing SHI-238 tests adapted), then change `ValuableActionRegistry`. Watch `testEachTransactionStaysUnderBudget`.
- [x] T2 (S5) Manager error handling and hints (form and admin panel), i18n EN/ES, regenerated ABIs only if the contract ABI changed, web unit tests.
- [x] T3 (S6) Docs EN/ES.

## Checks
`pnpm forge:test` (ValuableActionRegistry and Engagements suites, then full), `pnpm cov:gate`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`, `node scripts/copy-web-deploy-artifacts.js --check`.

## Open questions
- None blocking. Assumption to confirm in review: a revoked member can still cancel their own pending actions (S4).

## Log
- L1 Original request (2026-12-13): "habiamos hablado de un token SBT de membresia, invitaciones y solicitudes como forma de unirse a una comunidad, quizá esa seria la verificacion correcta en vez del MembershipToken que es el de gobernanza como entendes que conviven estos dos? para la admin managed decis que el admin tendria que tener membership tokens sino no podria llamar al propose, analicemos esto y creemos el issue". Follow-up: "Sí, especificalo".
- L2 Analysis result: join and governance power are separate concepts (member SBT vs MembershipToken); the SHI-238 gate used the wrong one. The admin-managed claim only holds under the token gate; with the SBT gate the deployer (member since SHI-236) can propose.
- L3 Implementation (2026-12-13): T1 RED observed (21 failing with the token gate and a credential mock), then `ValuableActionRegistry.proposeValuableAction` now checks `IMemberCredential(modules.credentialManager).isMember(msg.sender)`; `IMembershipBalance` removed. Tests: invited member with zero tokens proposes, token holder without SBT reverts, revoked member cannot propose but cancels own pending and pending expires for anyone, authority path unchanged. T2: the panel already handled `NotAuthorized`; extracted `describeProposeFailure` to `apps/web/lib/valuable-actions/propose-failure.ts` with unit tests, EN/ES `notMember` now says credential (SBT) is required, tokens are not enough. ABI unchanged; bundles regenerated for ValuableActionRegistry and dependents (CredentialManager, Engagements, InvestmentCohortManager, PositionManager), `copy-web-deploy-artifacts --check` passes. T3: EN/ES ValuableActionRegistry.md and Architecture.md updated. Review mode: not run per user decision.
