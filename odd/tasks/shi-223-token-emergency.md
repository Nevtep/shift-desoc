# SHI-223 (3/3) CommunityToken emergency withdrawal UI

> Superseded (2026-12-16): there is no backed CommunityToken and no emergency withdrawal; the optional CommunityTokenAddon holds no reserve, see odd/tasks/shi-330-community-token-addon.md

Objective: admins request and execute emergency withdrawals and see each request's state and delay. Branch: feat/SHI-223/token-emergency. Runner: vitest.

## Specs
- S1: Backed tokens show an Emergency withdrawal section: each request with amount, requester and status (pending with hours left, ready, executed), derived from indexed events.
- S2: `requestEmergencyWithdrawal(amount)` and `executeEmergencyWithdrawal(requestId, recipient)` through ModuleCallForm (direct when AccessManager grants, otherwise calldata for a manual proposal).
- S3: Hidden for Unbacked tokens (both functions are `onlyBacked`).

## Tasks
- T1 (S1) `deriveEmergencyRequests`, `emergencyTimeRemaining` + tests (RED first).
- T2 (S1-S3) panel section, EN/ES.

## Log
- L1: Status uses the 7-day `EMERGENCY_DELAY`; the endpoint returns the latest events only, so very old requests may not appear.
- Risk: item 2 (restricted calls gated by canCall, fail-closed; no app-side authority).
