# SHI-221 Co-housing for guests and hosts

Objective: guests book and run stays, hosts manage units, investors stake backing, from the Manager. Branch: feat/SHI-221/housing-member. Runner: vitest.

## Specs
- S1: Indexer projects HousingManager units and reservations; endpoint `/communities/:id/housing?guest=` with summary.
- S2: Guest picks dates, sees nights and total (unit nightly price x nights, 1-90 nights) and books via a Marketplace HOUSING offer (`params = abi.encode(uint64,uint64)`), approving the stablecoin first.
- S3: Guest checks in (not before check-in date) and checks out; reservations show status.
- S4: Unit owner pauses/resumes the unit; any investor stakes/unstakes backing (approve first).

## Tasks
- T1 (S1) indexer schema, handlers, helpers + test (RED first).
- T2 (S2-S4) pure helpers `lib/commerce/housing.ts` + tests (RED first).
- T3 (S2-S4) panel, hook, EN/ES, route `commerce/housing`.

## Log
- L1: The unit offer must exist in the Marketplace (kind HOUSING); the panel scans the latest offers on-chain to find it and says so when missing. Creating that offer is a Marketplace/host action (SHI-220 createOffer is GENERIC only).
- L2: Commerce hub/tab come from SHI-220; link to `commerce/housing` is added once that PR is merged.
- Risk: none (additive indexer tables and a new route).
