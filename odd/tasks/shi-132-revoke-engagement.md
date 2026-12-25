# SHI-132 Revoke an engagement from the Manager

> Superseded (2026-12-17): engagement revocation was removed and Engagements has no revoke function, so there is no Revoke action, see contract commit 5a0cf736

Branch: feat/SHI-132/revoke-engagement (off ia/develop). Runner: vitest (web).

## Specs
- S1: Approved engagements show a Revoke action; others show nothing.
- S2: `verified` direct authority: confirm step, then `Engagements.revoke(engagementId)` via the generic module executor.
- S3: Without direct authority and with a governor: the exact call becomes a `module_call` proposal draft; otherwise disabled with the authority reason.
- S4: Contract reverts (not revocable, not approved) map to readable messages. EN/ES.

## Tasks
- T1 (S1-S4): `lib/engagements/revoke.ts`, `lib/i18n-revoke.ts`, `components/engagements/engagement-revoke.tsx`, wired into engagement detail. Inline.

## Decisions
- Indexer already projects `EngagementRevoked` (status REVOKED), so no indexer change.
- Revocability is enforced by the contract (`action.revocable`); the UI does not pre-read it and explains the revert.

## Log
- L1: SHI-132, revoke an engagement from the Manager (admin direct + governance proposal), reusing the SHI-137 proposal-prefill pattern.
Risk: item 2 (UI authority routing; contract enforces).
