# SHI-54 Engagements revocation side effects
Branch imp/SHI-54/engagement-revocation-effects (stacked on SHI-133). Runner: forge test.

## Specs
- S1 revoke only Approved+resolved engagements of revocable actions; reverts otherwise (was a silent no-op).
- S2 Close the engagement SBT (`setEndedAt`) via try/catch; report `sbtClosed`.
- S3 Keep cooldown; counters untouched; no automatic membership clawback (reported in `EngagementRevocationEffects` for a governance `emergencyBurn`).
- S4 Docs EN/ES; no new access-manager wiring (Engagements already holds the SBT manager role used by `setEndedAt`).

## Tasks
- T1-T3 contract, tests (6), docs. Done.

## Log
- L1 2026-12-12 Source: Linear SHI-54. Risk: item 1/2 (token/SBT state on revocation; governance-only path).
