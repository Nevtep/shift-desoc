# SHI-325 Cross-community reputation profile view (SBTs, WORK, verifier reputation)

- Objective: one public, read-only profile per wallet aggregating its SBTs, WORK reputation and verifier accuracy across every community, so reputation earned in one community is visible and verifiable from any other.
- Linear: SHI-325 (I31; findings V24, N-07; decision S20 "portable reputation"). Branch: `feat/SHI-325/reputation-profile` from `ia/develop`, after SHI-302 (and SHI-279 for WORK points).
- Delivery strategy: `ask-on-risk`; indexer aggregate (T1-T3) then Manager page (T4-T6).
- Test runner: `pnpm --filter @shift/indexer run test:unit` / `test:integration`, `check:events`, `check:compat`, `pnpm --filter @shift/web test:unit`. Strict TDD.
- Status: SPEC (no code changed by this document).

## Problem

- The indexer already exposes per-community SBTs (`GET /communities/:communityId/members/:address/sbts`, apps/indexer/src/profile/sbt-handlers.ts:9-28) and a wallet-wide list (`GET /wallets/:address/sbts`, :30-39, built by `buildWalletProfileResponse` apps/indexer/src/profile/sbts.ts:104-119 with per-community `counts` and `totalPoints`). The Manager profile page (apps/web/app/profile/page.tsx -> `ProfileOverview`) is the connected wallet's own view, not a public, linkable profile for any address. Verified.
- Missing pieces: WORK reputation points separate from position/role points (SHI-279 S12 adds `reputationPoints`; today `totalPoints` sums position/role points only), verifier accuracy (SHI-302), and community names so a reader sees where the reputation was earned. Verified/planned from SHI-279 and SHI-302 docs.
- On-chain SBTs and WORK tokens are already public; owner S20: "'Portable' = reputation earned in one community is publicly visible/verifiable from any other. On-chain SBTs/WORK tokens are already readable cross-community; the missing piece is an aggregated profile view in the indexer/Manager (I31). Not a protocol change."

## Scope

Indexer aggregate endpoint + a public Manager route `/profile/[address]` (read-only), reachable from member lists and from the connected wallet's own profile.

## Non-goals

- Any contract change, a new on-chain registry of reputation, bridging or attestations (no protocol change).
- Computing WORK points (SHI-279) or verifier accuracy (SHI-302): this issue only aggregates and shows them. No score that blends WORK points with verifier accuracy: they stay separate numbers (S8 of the SHI-302 independence rule; S13 owner decision).
- Privacy toggles or hiding: all data shown is already public on-chain; the page says so.
- Ranking/leaderboards, off-chain identity (ENS display is optional, see Open questions).

## Specs

- S1. Owner decision S20 as quoted above. Issue QA: "A wallet active in two communities shows both sets of SBTs/WORK and its verifier accuracy on one profile page."
- S2. New endpoint `GET /wallets/:address/reputation` (input validated with the same `^0x[0-9a-f]{40}$` rule as sbt-handlers.ts:31-32; 400 otherwise; 200 with empty `communities: []` for an address with no activity, never 404) returning per community: `communityId`, `communityName` (from the community projection), SBT `counts` by subtype (CREDENTIAL/POSITION/ROLE/WORK/INVESTMENT as the existing builder reports), `reputationPoints` (WORK, from SHI-279's read model, null until that issue lands), `verifier: {votes, matches, missed, accuracyBps} | null` (from SHI-302 `/verifiers/:address/reputation` read model), `firstSeenAt`. Totals across communities are sums of the same unit only (points with points); no cross-metric score.
- S3. The existing `GET /wallets/:address/sbts` and `/communities/:communityId/members/:address/sbts` keep their shape (differential test: same JSON before/after for a fixture).
- S4. Aggregation is a pure function in `apps/indexer/src/profile/reputation.ts` (rows in, response out), unit-tested with a wallet active in two communities, a wallet with one revoked WORK token (not counted, SHI-279 S10), a wallet with verifier rows but no SBTs, and an unknown wallet.
- S5. Manager route `/profile/[address]`: read-only, no wallet needed, shows header (address, copy button, explorer link), per-community cards (name linked to the community, SBT counts, WORK reputation, verifier accuracy "x of y votes matched the final outcome"), and a footer sentence: "Everything on this page is public on-chain data aggregated by the Shift indexer." When the indexer is down, the page shows "unavailable" and never fabricated zeros. EN/ES.
- S6. The connected wallet's own `/profile` links to its public page; member lists (`apps/web/components/members/*`) link each address to `/profile/[address]`. Links are additive (no existing route changes).
- S7. Verifiability: each SBT row links to its mint transaction (`txHash` from the SBT projection, existing explorer helper `lib/engagements/explorer.ts`), so a visitor can verify on-chain.
- S8. `check:events`/`check:compat` unchanged (no event consumed); schema unchanged unless SHI-279/302 tables are the sources (no new table in this issue).

## Tasks

- T1 (S4). Failing unit tests for `buildWalletReputationResponse`, then implement. Route: inline. Risk: item 6 avoided by tests (indexer projection read model; no event change) -> low/medium.
- T2 (S2, S3). Endpoint + integration test, differential test for the two existing endpoints. Inline.
- T3. Wire `communityName` from the community projection (`communities` table via `apps/indexer/src/communities/*`); handle missing names.
- T4 (S5, S7). Failing component tests then `apps/web/app/profile/[address]/page.tsx`, `apps/web/components/profile/public-profile.tsx`, `apps/web/hooks/useWalletReputation.ts` (uses `useApiQuery`), `apps/web/lib/profile/reputation.ts`. Inline. Risk: low. **Status: web DONE 2026-12-14 (branch feat/manager-gap-fix)**
- T5 (S6). Links from `ProfileOverview` and the members lists. **Status: web DONE 2026-12-14**
- T6. i18n EN/ES, QA text for Linear, docs note left to the docs issue (do not edit docs/EN here). **Status: web DONE 2026-12-14 (i18n EN/ES + QA text in `## Log` L3); docs untouched**

Edit surfaces (declared): `apps/indexer/src/profile/reputation.ts` (new), `apps/indexer/src/profile/sbt-handlers.ts` (one new `ponder.get`), `apps/indexer/test/{unit,integration}/wallet-reputation*.test.ts` (new), `apps/web/app/profile/[address]/*` (new), `apps/web/components/profile/*` (new file + one link in `profile-overview.tsx`), `apps/web/components/members/*` (link only), `apps/web/hooks/useWalletReputation.ts` (new), `apps/web/lib/profile/*`, `apps/web/lib/i18n*.ts` (additive keys). Does not touch `ponder.schema.ts`.
Dependencies: SHI-302 (verifier read model; block), SHI-279 (WORK `reputationPoints`; the field is nullable so this issue can merge before it and fill in after). No contract ABI dependency.

## Checks

- `pnpm --filter @shift/indexer run test:unit`, `pnpm --filter @shift/indexer run test:integration`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`
- `pnpm --filter @shift/web test:unit`
- QA (Base Sepolia): a wallet active in two communities shows both sets of SBTs/WORK and its verifier accuracy on one profile page, reachable without connecting a wallet.

## Open questions

- None blocking. Default: addresses shown as shortened hex with copy (no ENS resolution on Base Sepolia).

## Log

- L1 (2026-12-14, owner request via triage): "Aggregated public profile of a wallet's SBTs, WORK and verifier reputation across communities, so reputation earned in one community is visible and verifiable from any other. Not a protocol change: on-chain SBTs/WORK tokens are already public; the indexer aggregates and the Manager shows it." Blocked by I28 (SHI-302).
- L2 (2026-12-14): grounded in apps/indexer/src/profile/sbt-handlers.ts:9-39, sbts.ts:104-119, apps/web/app/profile/page.tsx, odd/tasks/shi-279-engagement-reputation.md S12-S13 (verified by reading); the community-name join is inferred from the `communities` projection and is confirmed in T3.
- L3 (2026-12-14, web session, branch feat/manager-gap-fix): T4/T5/T6 web landed; indexer T1-T3 are the other session's.
  - Files: `app/profile/[address]/page.tsx` (server page, localized heading/metadata via `getServerLocale`), `components/profile/public-profile.tsx`, `hooks/useWalletReputation.ts` (`useApiQuery`), `lib/profile/reputation.ts` (parse, paths, `communityDisplayName`), strings `profile` section of `lib/i18n-reputation.ts`. Links: `ProfileOverview` ("View my public profile") and member list/approval queue addresses in `components/members/members-panel.tsx` (additive, lowercase).
  - ASSUMED shape (S2): `GET /wallets/:address/reputation` -> `{ address, communities: [{ communityId, communityName|null, counts: {CREDENTIAL,POSITION,ROLE,WORK,INVESTMENT}, reputationPoints|null, verifier: {votes,matches,missed,accuracyBps|null}|null, firstSeenAt|null }] }`. `reputationPoints = null` renders "Not available yet" (no zero); `verifier = null` renders "No verifier activity in this community"; `votes = 0` renders "No resolved votes yet"; missing name falls back to "Community #id". A non-2xx or an unexpected 200 body renders "Unavailable: the indexer could not be read..." with Retry (never zeros); `communities: []` renders the empty state.
  - S7: SBT rows (kind, token id, status, "Mint transaction" link via `txExplorerUrl` on the default chain) come from the existing `GET /wallets/:address/sbts` `items` (txHash), matched by `communityId`; if that call fails only the SBT list is flagged unavailable, the reputation cards stay. The reputation response carries no chainId, so explorer links use the default chain.
  - RED/GREEN: `tests/unit/profile/reputation.test.ts`, `components/profile/public-profile.test.tsx` failed first on missing modules, then GREEN (19 tests) plus page test (2), members links (2, RED observed before editing members-panel) and ProfileOverview link (1; RED observed by temporarily removing the link, then restored).
  - QA (Base Sepolia): open `/profile/<address>` without connecting a wallet for a wallet active in two communities: both community cards show SBT counts, WORK reputation and "x of y votes matched the final outcome"; each SBT links to its mint transaction; from the connected `/profile` and from a community members list the address links to this page; footer reads "Everything on this page is public on-chain data aggregated by the Shift indexer."
