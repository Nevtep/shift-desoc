# SHI-241 Derive the valuable action proposalRef on-chain for member proposals
Branch imp/SHI-241/derive-proposal-ref (PR against ia/develop). Runner: Foundry (contracts), vitest (web), indexer unit + `check:events`/`check:compat`. Delivery: work-unit commits, one PR.
Risk: item 3 (public function signature of `ValuableActionRegistry` consumed by the Manager, ABIs and docs). Independent verifier required.

## Specs
- S1 "Change the signature: the registry derives the ref instead of accepting it" (user: "cambiemos la firma creo que seria mejor derivarla"). The member entrypoint becomes `proposeValuableAction(Types.ValuableAction calldata params)` (no `proposalRef` argument). The registry derives the pending ref itself: `keccak256(abi.encode(block.chainid, address(this), id))` where `id` is the new action id. The derived ref is stored in `pendingValuableActions[id]` and marked in `proposalRefUsed`.
- S2 A member can never pre-empt or block another proposer: two members proposing identical params both succeed, and no member-controlled input affects the ref. Foundry test: a member cannot make a bootstrap/authority proposal revert with "Proposal ref already used" (the failure found by the SHI-238 verifier).
- S3 Everything else in the SHI-238 behavior stays: membership check, per-proposer pending cap, expiry, cancel/reject rules, `activateFromGovernance(uint256,bytes32)` (the ref is read from `pendingValuableActions(id)`), `ValuableActionCreated`, `ValuableActionActivated(uint256,uint256)` and the cancel/reject events. `proposeValuableActionByAuthority(params, proposalRef)` keeps its explicit, single-use ref (restricted callers only). Event compatibility holds; only the member function selector changes.
- S4 Callers follow: the Manager valuable-action admin panel (`apps/web/components/valuable-actions/valuable-action-admin-panel.tsx`) stops building a client-side ref and calls `proposeValuableAction(params)`; ABI JSON copies (web, indexer, bundled deploy contracts) are regenerated; Foundry tests that call the member entrypoint (`test/ValuableActionRegistry.t.sol`) use the new signature.
- S5 Docs EN/ES (`docs/EN/contracts/ValuableActionRegistry.md`, `docs/EN/Architecture.md` and their ES counterparts) describe the derived ref for member proposals and the explicit ref only for the authority path.

## Findings (L2)
- Today `_propose(params, proposalRef)` rejects a used ref (`proposalRefUsed`) and the member entrypoint passes the caller's ref straight in (`contracts/modules/ValuableActionRegistry.sol`, `proposeValuableAction` and `_propose`), so any member who guesses the ref the bootstrap or admin flow will use takes it first.
- The admin panel builds its ref as `keccak256(stringToHex(communityId:title:metadataCid:Date.now()))`, which is guessable enough in principle; bootstrap refs are derived deterministically in `BootstrapCoordinator`.
- Deriving from the new id makes each ref unique by construction (ids are sequential), needs no per-proposer nonce, and cannot collide with authority refs short of a keccak collision. Authority refs stay caller-chosen because only restricted callers can use them.
- `activateFromGovernance` keeps taking the ref so existing governance proposals, the guided template and the indexer stay unchanged; the Manager already reads the ref via `pendingValuableActions(id)`.
- `proposeValuableAction` is not in `access-matrix.json` (it is unrestricted since SHI-238), so wiring and allowlists should not change; verify during T1.

## Tasks
- [x] T1 (S1,S2,S3) Foundry tests first (derived ref, identical params by two members, authority ref cannot be blocked, existing SHI-238 tests adapted), then change `ValuableActionRegistry`.
- [x] T2 (S4) Manager admin panel call, regenerated ABIs (`pnpm forge:build` copies, `node scripts/copy-web-abis.js`/`copy-ponder-abis.js` reverting unrelated noise, `copy-web-deploy-artifacts`), web and indexer unit tests, `check:events`, `check:compat`.
- [x] T3 (S5) Docs EN/ES.

## Checks
`pnpm forge:test` (ValuableActionRegistry and Engagements suites, then full), `pnpm cov:gate`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`, `node scripts/copy-web-deploy-artifacts.js --check`.

## Open questions
- None blocking. Observation, not in scope: in admin-managed mode the admin panel's direct write calls the member entrypoint, so the connected wallet needs a membership token; routing admins to `proposeValuableActionByAuthority` would be a separate decision.

## Log
- L1 Original request (2026-12-13): "si abrilos y cambiemos la firma creo que seria mejor derivarla" (answering the offer to open issues for the two low-severity points of the SHI-238 independent verifier, and the explanation of why `proposalRef` exists: it binds a governance activation to one pending action and is single-use). Follow-up: "Sí, especificalo".
- L2 Decision by the user: derive the ref on-chain and change the signature. Design choice (assumption, flag in review): derive from the action id, member path only; keep `activateFromGovernance` and the authority path unchanged.
- L3 (2026-12-13) T1 done: tests first (RED = compile failure on the old signature), then `_propose` derives `keccak256(abi.encode(block.chainid, address(this), id))` on the member path (zero ref means derive); `proposeValuableActionByAuthority` still rejects a zero ref. Full `pnpm forge:test`: 652 passed. Commit 1879061.
- L4 T2 done: admin panel drops the client ref; ABIs regenerated (web, indexer, bundled deploy; only ValuableActionRegistry kept, unrelated noise reverted). Web unit 1136 passed; indexer `check:events` passed. Local-only failures not caused by this change: indexer unit `rpc-get-logs-range-limit` (ponder patch absent in this install), `check:compat` (needs indexer env for `ponder codegen`), `copy-web-deploy-artifacts --check` reports Engagements/PositionManager/CredentialManager/InvestmentCohortManager stale (local hardhat output differs; to confirm against base).
- L5 T3 done: docs EN/ES updated.
- L6 Verifier findings fixed: (a) the four bundles importing the registry (Engagements, PositionManager, CredentialManager, InvestmentCohortManager) change with its bytecode, so they were regenerated (`copy-web-deploy-artifacts --check` verifies 29 artifacts); this corrects the L4 note. (b) the derived-ref path now rejects an already-used ref (a restricted caller pre-registering a future derived ref), with a test. Full forge suite: 653 passed.
