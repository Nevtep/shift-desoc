# SHI-136 — Admin-managed communities: assign verifiers, issue, change and revoke VPT, ban and unban from the Manager

Locator: `odd/tasks/shi-136-verifier-admin.md` · Engram (project `shift-desoc`): `odd/shi-136-verifier-admin/tasks`
Linear: SHI-136 (Feature, `domain:manager`, High). Branch: `feat/SHI-136/verifier-admin`, cut from `origin/ia/develop` (c283b0f). Runner: vitest (web). Builds on SHI-105 (roster) and SHI-135 (token roster canonical, already merged).
Risk: **item 2** (authority gating of verifier-set writes). The contracts enforce `restricted`; the UI only reads `canCall` and fails closed, no contract or role change.

## Specs
- **S1** Row actions on the roster: Change power (`adjustVerifierPower`), Revoke power (`adjustVerifierPower(addr,0)`), Ban (`banVerifiers([addr])`), Unban (`unbanVerifier`).
- **S2** Set editor starting from the current eligible roster: paste addresses (one per line or CSV), default power, per-row power, validation (format, repeated, already a verifier, banned); diff table Added / Changed / Removed / Unchanged with total power before and after; `setVerifierSet` only after the diff.
- **S3** Removing a verifier needs an explicit confirmation naming the addresses (their power is burned).
- **S4** Warn when the result leaves fewer eligible verifiers than the largest `panelSize` of active Valuable Actions.
- **S5** Reason required (max 200 chars).
- **S6** Every action is disabled with the reason unless the AccessManager `canCall(wallet, VerifierElection, selector)` returns an immediate grant (fail closed: unknown, unavailable, delayed, unauthorized).
- **S7** After the receipt: confirmed message with the explorer link; the roster refetches while the indexer catches up; no shadow persistence.
- **S8** Revert/wallet errors are shown in plain words.

## Tasks
- **T1 (S2,S4,S5,S8)** `lib/verifiers/admin.ts` (parse, diff, shortfall, reason, call builder, error explainer). RED: `lib/verifiers/admin.test.ts` failed to load the module; GREEN: 11 tests.
- **T2 (S1-S8)** `VerifierAdminPanel` (presentational, injected `execute` and `authority`), `useVerifierAdmin` hooks (canCall per selector from the compiled ABI, simulate/sign/wait executor), container wiring on the roster page, EN/ES strings. RED: `verifier-admin-panel.test.tsx` failed to load the component; GREEN: 10 tests; `use-verifier-admin.test.ts` pins selectors against the ABI.

## Decisions
- Reason: accepted as free text or CID, up to 200 characters, passed as `reasonCID` (it is only emitted in events). No pinning, so the flow has no IPFS dependency.
- Power edits use `adjustVerifierPower` (SHI-135 made it grant eligibility); adding or removing several verifiers uses one `setVerifierSet` with the diff, because "any current verifier you leave out is burned".
- `setVerifierSet` rejects empty sets: the last verifier is removed with Revoke, not with the editor (documented in the UI).
- Governance-managed communities see the disabled state with the reason; the prefilled-proposal path is SHI-137 and reuses `buildVerifierCall`.

## Checks
`cd apps/web && npx vitest run components/verifiers lib/verifiers tests/unit`. Known unrelated failures: `allowlist-generator-determinism` (ts-node missing in the worktree) and tsc errors in the deploy-wizard tests.

## QA: how to test (Base Sepolia)
1. As the community admin on a new community add 3 verifiers with power 100 each (paste, review the diff, apply); confirm the roster and `balanceOf` on the VPT token.
2. Submit an engagement: a panel is drawn from them.
3. Change one power, revoke another, ban one and unban it; each shows in the roster history with its reason.
4. With a non-admin wallet every action is disabled with the reason.

## Log
- L1 (2026-12-12): task from the Manager completion mandate: "SHI-136 admin-managed verifier/VPT assign-issue-change-revoke-ban". Issue text re-read from Linear.
