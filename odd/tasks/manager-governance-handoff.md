# manager-governance-handoff

Objective: SHI-304 "Move to governance" action and SHI-305 AccessManager delayed-grant schedule/execute flow in the Manager (apps/web).
Branch: feat/manager-governance-handoff (base ia/develop). Delivery: single PR into ia/develop, not merged by the agent. Runner: vitest (apps/web), strict TDD.
Risk: high (authority wiring, item 2). Not verified on-chain by the agent: no real transactions were sent.

## Specs

- S1 (SHI-304) The Manager has a "Move to governance" screen at `/communities/[communityId]/governance/handoff` that shows the preconditions before anything is sent: wallet connected, wallet holds AccessManager ADMIN, founder voting power minted (MembershipToken totalSupply > 0) and the founder holding tokens is delegated (self-delegated), and the wiring checks already defined by `evaluateVerificationSnapshot(snapshot, "admin_managed")` in `apps/web/lib/deploy/verification.ts`.
- S2 (SHI-304) The action refuses (the start control is disabled and nothing is sent) while any blocking precondition fails. It mirrors `scripts/hardhat/handoff-community-governance.ts`: "Refusing governance handoff: MembershipToken totalSupply is 0".
- S3 (SHI-304) When totalSupply is 0 the screen offers the founder mint (amount > 0, to the connected wallet): grant MEMBERSHIP_TOKEN_MINTER_ROLE (11) if not held, `mint`, revoke role 11 if it was granted by the flow, then self `delegate`. This mirrors `mintFounderTokens`.
- S4 (SHI-304) The handoff runs the same steps as `handoffCommunityToGovernance` as separate wallet transactions, each simulated first, each with visible progress (pending, running, done, failed): Governor PROPOSER/EXECUTOR/CANCELLER on the timelock, Safe handoff to the timelock (reusing `completeTreasuryHandoff`), member course verifier to the timelock, `transferCommunityAdmin` to the timelock, `grantRole(ADMIN, timelock, 0)`, revoke role 16 from the wallet, revoke ADMIN from the wallet, timelock DEFAULT_ADMIN_ROLE renounce. Every step is skipped when a fresh chain read shows it already done, so an interrupted run resumes.
- S5 (SHI-304) The timelock, not the Governor, is the privileged caller after the handoff: the ADMIN grant goes to the timelock and the Governor only receives the timelock PROPOSER/EXECUTOR/CANCELLER roles.
- S6 (SHI-304) The handoff is irreversible: the start control is enabled only after the user types the exact phrase `MOVE TO GOVERNANCE`.
- S7 (SHI-304) After the last step the screen re-reads the chain and verifies with `evaluateVerificationSnapshot(snapshot, "governance_managed")`; it reports success only when `allVerificationChecksPassed` and shows every failed check otherwise. The verification logic and access matrix are reused, not re-implemented.
- S8 (SHI-305) The Manager has a delayed operations screen at `/communities/[communityId]/governance/delayed-operations`: schedule an AccessManager operation (target, calldata, optional execution time; `when = 0` means the earliest allowed time), using `schedule`.
- S9 (SHI-305) Pending operations are listed from AccessManager `OperationScheduled` events and each one is confirmed live with `getSchedule(hashOperation(caller, target, data))`; the list shows target, caller, ETA, and status (waiting, ready, expired). Canceled or executed operations (schedule 0) are not listed.
- S10 (SHI-305) An Execute button is enabled only when the connected wallet is the scheduling caller, the ETA has passed and the operation has not expired (`expiration()`); otherwise it is disabled with the reason. A Cancel button calls `cancel(caller, target, data)`. Both simulate first.
- S11 (all) Every new UI string exists in EN and ES in new i18n dictionaries (no hardcoded strings). No contract changes, no `.env` reads, no real transactions. Shared form primitives and `lib/i18n-write-surface.ts` are consumed unchanged.

## Tasks

- T1 S1 S2 S3 S4 S5 S6 inline: pure plan module `lib/governance-handoff/plan.ts` (phase, preconditions, steps, confirmation phrase) with tests.
- T2 S4 S7 inline: chain reader and step runner `lib/governance-handoff/chain.ts` with tests (fake public client).
- T3 S1-S7 S11 inline: i18n, hook, panel component, route, link from roles page, tests.
- T4 S8 S9 S10 inline: pure `lib/access-delay/operations.ts` with tests.
- T5 S8-S11 inline: i18n, reader/hook, panel, route, tests.
- T6 inline: docs EN/ES mention, full validation, PR.

## Checks

- `pnpm --filter @shift/web exec vitest run tests/unit --exclude "**/engagement-lifecycle.test.tsx"`
- `pnpm --filter @shift/web build`

## Log

- L1 (user request, summarized by the orchestrator): SHI-304 and SHI-305 as specified in the task brief; keep new code in new files; do not refactor `lib/i18n-write-surface.ts` or shared components.
- D1 Founder mint always targets the connected wallet (script allowed FOUNDER_ADDRESS); simplifies self-delegation. Non-goal: enumerate other delegated holders.
- D2 When any of timelock ADMIN / registry admin / Safe owner already moved, the screen treats the run as "in progress" and skips the admin_managed-only wiring preconditions (they cannot pass mid-handoff); the wallet must still hold ADMIN.
- D3 Pending operations come from `OperationScheduled` logs over a bounded recent block window; operations older than the window can be looked up by pasting target and calldata (live `getSchedule`).
- L2 T1-T6 done. Commits on feat/manager-governance-handoff (plan, chain, handoff panel, delayed operations, docs). Validation: unit suite (excluding engagement-lifecycle) 249 files / 1482 tests pass; `pnpm --filter @shift/web build` passes. New tests: tests/unit/governance-handoff/*, tests/unit/access-delay/*.
- L3 Not verified: no real transactions and no Base Sepolia run. Native review: not run by the agent (review mode is user-owned). Open: the mint/delegate and Safe handoff steps need a manual Base Sepolia QA pass; `getLogs` window (200k blocks, 10k chunks) may be restricted by some RPCs (surfaced as `truncated`).
- Risk: item 2 (authority transition UX, irreversible handoff); independent verification still required via the separate-session completeness audit.
- L4 Verifier blockers fixed test-first: (1) cleanup-only plan once the wallet lost ADMIN (renounce timelock DEFAULT_ADMIN) and a fresh `hasRole(ADMIN, timelock)` precheck before `revokeWalletAdmin`; (2) minter role is revoked whenever held (renounced in the cleanup-only plan, since the wallet no longer has ADMIN) and `AUTHORITY_DEPLOYER_MINTER` is a governance_managed check when probed; (3) pending operations report `truncated` when the window ends before block 0 (optional `earliestBlock`); plus wallet-change abort mid-run. Unit suite 249 files / 1493 tests, build passes.
- L5 Copilot review: Safe discovery failures now propagate; Safe ownership by the timelock is validated explicitly mid-handoff (`safeOwner` expectation); only AUTHORITY_TIMELOCK_ADMIN and ADMIN_APPROVER_ROLE are exempt while both hold ADMIN; both panels bind snapshots/queues to chain+community+wallet, drop late responses, block start while loading or after a read error and rebuild the queue from a fresh read. Unit suite 250 files / 1506 tests, build passes.
- L6 Copilot review of 87bdaf6 (7 items): run token invalidated on unmount/context change; minter probe is opt-in (`checkMinter`) and fails closed; treasury mode established from the vault (contract vault without guard must be a Safe owned by the timelock, otherwise blocked); AccessManager ADMIN execution delay must be 0 (plan, runner precheck, verification); writes pin the starting chainId and re-check the run context right before submission; registry admins: wallet removed via transfer or revokeCommunityAdmin and the timelock must be sole admin (communityAdminCount); expired operations reconciled with Scheduled/Executed/Canceled events and nonce so they stay visible with Cancel, also in the manual lookup. Unit suite 250 files / 1529 tests, build passes.
- L7 Copilot review of 2daa7d2: delayed-ops writes bound to a generation token (unmount/context); minter and approver cleanup use getAccess (pending grants count) in state and final proof (`checkMinter`/`checkApprover`, fail closed, wizard unchanged); timelock DEFAULT_ADMIN renounce is gated by fresh Governor PROPOSER/EXECUTOR/CANCELLER prechecks and cleanup-only resumes grant missing roles first; manual lookup reads getSchedule first. Suite 250 files / 1538 tests, build passes.
- L8 Copilot review of 0a9041a: the connected wallet is not assumed to be the original admin. The creator (indexer `communities.creator`, same source as the community-overview verifier) is resolved; its ADMIN, minter, approver (getAccess since != 0) and timelock DEFAULT_ADMIN are read, removal steps are planned before the wallet gives up its own authority when the wallet can, otherwise the operator is told to run it from that account, and the final proof probes the creator (unknown creator fails closed). Suite 250 files / 1548 tests, build passes.
- L9 Copilot review of 679171c: (1) selector bindings are validated by reusing the community-overview inspection (`readAccessResults` + `evaluateAccessInspection`) via `lib/governance-handoff/bindings.ts`, as a fail-closed `ACCESS_SELECTOR_BINDINGS` check in the preflight (bindings only) and in the final proof (also requires the timelock to hold ADMIN); unreadable or mismatched bindings block. (2) The final proof probes `getAccess(ADMIN).since` for the wallet and the former admin (`checkAdminGrant`, opt-in, governance_managed only, wizard unchanged), so a pending ADMIN grant fails; the creator's pending ADMIN grant was already planned for revocation via getAccess in the state. Suite 251 files / 1558 tests, build passes.
