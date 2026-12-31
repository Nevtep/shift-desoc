# SHI-288 Marketplace as the community storefront (I03)

> Superseded (2026-12-16): the store is StoreCatalog plus Marketplace, paid in USDC or another accepted currency; the admin or store-manager position holders create offers and the seller is the community treasury or whoever delivered, see odd/tasks/usdc-direct-ration-model.md

Linear: SHI-288 (Improvement, Shift Protocol, `domain:contracts`, `workflow:needs-spec`). Delivery branch: `imp/SHI-288/marketplace-storefront` cut AFTER SHI-280 merges (same C1 files). Delivery strategy: `ask-on-risk`, work-unit commits, high-risk slices alone. Test runner: Foundry (`pnpm forge:test`); web `pnpm --filter @shift/web test:unit`; indexer `check:events`/`check:compat`.
Batch position: C1 step 2 of `I01 -> I03 -> I04 -> I35 -> I02 -> I08`. Sources: triage S1, rows D-03, D-09, ECO-07, N-01, Engram `decisions/commerce-community-token`.

## Objective

The Marketplace is the community's own storefront: no third-party sellers, no seller commission. Offers are created only by governance (a proposal) or directly by the admin in Admin-managed mode. One payment token (the community token). Every sale goes 100% to the RevenueRouter waterfall; the seller-payout fallback is deleted.

## Problem (verified, `contracts/modules/Marketplace.sol`)

- `createOffer` has no `restricted` (:211-223): anyone can create offers while `_communityActive`, and the caller sets `stablecoin` (:220, used at :328) and becomes `seller` (:232) (N-01).
- `updateOffer` is seller-only (:254-257): governance cannot take an offer down (D-09).
- `purchase` does not check `_communityActive` (:275-316); only `createOffer` does (:224).
- `_payoutSeller` (:445-467): routes to RevenueRouter only if `revenueRouter.supportedTokens(token)`, else `safeTransfer(offer.seller, amount)` (:465): the fallback pays a seller, contradicting S1 (D-03/ECO-07).
- Two payment channels (community token with discount, stablecoin) via `acceptCommunityToken`/`acceptStablecoin`/`communityTokenDiscountBps`/`stablecoin`/`pricingCurrency` (:69-74) and `_calculatePrice` (:321-352).
- `cohortTag` stored (:76, :243) and never read (N-03; semantics belong to I07/SHI-292 in area A2; this spec only keeps the Marketplace side compatible).
- Verified OK: `Marketplace` already holds escrow and calls `revenueRouter.routeRevenue(token, amount)` (:462) under `REVENUE_ROUTER_DISTRIBUTOR_ROLE` granted to the Marketplace (`scripts/hardhat/community-deploy-lib.ts:1024`).
- Access semantics (inferred from OZ AccessManager, to prove in T1): a `restricted` function with no function-role mapping requires the AccessManager `ADMIN_ROLE`; in Admin-managed mode that is the deployer/admin wallet, in Governance-managed mode the timelock (comment at `community-deploy-lib.ts:1005`). So `restricted` alone satisfies "governance or admin, no extra offer-creator role".

## Scope

In: `Marketplace.sol` offer model, purchase pricing, payout path, activity check, tests (`test/MarketplaceDisputes.t.sol`, `MarketplaceHousing.t.sol`, `MarketplaceRevenueRouter.t.sol`), deploy-script helpers that create offers, ABIs, consumer compile fixes.
Out of scope: settle/fulfil authorization (I04/SHI-290), refund policy and arbitrator (I35/SHI-295), mint-and-pay (I02/SHI-291), cohort semantics (I07), Manager offer form UX and indexer schema changes beyond keeping them compiling (A4), docs EN/ES (I20).

## Non-goals

- No new role (owner S5: "no new sub-roles"). No seller commission or fee. No multi-token or stablecoin path. No operator-rotation function (the operator is not the payee; see S5).

## Specs

- S1 (owner S1, verbatim) "The Marketplace is the community's own storefront, not a third-party marketplace. No random sellers, no seller commission. Offers are created by governance (a proposal) or directly by the admin in Admin-managed mode; today `createOffer` is unrestricted and the seller picks any `stablecoin` address (defect)." Acceptance: `createOffer` is `restricted`; a random wallet reverts with `AccessManagedUnauthorized`; the admin (Admin-managed fixture) and the timelock executing a proposal (Governance-managed fixture) succeed; no function-role mapping is added in this issue.
- S2 (owner S1, verbatim) "One payment token per marketplace: the community token." Acceptance: `Offer` loses `stablecoin`, `acceptStablecoin`, `acceptCommunityToken`, `pricingCurrency`, `communityTokenDiscountBps`; `purchase(offerId, params)` takes no `paymentToken` argument and always pays in `communityTokens()`; `Order.paymentToken` is kept (set to the community token) so event/indexer shapes `OrderCreated(.., paymentToken, ..)` stay compatible. `purchase` reverts if the community token is unset. `basePrice` is in community-token units (1:1 with the backing USDC units after SHI-280 decimals parity). (Open question Q1 on the discount.)
- S3 (owner S1, verbatim) "Every sale goes entirely to the RevenueRouter waterfall (workers by position points = salaries, treasury for operations, investors by cohort). The 'seller' is only an operational role (who fulfills/settles), not the payee. Remove the fallback that pays the seller directly." Acceptance: a single internal `_routeRevenue(order, amount)` calls `revenueRouter.routeRevenue(communityToken, amount)` after `forceApprove`; the `else safeTransfer(offer.seller, ...)` branch no longer exists; `seller` receives 0 in every path (settle, dispute PAY_SELLER, `cancelFromProduct` seller share). `purchase` reverts `RoutingUnavailable` when `revenueRouter == address(0)` or the community token is not `supportedTokens` in the router (fail closed at purchase so escrow is never created when routing is impossible). The two existing fallback tests (`test_PaySellerOutcomeFallsBackWhenRouterTokenUnsupported`, `testSettleFallsBackWhenTokenUnsupported`) are inverted into revert tests.
- S3b (owner correction 2026-12-14, verbatim) "SHI-288 (I03: sale proceeds reach the Safe as community tokens through the RevenueRouter waterfall treasury share, 100% of sales through the router)". Acceptance: the Marketplace never converts or redeems; proceeds stay community tokens inside the RevenueRouter; the treasury share of the waterfall is claimed/withdrawn to the community Safe (`RevenueRouter.withdrawTreasury`, A2) as community tokens; the Safe then calls `CommunityToken.redeem` to obtain USDC (1:1 minus the redemption fee, which returns to the Safe itself). A Foundry test covers sale -> settle -> router treasury share -> Safe-address redeem with the reserve invariant intact (uses SHI-280 token; no `depositToTreasury` exists).
- S4 (D-09) `updateOffer` is `restricted` (governance/admin can take an offer down: `active=false`); the former seller can no longer modify offers. `purchase` also reverts `CommunityNotActive` when `!_communityActive` (D-09). Acceptance tests for each.
- S5 `Offer.seller` is kept as a field name (ABI/indexer compatibility) but means the OPERATOR: `createOffer` takes an explicit `operator` address (non-zero) instead of using `msg.sender`, because the creator is the timelock/admin. The operator only fulfils/settles (I04 changes who may settle); it is never a payee.
- S6 `cohortTag` is stored unchanged and exposed in `OfferCreated`-adjacent reads exactly as today; the router call is isolated in `_routeRevenue` so I07 changes one place (RevenueRouter may later take the tag as a parameter). Acceptance: a test pins `getOffer(id).cohortTag` round-trip.
- S7 New `createOffer` signature (default; see T2): `createOffer(OfferKind kind, address productContract, uint256 productId, uint256 basePrice, uint256 cohortTag, address operator, string metadataURI) restricted returns (uint256)`. Event `OfferCreated(offerId, communityId, seller=operator, kind, productContract, productId)` unchanged. ABI changes ride R1 (single redeploy).
- S8 Housing offers: `kind == HOUSING` requires `productContract != address(0)`; `GENERIC` requires `productContract == address(0)` (new validation, reverts `Errors.InvalidInput`). Needed because the price now always comes from the module for HOUSING (`_calculatePrice` :342-344) and a GENERIC offer must not call a module.

## Tasks (strict TDD)

- [x] T1 (S1, S3, S4) RED tests: random wallet cannot `createOffer`/`updateOffer`; admin and a governance-executed call can; `purchase` while community inactive reverts; unsupported-token purchase reverts `RoutingUnavailable`; seller balance stays 0 after settle and PAY_SELLER dispute; invert the two fallback tests. Files: `test/MarketplaceDisputes.t.sol`, `test/MarketplaceRevenueRouter.t.sol`, new `test/MarketplaceStorefront.t.sol`; reuse the Governance-managed fixture from `test/DeploymentRoleWiring.t.sol`/`test/Wiring.t.sol` (read before writing). Route: inline. Risk: item 1/3.
- [x] T2 (S2, S3, S5-S8) `Marketplace.sol` implementation + update remaining tests (`MarketplaceHousing.t.sol` offers/quote tests, price without discount). Route: inline. Own commit slice. Risk: item 1/3 (money path, ABI).
- T3 ABI regeneration (`pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `node scripts/copy-web-abis.js`, `node scripts/copy-ponder-abis.js`) and minimal compile-level fixes in `apps/web/lib/commerce/marketplace.ts`, `apps/web/components/commerce/marketplace-panel.tsx`, `marketplace-admin-panel.tsx` (admin form: remove stablecoin/discount/payment-token inputs, add operator), `apps/indexer/src/commerce/marketplace-handlers.ts` only if event shapes changed (they should not). Route: inline; Manager UX redesign stays with A4/I16 (SHI-319). Risk: item 3.
- [~] T4 deploy helpers: any script that calls `createOffer` (grep `scripts/` and `apps/web/lib/deploy`) adopts the new signature. Route: inline. Risk: item 5.

## Edit surfaces (C1-exclusive)

`contracts/modules/Marketplace.sol`, `test/Marketplace*.t.sol`, `test/MarketplaceStorefront.t.sol` (new), generated ABIs from T3, the web/indexer files named in T3, scripts named in T4.

## Checks

```
forge test --match-path "test/Marketplace*.t.sol"
pnpm forge:test
pnpm forge:cov
pnpm cov:gate
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
```

## Interface seams other areas depend on

- RevenueRouter payout call (A2, I05/SHI-281 and I07/SHI-292): the Marketplace calls `revenueRouter.routeRevenue(address token, uint256 amount)` after `forceApprove(router, amount)` from ONE internal function `_routeRevenue`; the Marketplace holds `REVENUE_ROUTER_DISTRIBUTOR_ROLE`. If I07 adds a cohort argument it edits only `_routeRevenue` and reads `offer.cohortTag`. The token routed is always the community token, which must be `supportedTokens` (wizard/Bootstrap already do `setSupportedToken`, `BootstrapCoordinator.sol:455-470`).
- Wizard/Bootstrap (A3/A4, I24/SHI-327): after this change `createOffer` needs the admin (Admin-managed) or a proposal (Governance-managed); the Manager write surface must use "direct call when the wallet can call, else proposal, else disabled with reason" (owner S5).
- ABIs for A4: `Marketplace.createOffer`, `updateOffer`, `purchase`, `Offer` tuple of `getOffer`/`offers` all change; `OfferCreated`, `OrderCreated` event shapes do not.
- I08 (housing): housing purchases use `purchase(offerId, params)` and pay in community tokens.

## Open questions

- Q1 Keep a community-token discount on offers? Default: remove (`communityTokenDiscountBps` becomes meaningless with a single payment token; owner decisions mention no discount). If the owner wants member pricing later it is a separate issue.

## Risk

Risk: item 1/3 (money path, public ABI). Independent verifier required for T2; separate-session completeness audit before PR.

## Log

- L1 (2026-12-14) Owner request, verbatim from the parent session: "Write the ODD feature documents ... SHI-288 (I03 Marketplace as community storefront) ... the Marketplace is the community's own storefront, no third-party sellers or commission, offers created by governance proposal or directly by the admin in Admin-managed mode (no extra offer-creator role), single payment token = the community token, every sale goes 100% to the RevenueRouter waterfall ... The `cohortTag` semantics belong to the A2 spec (I07), only keep the Marketplace side compatible."
- L2 (2026-12-14) Grounding: read `Marketplace.sol` 1-582, `IModuleProduct.sol`, `community-deploy-lib.ts:855-1080`, `BootstrapCoordinator.sol:455-485`, test names. Verified from code: unrestricted `createOffer`, seller fallback, no active check in purchase. Inferred: unmapped restricted selector = ADMIN_ROLE (prove in T1).
- L3 (2026-12-14) Owner correction relayed by the parent session: sale proceeds reach the Safe as community tokens through the RevenueRouter waterfall treasury share (100% of sales through the router); the Safe redeems community tokens received from the router to obtain USDC; the token has no deposit/withdraw treasury functions (SHI-280). Added S3b.
- L4 Spec-only document; no code changed. Mirror: Engram topic `odd/shi-288-marketplace-storefront/tasks`.
- L5 (2026-12-14, implementation) T1+T2 commit `git log -1` of "feat(contracts): make the Marketplace the community storefront". RED: `forge test --match-path test/MarketplaceStorefront.t.sol` failed to compile against the old API ("Wrong argument count ... 7 arguments given but expected 11"), then GREEN after the rewrite. Full `forge test`: 666 passed, 0 failed (44 suites). Existing fixtures migrated through `test/utils/StorefrontFixture.sol` (real RevenueRouter, 100% treasury policy, community token = the mock stablecoin of each fixture).
- L6 Q1 resolved with the default: discount removed. Seller fallback tests inverted into revert tests (`test_RevertWhen_PurchasingWithRouterTokenUnsupported`, `testPurchaseRevertsWhenTokenUnsupportedByRouter`); settle/PAY_SELLER/cancel tests now assert seller balance unchanged and `router.treasuryAccrual == amount`.
- L7 Deviation: the "governance-managed fixture" of S1 is simulated by granting `ADMIN_ROLE` to a timelock-like address in `MarketplaceStorefrontTest` (the real wiring needs a full governance fixture; the unmapped-selector => ADMIN_ROLE inference is proven by the test). T3 (ABIs, web/indexer) and the `scripts/` part of T4 (no script calls `createOffer`; verified by grep) are deferred to freeze wiring.

## Integration wiring needed at freeze

- `Marketplace` ABI: `createOffer(kind, productContract, productId, basePrice, cohortTag, operator, metadataURI)` restricted; `purchase(offerId, params)` (no payment token); `Offer` tuple loses `pricingCurrency, acceptCommunityToken, acceptStablecoin, communityTokenDiscountBps, stablecoin`; `updateOffer` restricted; new errors `RoutingUnavailable`, `CommunityTokenNotSet`; removed `PaymentTokenNotAccepted`, `InvalidDiscount`. Events unchanged.
- Web: `apps/web/components/commerce/marketplace-panel.tsx:117` and `housing-admin-panel.tsx:54` (`createOffer`/`purchase` calls), `apps/web/lib/commerce/marketplace.ts`, `marketplace-admin-panel.tsx` (remove stablecoin/discount/payment-token inputs, add operator; admin or proposal only).
- Deploy: wizard configure must run `setCommunityToken`, `setRevenueRouter`, router `setSupportedToken(communityToken)` and grant `REVENUE_ROUTER_DISTRIBUTOR_ROLE` to the Marketplace BEFORE any purchase (purchase now reverts `RoutingUnavailable`/`CommunityTokenNotSet` otherwise); `createOffer`/`updateOffer` need an admin (Admin-managed) or a proposal (Governance-managed), no new role.
- L8 (review of PR #184) T4 unticked: the deploy lib and wizard executor were NOT changed to the new `createOffer`/`purchase` signatures (DEPLOY WIRING RULE); that adoption waits for freeze. See the wiring list below for the full set.

## Integration wiring needed at freeze (A1 review additions)

- `scripts/hardhat/community-deploy-lib.ts`: `HousingManager` ctor is now `(manager, communityId)` (:866-870); `treasuryStableToken` default is `founderAddress` (an EOA) but the `CommunityToken` ctor now calls `decimals()` on the backing token (:292), so a real ERC-20 is required; `maxSupply` `parseEther(1e6)` (:839) is wrong for a 6-decimal backing token (use `1_000_000 * 10**decimals`).
- Stale ABIs/bytecode: Marketplace (`purchase`, `purchaseWithBacking`, `createOffer`, `consume` with `orderId`), HousingManager (ctor, no stake), CommerceDisputes, CommunityToken.
- Access matrix / roles to map: `Marketplace.createOffer/updateOffer/setRefundPolicy` (admin/timelock), `CommerceDisputes.setArbitrator/setDisputeTemplate/withdrawNative` (admin/timelock), `HousingManager.createUnit/updateUnit/setCommunityTreasury/setParamController` (admin/timelock).
- Deploy step: `HousingManager.setCommunityTreasury(treasury)` BEFORE any `createUnit` (it reverts `TreasuryNotSet` otherwise).
