# SHI-296 Housing through the Marketplace: remove stake/stablecoin, community owns units, Manager cancel button (I08)

Linear: SHI-296 (Improvement, Shift Protocol, `domain:contracts`, `workflow:needs-spec`; includes the Manager part). Follow-up of SHI-226. Delivery branch: `imp/SHI-296/housing-through-marketplace` cut AFTER SHI-291 merges (HousingManager is shared with SHI-290's one-line `checkOut` hook). Delivery strategy: `ask-on-risk`, work-unit commits, high-risk slices alone, the web slice separate. Test runner: Foundry (`pnpm forge:test`); web `pnpm --filter @shift/web test:unit`; indexer `check:events`/`check:compat`.
Batch position: C1/C3 last step `I01 -> I03 -> I04 -> I35 -> I02 -> I08`. Sources: triage S4, rows N-04, D-14, P-02, P-04, R-06.

## Objective

Units are created by governance and owned by the community; reservations are paid in community tokens through the Marketplace; HousingManager moves no stablecoin and has no staking; reservations link to their Marketplace orders; the community refund policy is wired in every deploy path; the guest has a "Cancel reservation" button in the Manager.

## Problem (verified, `contracts/modules/HousingManager.sol`)

- `stakeForUnit`/`unstakeFromUnit` (:239-271) pull and return stablecoin; they pay nothing and are a dead-end deposit (N-04); state `stablecoin` (:107), `Unit.stakedBacking` (:63), `investorStakes` (:104), events `UnitStaked/UnitUnstaked` (:126-128), view `getInvestorStake` (:543), constructor arg `_stablecoin` (:176-181).
- `createUnit(address unitOwner, ...)` is `restricted` (:190-196) (good) but mints the unit ERC1155 to an arbitrary `unitOwner` (:212); `updateUnit` is owner-only (:221-224), which cannot work when the owner is a Safe/treasury.
- Dead order link: `Reservation.orderId` is always 0 (`consume` writes `orderId: 0` at :341), `ReservationCreated` is emitted with orderId 0 (:353), and `orderToReservation` (:101) is never written (P-04).
- Refund params wiring (P-02): `setParamController` is `restricted` (:420) and the keys `HOUSING_CANCEL_CUTOFF`/`HOUSING_CANCEL_LATE_REFUND_BPS` are read at :465-468, but a grep of `scripts/hardhat/community-deploy-lib.ts` and `apps/web/lib/deploy/factory-step-executor.ts` finds no `setParamController` call for HousingManager and no writes of the keys (verified by grep 2026-12-14); `contracts/` has no other definition of those keys.
- Guest cancellation exists on-chain (`cancelReservation` :429-451, SHI-226, tests `test/HousingCancellation.t.sol`) but `apps/web/components/commerce/housing-panel.tsx` (205 lines) only reads `getCancellationRefundBps` and shows a refund preview (:42, :188); it has no button (verified by grep: no write call to `cancelReservation`).
- Indexer handlers exist for `UnitStaked`/`UnitUnstaked` (`apps/indexer/src/commerce/housing-handlers.ts:41, :50`).
- Verified OK: `consume`/`onOrderSettled` are `restricted` (:317, :362), the Marketplace holds `HOUSING_MARKETPLACE_CALLER_ROLE` (`community-deploy-lib.ts:1042`); `createUnit` mints exactly one ERC1155 per unit (:212).

## Scope

In: `HousingManager.sol`, `IModuleProduct.sol` (one added argument), `Marketplace.sol` (pass the order id to `consume`; nothing else), deploy wiring (constructor args, treasury, param controller), tests, ABIs, indexer cleanup of stake handlers/schema, Manager cancel button (web).
Out of scope: fractional ownership/timeshare tokens (owner: OUT, see S8), investing in a house (same cohort flow as any project, I06/I07 in A2), commerce dispute policy (I35), settle/fulfil (I04 already adds the `checkOut` hook), docs EN/ES (I20), Manager housing admin redesign (A4, I16/SHI-319).

## Non-goals

- No new roles. No stablecoin in HousingManager. No no-show/timeout settlement path (see Q2). No per-unit offers created automatically (offers are created by governance per SHI-288).

## Specs

- S1 (owner S4, verbatim) "Remove `stakeForUnit`/`unstakeFromUnit` and the `stablecoin` field." Acceptance: those functions, `stablecoin()`, `investorStakes`, `getInvestorStake`, `Unit.stakedBacking`, events `UnitStaked`/`UnitUnstaked` and the constructor `_stablecoin` argument no longer exist (constructor becomes `(address manager, uint256 communityId)`); a selector-absence test pins it; the `Unit` struct and `getUnit` tuple lose `stakedBacking`.
- S2 (owner S4, verbatim) "Units are created by governance (`createUnit` is already restricted); the unit owner is the community." Acceptance: `createUnit(string metadataURI, uint256 basePrice, uint256 capacity, uint256 cancellationPolicyBps)` stays `restricted` (admin in Admin-managed mode, timelock in Governance-managed mode, no new role), takes no `unitOwner` argument, and mints the single ERC1155 to `communityTreasury` (new state, set by restricted `setCommunityTreasury(address)` and wired by deploy to the same treasury address as `RevenueRouter.setCommunityTreasury`); reverts `TreasuryNotSet` while unset; `Unit.owner == communityTreasury`. `updateUnit` becomes `restricted` instead of owner-only.
- S3 (owner S4, verbatim) "Reservations are paid in community tokens through the Marketplace, so Housing moves no stablecoin directly." Acceptance: a grep-style test or code review shows no `IERC20` transfer in HousingManager; a guest buys a HOUSING offer with community tokens (`purchase`) or USDC (`purchaseWithBacking`, SHI-291); `consume` remains callable only by the Marketplace (role).
- S4 (P-04) Reservation <-> order link: `IModuleProduct.consume(productId, buyer, params, amountPaid, orderId)` receives the order id; `Marketplace.purchase` computes `expectedOrderId = nextOrderId` BEFORE calling `consume` (it already does at :295 after; reorder, safe under `nonReentrant`); HousingManager stores `reservation.orderId = orderId`, writes `orderToReservation[orderId] = reservationId`, and emits `ReservationCreated(reservationId, unitId, orderId, ...)` with the real id. Acceptance: for a purchase, `getReservation(id).orderId == order.orderId`, `orderToReservation(orderId) == id`, and the event carries the order id.
- S5 (P-02) Refund params wiring: deploy paths (hardhat lib, wizard executor/Bootstrap) call `housingManager.setParamController(paramController)` and `housingManager.setCommunityTreasury(treasury)`; the ParamController keys `HOUSING_CANCEL_CUTOFF` and `HOUSING_CANCEL_LATE_REFUND_BPS` are settable by the community through its authority path (proposal in Governance-managed mode; Admin-managed cannot write them today: ties to R-02 in the triage, owned by A3 authority work). Acceptance: after deployment `housing.paramController() == paramController`; a cancellation after setting the keys through the same path the Manager uses yields the policy refund (extend `test/HousingCancellation.t.sol::testRefundBpsUsesCommunityPolicy` to run on the deployment fixture).
- S6 Guest cancellation behavior is unchanged (SHI-226 tests keep passing): only the guest, only `PENDING`, only before check-in; `cancelFromProduct` splits per the policy and routes the retained share 100% to the RevenueRouter (SHI-288 S3).
- S7 (owner S4, verbatim) "Guest cancellation exists on-chain (SHI-226) but the Manager has no cancel button: that button is a FIX-CODE task (I08), not accepted behavior." Acceptance (web): in `housing-panel.tsx` each reservation of the connected guest with status `PENDING` and `now < checkInDate` shows a "Cancel reservation" button (EN/ES strings in the existing i18n file for commerce housing), displaying the refund preview already computed (`getCancellationRefundBps`), and calling `HousingManager.cancelReservation(reservationId)` as a DIRECT guest transaction (no proposal; it is a self-service guest action); after confirmation the list refreshes and the status shows CANCELLED/REFUNDED; the button is hidden/disabled with a reason for non-PENDING or past check-in; vitest covers visibility rules and the call encoding in `apps/web/tests/unit/commerce/housing.test.ts`.
- S8 (owner S4, verbatim) "Fractional ownership/timeshare is not supported today (`createUnit` mints exactly 1 ERC1155 per unit, HousingManager.sol:212): OUT of the current scope, recorded as a design option for later (income share via `cohortTag` per unit first; use-time rights later, after legal review)." Acceptance: no fractional/timeshare code; a test pins `totalSupply(unitId) == 1`; `cohortTag` semantics stay with I07/SHI-292 (the Marketplace offer field is untouched here).
- S9 Indexer/schema (compat only): the `UnitStaked`/`UnitUnstaked` handlers and any `stakedBacking` column are removed so `check:events`/`check:compat` pass against the new ABI; `ReservationCreated.orderId` is stored. (Deeper indexer work belongs to A4, I17/SHI-320.)

## Tasks (strict TDD)

- [x] T1 RED: update `test/MarketplaceHousing.t.sol` (remove `test_GetInvestorStake` :527 and `testUnstakeReentrancyBlocked` :579, add selector-absence, community-owner mint, `totalSupply == 1`, order link, `updateUnit` restricted) and `test/HousingCancellation.t.sol` (deployment-fixture param wiring). Route: inline. Risk: item 1/3.
- [x] T2 (S1-S4, S6, S8) `HousingManager.sol`, `IModuleProduct.sol`, `Marketplace.sol` (order id into `consume`), mocks implementing `IModuleProduct`. Route: inline. Own commit slice, high risk. Risk: item 1/3 (money, ABI).
- [~] T3 (S5) deploy wiring: `scripts/hardhat/community-deploy-lib.ts` (:866 constructor args drop the stablecoin; add `setParamController`, `setCommunityTreasury`), `apps/web/lib/deploy/factory-step-executor.ts` (creation args for HousingManager, configure step), `test/DeploymentRoleWiring.t.sol`/`test/Wiring.t.sol` fixtures, wizard unit tests. Route: inline. Risk: item 5.
- [~] T4 (S9) ABI regeneration (`pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `node scripts/copy-web-abis.js`, `node scripts/copy-ponder-abis.js`), indexer handler/schema cleanup (`apps/indexer/src/commerce/housing-handlers.ts`, `apps/indexer/ponder.schema.ts` or `schema/`), web compile fixes (`apps/web/lib/commerce/housing-admin.ts`, `housing-admin-panel.tsx`: remove owner and stake inputs). Route: inline. Risk: item 3.
- [~] T5 (S7) Manager cancel button: `apps/web/components/commerce/housing-panel.tsx`, `apps/web/lib/i18n-commerce-housing-admin.ts` or the member housing i18n file (find the one used by the panel), `apps/web/tests/unit/commerce/housing.test.ts`. Route: inline. Risk: none for contracts (item 6 not applicable: covered by the vitest). Own small commit.

## Edit surfaces

Contracts (C1-exclusive, after SHI-291 merged): `contracts/modules/HousingManager.sol`, `contracts/modules/interfaces/IModuleProduct.sol`, `contracts/modules/Marketplace.sol` (consume call only), `test/MarketplaceHousing.t.sol`, `test/HousingCancellation.t.sol`, mocks, deploy files in T3. Web/indexer: files in T4/T5 (the web files overlap A4 work: coordinate by merging this PR before A4's commerce Manager issue).

## Checks

```
forge test --match-path "test/Housing*.t.sol"
forge test --match-path "test/MarketplaceHousing.t.sol"
pnpm forge:test
pnpm forge:cov
pnpm cov:gate
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
```

## Interface seams other areas depend on

- ABI (A4/indexer/Manager): `HousingManager` constructor and `getUnit` tuple change; stake functions/events gone; `IModuleProduct.consume` gains `orderId`; `ReservationCreated.orderId` now real; `setCommunityTreasury` added. Rides the single redeploy R1.
- Wizard executor (A3/A4, I24/SHI-327): HousingManager creation args lose the stablecoin; configure phase calls `setParamController` and `setCommunityTreasury`; roles unchanged (`HOUSING_MARKETPLACE_CALLER_ROLE` to the Marketplace). The housing refund keys need a governance path or R-02 fix (A3).
- A2: housing investment goes through the same cohort flow as any project (I06/SHI-289, I07/SHI-292); this issue provides no stake path.
- I35: post-checkout disputes use the offer refund policy/arbitrator in the Marketplace; pre-check-in cancellation stays Housing's policy.

## Open questions

- Q1 Drop the `unitOwner` argument of `createUnit` in favor of `communityTreasury`? Default: yes (owner decision "unit owner = community"); if a multi-treasury setup appears later it is a new issue.
- Q2 Guest never checks in/out (no-show) leaves escrow unfulfilled. Default: out of scope (same open point as SHI-290 Q2); not a blocker for this issue.

## Risk

Risk: item 1/3 (money path, ABI, constructor change) for T2/T3/T4; T5 is UI only. Independent verifier required for T2; separate-session completeness audit before PR.

## Log

- L1 (2026-12-14) Owner request, verbatim from the parent session: "Write the ODD feature documents ... SHI-296 (I08 housing through the Marketplace, remove stake/stablecoin, Manager cancel button part) ... housing: units created by governance (`createUnit` restricted), unit owner = community, reservations paid in community tokens through the Marketplace, remove `stakeForUnit`/`unstakeFromUnit`/`stablecoin`, Manager cancel-reservation button (SHI-226 on-chain already exists), timeshare/fractional tokens OUT of scope."
- L2 (2026-12-14) Grounding: read `HousingManager.sol` 1-547, `Marketplace.sol` purchase/cancel paths, `housing-panel.tsx` greps, `housing-handlers.ts` handler list, deploy lib args. Verified: items cited in Problem. Inferred: ParamController keys cannot be written by the Admin-managed admin today (not re-read; A3 owns R-02).
- L3 Spec-only document; no code changed. Mirror: Engram topic `odd/shi-296-housing-through-marketplace/tasks`.
- L4 (2026-12-14) T1/T2 done in commit a79ff95 (high-risk slice). RED: tests compiled against the old API and failed to build (`HousingManager` constructor arity, `setCommunityTreasury` missing). GREEN: `forge test --match-path test/MarketplaceHousing.t.sol` 29 passed; full `forge test`: 45 suites, 715 passed, 0 failed. New tests: selector absence (`stablecoin`, `getInvestorStake`, `investorStakes`, `stakeForUnit`, `unstakeFromUnit`), community-treasury mint with `totalSupply == 1` and `Unit.owner == treasury`, `TreasuryNotSet`, restricted `createUnit`/`setCommunityTreasury`/`updateUnit`, zero-address treasury rejected, reservation<->order link (`reservations.orderId`, `orderToReservation`, event topic). Removed `test_GetInvestorStake`, `HousingManagerReentrancyTest` and the now-unused `test/mocks/MaliciousERC20.sol` (the stake surface they exercised no longer exists). `HousingCancellation`, `MarketplaceDisputes`, `MarketplacePurchaseWithBacking` and `DeploymentRoleWiring` fixtures migrated to `HousingManager(manager, communityId)` + `setCommunityTreasury`. No other `IModuleProduct` implementers or mocks exist in the repo.
- L5 Deviations: (a) `setCommunityTreasury` rejects `address(0)` (`ZeroAddress`) and emits `CommunityTreasurySet`; the spec only named `TreasuryNotSet`. (b) `OnlyUnitOwner` error removed (no longer reachable). (c) T3-T5 not done here per the DEPLOY WIRING RULE / session scope; T5 (Manager cancel button) belongs to a later Manager session. Risk: item 1/3.
- L6 Review: native review decision for the whole area is recorded in the PR (assessed once over `origin/ia/develop..HEAD`).

## Integration wiring needed at freeze

- Deploy scripts / wizard (A3/A4): `HousingManager` constructor args lose the stablecoin: `(accessManager, communityId)` in `scripts/hardhat/community-deploy-lib.ts` (~:866) and `apps/web/lib/deploy/factory-step-executor.ts`; bundled bytecode via `scripts/copy-web-deploy-artifacts.js`.
- Configure phase: call `housingManager.setCommunityTreasury(treasury)` (same address as `RevenueRouter.setCommunityTreasury`) BEFORE any `createUnit`, and `housingManager.setParamController(paramController)` (P-02). `createUnit`, `updateUnit` and `setCommunityTreasury` are `restricted` (ADMIN_ROLE: admin in Admin-managed mode, timelock in Governance-managed mode); roles for consume/onOrderSettled/cancelFromProduct unchanged.
- ABIs (regenerate): `HousingManager` (constructor, `createUnit` without `unitOwner`, `getUnit` tuple without `stakedBacking`, no stake functions/events/views, new `communityTreasury`, `setCommunityTreasury`, `CommunityTreasurySet`, `TreasuryNotSet`), `IModuleProduct.consume` with `orderId`. Single redeploy R1.
- Indexer: remove `UnitStaked`/`UnitUnstaked` handlers (`apps/indexer/src/commerce/housing-handlers.ts`) and any `stakedBacking` column; store `ReservationCreated.orderId` (now real).
- Web: `apps/web/lib/commerce/housing-admin.ts` / `housing-admin-panel.tsx` drop the unit-owner and stake inputs; Manager cancel button (S7, T5) in `housing-panel.tsx` is a later Manager session.
- R-02: governance path for the housing refund keys `HOUSING_CANCEL_CUTOFF` / `HOUSING_CANCEL_LATE_REFUND_BPS` stays with A3.
- L7 (review of PR #184) `quote`/`consume` computed nights as `(checkOut - checkIn) / 1 days` while occupancy blocks day buckets, so non-aligned timestamps (e.g. 23:00 to 01:00 two days later) charged 1 night and blocked 2. Pre-existing on the base commit. Fixed: nights are the occupied day buckets (`_nightsBetween`); test `test_QuoteChargesOccupiedDayBuckets`.
- L8 (Copilot review of PR #184) (a) `CommerceLayerFactory.deployLayer` still ABI-encoded `(accessManager, stablecoin, communityId)` for `HousingManager`, so the housing silently got `communityId = stablecoin` (RED: 51966 != 7). Now encodes `(accessManager, communityId)`; the `stablecoin` parameter stays in the signature unused to keep the factory ABI stable (drop it at freeze together with the executor). The other modules deployed there (CommerceDisputes, Marketplace, ProjectFactory) and `EconomicLayerFactory` (CommunityToken) were checked and match their constructors; `test/CommerceLayerFactory.t.sol` asserts every deployed `communityId`. (b) `setCommunityTreasury` reverts `UnitsExist` once any unit exists, so `Unit.owner` and ERC1155 balances cannot diverge from the treasury (no migration path; a treasury change after launch needs its own issue).
- Wiring addition: `CommerceLayerFactory.deployLayer` caller passes a `stablecoin` that is ignored; wizard may keep passing it until the executor is updated.
