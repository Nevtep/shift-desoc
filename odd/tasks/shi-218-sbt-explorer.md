# SHI-218 Token and SBT explorer: member profile
Branch: feat/SHI-218/sbt-explorer (off ia/develop). Runners: vitest (web, indexer).

## Specs
- S1: `/communities/:id/members/:address/sbts` lists every SBT a wallet holds by type (WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT) with label, outcome, issue and end dates; revoked or closed tokens are marked.
- S2: Manager page `/communities/[communityId]/members/[address]` shows active counts per kind, the typed list with clear ended states, and the wallet's verifier power when it has one.
- S3: Honest empty, invalid-address and indexer-error states. EN/ES.

## Tasks
- T1 (S1): `profile/sbts.ts` aggregator + `sbt-handlers.ts` endpoint (commit a663513). T2 (S2,S3): `lib/profile/sbts.ts`, i18n, container, page. Inline.

## Decisions
- `engagement_sbts` already stores every ValuableActionSBT kind by subject (`TokenIssued`), so it is the base list; credential and position projections overlay status/outcome and fill in rows whose mint was not indexed. No new table.
- ROLE tokens come from SUCCESS closes (`positions.roleTokenId`) and link back to the position token.
- WORK/INVESTMENT tokens have no end projection yet, so they always read Active; the on-chain `getTokenData` stays the check.
- Out of scope, noted: MembershipToken/CommunityToken balances need chain reads per community module; the membership credential already appears as a CREDENTIAL SBT, and VPT power comes from the verifier roster.

## Log
- L1: SHI-218, wallet-centered SBT explorer with typed SBTs, points, dates, outcome, and balances.
Risk: none (read-only endpoint and page, no new tables).
