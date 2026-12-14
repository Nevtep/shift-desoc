# SHI-319 Manager for the new commerce, token and investor model (admin offers, mint+pay checkout, investor deposit, integrity view)

- Objective: the Manager exposes the redesigned economy: admin-created offers, single-token checkout with atomic mint+pay, investor deposit with plain risk wording, guest reservation cancel, and a reserve/treasury/router integrity view.
- Linear: SHI-319 (I16; finding ECO-21 view part; decisions S1, S2, S3, S6). Branch: `feat/SHI-319/manager-new-economy` from `ia/develop`, cut only after the R1 ABIs are on `ia/develop` (see Interface contract).
- Delivery strategy: `ask-on-risk`; slices of ~400 lines: (A) offers admin, (B) checkout, (C) investor deposit, (D) integrity view, (E) reservation cancel and wording cleanup.
- Test runner: `pnpm --filter @shift/web test:unit` (vitest); Playwright scaffold (`pnpm --filter @shift/web test:e2e`, apps/web/tests/e2e/fixtures.ts) only for a smoke of the checkout route if the fixtures support it. Strict TDD.
- Status: SPEC against ASSUMED interfaces (siblings A1/A2/A3 specs were not on `ia/develop` or in open PRs when this was written: no `odd/tasks` file for SHI-280/288/289/291/290/294/295 exists yet). Every assumed name below is tagged `[ASSUMED]`; T0 reconciles them with the final ABIs before any code.

## Problem (verified in code on `ia/develop` e5c01ca)

- Marketplace panel lets any wallet create offers with a free `stablecoin` and `acceptStable`/`acceptToken` flags (apps/web/components/commerce/marketplace-panel.tsx:33,44-46,118,174-175) because `createOffer` is unrestricted (Marketplace.sol:211-226, audit N-01); housing admin builds offers with `housing.stablecoin()` (housing-admin-panel.tsx:53-54, housing-panel.tsx:91,101).
- Token page shows backed/unbacked modes (community-token-panel.tsx:~58 `modeText`, token-member-panel.tsx `backed` branches) although S2 removes the unbacked mode.
- A buyer needs mint then approve then purchase (several transactions); there is no atomic entry (issue SHI-291).
- Investments: the panel only issues an investment as admin (`InvestmentsPanel` issue form, investments-panel.tsx:~21-50) and the economy copy talks about "ROI objetivo" (apps/web/lib/i18n-economy.ts:48,80-98); docs say "guaranteed Target ROI" (S3 requires plain risk wording). There is no investor deposit screen.
- No view shows reserve vs `totalSupply`, the Safe balance or router accruals together (treasury-panel.tsx shows adapter policy only).

## Interface contract (what this spec assumes from the R1 contract issues)

All `[ASSUMED]` until T0 confirms against the merged ABIs in `apps/web/abis/*.json`:

- SHI-280 `CommunityToken` [ASSUMED]: always backed 1:1 by USDC; `decimals()` equals the backing token's; no `backingMode`, no unbacked `mintTo`; views `totalSupply()`, `backingToken()` and the USDC reserve (balance of the token contract); RESERVE-ONLY (owner correction 2026-12-14): no surplus view, no `depositToTreasury`, no `withdrawFromTreasury`, no emergency withdrawal; `mint`/`redeem` unchanged signatures; redemption fee to treasury. The Safe redeems the community tokens it receives from the RevenueRouter through `CommunityToken.redeem` to obtain USDC.
- SHI-288 `Marketplace` [ASSUMED]: `createOffer`/`updateOffer` restricted (AccessManager), no `stablecoin`/`acceptStablecoin` fields (single payment token = community token), governance can take an offer down (`setOfferActive` or `updateOffer`, name to confirm), `purchase` checks the community is active.
- SHI-291 [ASSUMED]: one atomic function (working name `mintAndPay(offerId, quantity)` on Marketplace or the token) taking one USDC approval and minting community tokens and paying the offer in one transaction; the order shows `paymentToken = community token`.
- SHI-289 [ASSUMED]: one investor entry function (working name `invest(cohortId, amount)` on InvestmentCohortManager) = USDC sent directly to the community Safe, or to the cohort escrow when the cohort uses staged release (SHI-293: one tranche per approved milestone), + investment SBT with `weight` (no `depositToTreasury`, no "treasury surplus"); cohort caps `maxInvestors`, `minInvestment`, `maxTotalRaise`, `startAt` if sized.
- SHI-290/294/295 [ASSUMED]: `settleOrder` permissionless after the window; `TxBuilt` removed from `TreasuryAdapter`; commerce disputes use per-offer refund policy + optional arbitrator (not used by this issue).
- Unchanged and already in the ABI: `HousingManager.cancelReservation` (SHI-226, emits `ReservationCancelled`; indexer handles it).

## Scope

Manager screens only, over the new ABIs. Write paths use `useWriteSurface` from SHI-301.

## Non-goals

- The commerce jury UI (removed, SHI-295); an arbitrator UI beyond showing status (that belongs to the arbitration issue).
- Indexer changes: SHI-320 (this issue consumes endpoints it ships; where an endpoint is missing, T0 records it as a SHI-320 dependency instead of building a shadow source).
- Contract changes; SeedCapital ("put money for a while and get it back" is out of scope, S3); fractional housing.
- Staged release by milestones (S15/I30).

## Specs

- S1. Owner decision S1: "Offers are created by governance (a proposal) or directly by the admin in Admin-managed mode ... One payment token per marketplace: the community token." Admin offers screen (`/communities/[id]/commerce/marketplace/admin`): create/update/take down an offer through `useWriteSurface` (direct when the wallet can call, proposal draft in Governance-managed, otherwise disabled with the reason). The form has no stablecoin address and no accept-stablecoin toggle. A random wallet sees the form disabled with "needs role X".
- S2. Offers list shows the price in community tokens only; legacy orders with another payment token still render (read-only) without breaking.
- S3. Owner decision S2/S6: "Entry for outsiders: one function that mints and pays an offer atomically." Checkout: a wallet holding only USDC buys an offer in one transaction: the UI reads USDC balance/allowance, shows one `approve` (USDC) if needed then the single mint+pay call (EIP-5792 wallet batching may fold the approve in when `wallet_sendCalls` is available; otherwise two transactions, still one mint+pay). Simulate before send; show the community-token amount that will be minted and the USDC that will move; revert reasons mapped (paused, inactive offer, insufficient USDC).
- S4. Token page: unbacked mode and its warnings are deleted; the page shows "Backed 1:1 by USDC", token decimals equal to the backing token's (display uses on-chain `decimals()`, never the hard-coded 6/18), mint, redeem with fee preview ("fee goes to the treasury"), pause state with the reason.
- S5. Owner decision S3: investors cannot withdraw; "risk is total and must be stated plainly ... 'guaranteed Target ROI': reword to a recovery target". Investor deposit screen (`/communities/[id]/economy/investments`, new "Invest" card): amount input, USDC approval, one call; before the button, a fixed plain-language statement (EN/ES) whose text is covered by a test: it says the money enters the community treasury, there is no withdrawal, repayment comes only from future sales of the community through the revenue waterfall up to the cohort's recovery target, and the community can lose all invested money. The words "guaranteed", "guarantee", "ROI" and "return" are forbidden in investor-facing copy; labels use "recovery target" ("Objetivo de recuperación"). A unit test greps the EN and ES investor strings for the forbidden words. The SBT `weight` the deposit will receive is previewed (proportional rule from SHI-289) and shown after confirmation.
- S6. Cohort admin form (`cohorts-panel.tsx`) renames `targetRoi*` labels to recovery-target wording and shows the caps when present; values and ABI fields are unchanged.
- S7. Cancel reservation: guest sees "Cancel reservation" on the reservation page before check-in; calls `HousingManager.cancelReservation`; refund per the policy preview already shown; disabled with the reason after check-in. (Runbook step 2.5.5.)
- S8. Integrity view `/communities/[id]/economy/treasury` (new section): reserve (USDC held by the token), `totalSupply` (no surplus figure: the token is reserve-only), the community Safe USDC balance, cohort escrow balances when staged release is used, router treasury accrual and unclaimed worker/investor entitlements as reported by the indexer/revenue endpoint (net of the SHI-320 double-count fix). Green "Reserve covers supply" only when `reserve >= totalSupply`; otherwise a red alert with the numbers (invariant breach). Values come from chain reads for reserve/supply and from the indexer for accruals; if the indexer is down, accrual fields show "unavailable", never a fabricated zero.
- S9. All new strings EN/ES (i18n parity test); every disabled control shows a text reason; amounts formatted with the token's decimals.
- S10. A permissionless "Settle order" button appears on orders past the window (SHI-290) only if the final ABI exposes it; otherwise not built here.

## Tasks

- T0. Reconcile the `[ASSUMED]` names with the merged R1 ABIs (`apps/web/abis/{CommunityToken,Marketplace,InvestmentCohortManager,TreasuryAdapter,HousingManager}.json`); update this document's Interface contract and Log; if an interface is still missing, stop that slice and list it as a blocker. Route: inline (read only). Risk: none.
- T1 (S1, S2). Failing tests then admin offers form, offer list (`marketplace-panel.tsx`, `marketplace-admin-panel.tsx`, `lib/commerce/*`). Inline. Risk: medium (Manager UX over new ABIs; authority via `useWriteSurface`).
- T2 (S3). Checkout: `lib/commerce/checkout.ts` (pure: amounts, approval need, batching capability), component, tests with mocked wallet. Inline. Risk: medium.
- T3 (S4). Token page cleanup (`community-token-panel.tsx`, `token-member-panel.tsx`, `lib/economy/token-member.ts`, `hooks/useCommunityTokenData.ts`).
- T4 (S5, S6). Investor deposit card + wording test + cohort label rename (`investments-panel.tsx`, `cohorts-panel.tsx`, `lib/economy/investments.ts`, `lib/i18n-economy.ts`).
- T5 (S7). Cancel-reservation button (`housing-panel.tsx`, `lib/commerce/housing*.ts`).
- T6 (S8). Integrity view (`treasury-panel.tsx` + `hooks/useTreasury.ts` + new `lib/economy/integrity.ts` pure function with tests for the equality/under-collateral edge cases).
- T7 (S9, S10). i18n parity, copy review, QA text for Linear.

Edit surfaces (declared): `apps/web/components/commerce/{marketplace-panel,marketplace-admin-panel,housing-panel,housing-admin-panel}.tsx`, `apps/web/components/economy/{community-token-panel,token-member-panel,investments-panel,cohorts-panel,treasury-panel}.tsx`, `apps/web/lib/commerce/*`, `apps/web/lib/economy/*`, `apps/web/lib/i18n-economy*.ts`, `apps/web/hooks/{useMarketplaceData,useCommunityTokenData,useInvestments,useTreasury}.ts`, new files under `apps/web/components/economy/` and `apps/web/components/commerce/`. Shared with SHI-301 (`community-token-panel.tsx`, `module-call-form.tsx` consumers): SHI-301 lands first; this issue rebases and never re-adds a direct-write path. Must not touch `apps/web/lib/i18n.ts` navigation (SHI-327/other areas) beyond additive keys.
Dependencies on contract ABIs: SHI-280 (token), SHI-288 (offers), SHI-291 (mint+pay), SHI-289 (investor entry) as the issue states; SHI-290 for settle (S10, optional). Indexer: SHI-320 for accrual figures and dispute states. Manager: SHI-301 (`useWriteSurface`).

## Checks

- `pnpm --filter @shift/web test:unit`
- `pnpm --filter @shift/web test:e2e` for a checkout smoke only when fixtures allow
- `node scripts/copy-web-abis.js` produced no unexpected diff (ABIs in sync) before T1
- QA (Base Sepolia): "Admin creates an offer; a USDC-only wallet buys it in one transaction; an investor deposits and sees the risk wording and SBT weight; the integrity view shows reserve >= totalSupply."

## Open questions

- Which doc/slice owns the guest "Cancel reservation" button: triage lists it as housing FIX-CODE (I08) and this issue's brief lists it. Default: this issue builds the button (UI-only, ABI already exists); if the I08 housing spec in A2 already includes it, drop S7 here and note it in the Log.
- EIP-5792 availability differs per wallet. Default: feature-detect `wallet_getCapabilities`; fall back to approve + call.

## Log

- L1 (2026-12-14, owner request via triage): "Admin offers (direct or via proposal), single-token checkout with mint+pay in one transaction, investor deposit screen with plain-language risk wording (a recovery target, never a guaranteed return), and a revenue/treasury integrity view (reserve vs totalSupply, surplus, router accruals)." Dependencies: "Blocked by the R1 ABIs: I01 (SHI-280), I03 (SHI-288), I06 (SHI-289), I02 (SHI-291)."
- L2 (2026-12-14): current-state claims verified by reading (file:line above); interface section is ASSUMED because no sibling spec had been published; T0 is the reconciliation gate.
