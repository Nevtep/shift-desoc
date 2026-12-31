# SHI-223 gap: profile SBT / worker-points route and profile page wiring
Branch: feat/SHI-223/profile-sbt (off ia/develop). Runners: vitest (web, indexer).
Scope given by the coordinator: the profile SBT/points indexer route plus `profile-overview.tsx` wiring; the rest of the SHI-223 audit matrix is not in this PR.

## Specs
- S1: `/wallets/:address/sbts` returns a wallet's SBTs across communities: per-community counts and total points, plus the flat typed list (each item carries communityId and points).
- S2: Points are reported only where the indexer knows them (position types, so POSITION and ROLE tokens); closed or revoked tokens do not add to totals; unknown stays null, never invented.
- S3: `/communities/:id/members/:address/sbts` also carries points and `totalPoints`; the member profile list shows points.
- S4: `/profile` shows "My SBTs" per community with counts, points and a link to the community profile; honest empty and error states. EN/ES.

## Tasks
- T1 (S1-S3): indexer `buildWalletProfileResponse` + `/wallets/:address/sbts` (commit 3e4bf9e). T2 (S3,S4): web summary component, profile wiring, i18n. Inline.

## Decisions
- WORK points are not indexed (the valuable action table has no points column and `TokenIssued` does not carry them), so WORK/CREDENTIAL/INVESTMENT show no points. Indexing them needs either the action's points on the registry projection or a `getTokenData` read; left as a follow-up.

## Log
- L1: Coordinator: "SHI-223 gap: profile SBT/worker-points route in the indexer plus the profile page wiring (profile-overview.tsx), PR from feat/SHI-223/profile-sbt".
Risk: none (read-only endpoints and UI, no schema change).
