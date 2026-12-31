# SHI-292 `cohortTag` directs the investor-pool share; wire or hide cohort priority params (I07)

> Superseded (2026-12-18): offers carry a ProjectFactory project id and RevenueRouter.routeRevenue(token, amount, projectId) pays that project's cohorts by their fixed share; cohort tags and priority schemes are gone, see odd/tasks/shi-333-investor-revenue-share.md

Objective: make an offer's `cohortTag` real. A tagged sale still goes through the community waterfall; the investor-pool share goes to the tagged cohort first, spillover to the others after it recovers. Wire `COHORT_PRIORITY_SCHEME` and `MAX_INVESTOR_COHORTS_ACTIVE`, or hide them.
Branch: `feat/SHI-292/cohort-tag` from `ia/develop`, cut after SHI-281 (I05), SHI-289 (I06) and the A1 storefront work SHI-288 (I03) are merged. Delivery strategy: ask-on-risk, own ~400-line slice for the money path. Test runner: `forge test` (`pnpm forge:test`).
Status: IMPLEMENTED except T5/T6 (see L5). Order: **I05 -> I06 -> I07 (this)**.

## Objective

Cover N-03 (offer `cohortTag` stored, never read), ECO-10 (`MAX_INVESTOR_COHORTS_ACTIVE` / `COHORT_PRIORITY_SCHEME` unused) and ECO-27 (the "no active cohorts" spillover behavior the docs describe in three options). One concrete use case: a community lists a hen-house offer tagged with the cohort that financed the hen house; sales of that offer repay that cohort first.

## Problem (verified by reading `origin/ia/develop` e5c01ca)

- `Offer.cohortTag` exists ("0 = distribute to all cohorts, else specific cohortId", Marketplace.sol:76), is a `createOffer` parameter (:221) and is stored (:243). Nothing reads it; the only call into the router is `revenueRouter.routeRevenue(order.paymentToken, amount)` (Marketplace.sol:462) which has no tag. VERIFIED.
- `RevenueRouter.routeRevenue(address,uint256)` (RevenueRouter.sol:135) splits `remaining` over ALL active cohorts by `getCohortWeight(id)` (:206), which always uses priority weights (CohortRegistry.sol:246-248). VERIFIED.
- `ParamController.setCohortParams/getCohortParams` (ParamController.sol:400-433) store `MAX_INVESTOR_COHORTS_ACTIVE` and `COHORT_PRIORITY_SCHEME` (0 = ProRataByUnrecovered, 1 = ProRataByUnrecoveredWeighted); no module reads them. VERIFIED (grep over contracts/modules: only ParamController itself).
- With no active cohorts or zero total weight `_distributeToCohorts` returns 0 and the whole `remaining` falls into `spilloverPool` (RevenueRouter.sol:157-161). VERIFIED; docs ECO-27 describe options A/B/C that do not exist.
- The router loops over `getActiveCohorts()` on every sale (:199-223): an unbounded active-cohort list is a gas risk, which is the real purpose of `MAX_INVESTOR_COHORTS_ACTIVE`. INFERRED (no gas test exists).

## Scope

- `RevenueRouter`: tagged overload and tagged algorithm; priority scheme wiring; ECO-27 pinned by tests.
- `CohortRegistry`: enforce `MAX_INVESTOR_COHORTS_ACTIVE` (T3) or hide it (fallback).
- One call-site line in Marketplace after I03 (declared seam, sequential).

## Non-goals

- Offer creation rules (governance/admin only), the single payment token and the seller-payout fallback removal: A1/I03 (SHI-288).
- The cohort math fixes (SHI-281) and investor entry (SHI-289): prerequisites, not redone here.
- Membership tokens for investors (default none, SHI-289 S7).
- Staged release (SHI-293).

## Specs

Owner decision (consult C5 as relayed by the parent session; the triage still lists C5 as open, this document treats the relayed text as the confirmation and logs it in L2), quoted verbatim: "`cohortTag` semantics: tagged revenue still goes through the community waterfall, the investor-pool share goes to the tagged cohort first, spillover to the others after it recovers; wire or remove `COHORT_PRIORITY_SCHEME` / `MAX_INVESTOR_COHORTS_ACTIVE`." and "investment SBT mints no membership/community tokens by default".

- **S1 (overload)**: `routeRevenue(address token, uint256 amount, uint256 cohortTag)` with the same access (`restricted`, role 6) and pull semantics; the existing `routeRevenue(token, amount)` stays and equals tag 0. Both emit the existing events (`TreasuryAllocated`, `PositionsAllocated`, `CohortsAllocated`, `RevenueDistributed`) with unchanged semantics.
- **S2 (tag never changes the minimum shares)**: for any tag, `treasuryShare = amount * minTreasuryBps / 10000` and `positionsPool = amount * minPositionsBps / 10000` are identical to the untagged case. Property test: same amount, tag 0 vs tag X: treasury and positions accruals are equal.
- **S3 (tagged cohort first)**: with tag X valid and active, the investor pool (`remaining`) pays X up to `getUnrecoveredAmount(X)` before any other cohort. Acceptance: cohorts A and B both active, a sale tagged A with a pool smaller than A's unrecovered: A receives all of it, B receives 0.
- **S4 (spillover after the tagged cohort recovers)**: the part of the pool above A's unrecovered amount goes to the other active cohorts pro rata (scheme per S7, each capped at its unrecovered amount as in SHI-281 S6), then whatever is left follows the existing `spilloverTarget` policy. After A is complete (inactive) later sales tagged A behave as untagged.
- **S5 (invalid tag is untagged, never reverts)**: tag that is unknown, belongs to another community, inactive or fully recovered is treated as 0. A sale must not fail because of a stale tag. Emit `TaggedRevenueRouted(communityId, token, cohortTag, toTagged, toOthers, applied)` (`applied == false` when the tag was ignored) so the indexer/Manager can show it (new event, additive ABI).
- **S6 (untagged unchanged)**: tag 0 behaves exactly as after SHI-281: all active cohorts pro rata. Differential test against the post-SHI-281 behavior.
- **S7 (priority scheme wired)**: the router reads `paramController.getCohortParams(communityId)`: scheme 0 uses `getCohortWeight(id, false)` (unrecovered amount), scheme 1 uses `getCohortWeight(id, true)` (unrecovered times `priorityWeight`). Unset storage reads as 0, so the scheme defaults to unweighted; with every `priorityWeight == 1` both schemes agree. Test both schemes with differing priority weights. If wiring is rejected by the owner, the fallback is to hide `COHORT_PRIORITY_SCHEME` from the Manager Params panel and docs (I11/I19) and leave the router always weighted; the spec decision stays in OQ2.
- **S8 (max active cohorts)**: `CohortRegistry.createCohort(.., active=true)` and `setCohortActive(id, true)` revert `InvalidInput("Too many active cohorts")` when the active count already equals the community's `MAX_INVESTOR_COHORTS_ACTIVE` (when the value is > 0; unset means unlimited). The registry reads the value through an optional `paramController` set by a restricted `setParamController(address)` (zero = no limit, so existing deployments and tests are unaffected). Fallback: hide the key (OQ3).
- **S9 (no active cohorts, ECO-27 pinned)**: with zero active cohorts or zero total weight the whole investor pool follows the `spilloverTarget` policy (0 positions, 1 treasury, 2 split); a test per target pins it so I19 can document the real behavior instead of options A/B/C.
- **S10 (conservation, fuzz)**: for random tags, cohort sets, schemes and policies: `treasury + positions + cohorts + remainder == amount`, no cohort above its target, router solvency invariant from SHI-281 S9 still holds (reuse the handler, add tagged routing to it).
- **S11 (seam from Marketplace)**: the Marketplace payout passes `offer.cohortTag` to the overload (one-line change after I03); a Marketplace integration test proves a tagged purchase repays the tagged cohort first end to end (offer -> purchase -> settle -> claim).

## Tasks

All RED first. Route: inline (single contract family, sequential). Risk: item 1 (money) for T1-T4; T1 also adds an event (item 3, additive). Independent verifier required.

- [x] **T1 (S1, S2, S3, S4, S5, S6, S9)** RED `test/RevenueRouterTag.t.sol` against the real `CohortRegistry`: scenarios "two cohorts, tagged sale pays A first", "tag above A's unrecovered spills to B", "tag after A completed", "invalid/other-community/inactive tag", "tag 0", "no active cohorts per spillover target", "tag does not change treasury/positions". Then implement the overload and a `_distributeToCohorts(token, pool, tag)` that pays the tagged cohort first, then the rest. Files: `RevenueRouter.sol`, tests. Own commit slice.
- [x] **T2 (S7)** RED `test/RevenueRouterScheme.t.sol` (scheme 0 vs 1 with priority weights 1 and 5), then wire `getCohortParams`. Files: `RevenueRouter.sol` (reads only). Risk: item 1.
- [x] **T3 (S8)** RED in `test/CohortRegistry.t.sol` (max active cohorts), then `CohortRegistry.setParamController` + enforcement. If not sized or rejected: hide in Manager Params (I11) and log it. Risk: item 1/3 (new setter, deploy wiring: wizard executor sets the controller; seam below).
- [x] **T4 (S10)** extend the fuzz/invariant handler from SHI-281 with tagged routing. Test only.
- **T5 (S11)** after I03 is merged on `ia/develop`: change the single payout call to pass `offer.cohortTag`, update `test/MarketplaceRevenueRouter.t.sol`, add the end-to-end tagged purchase test. Cross-surface exception: only the payout call-site line of `Marketplace.sol`, executed sequentially after I03 and never in parallel with an A1 writer.
- **T6** regenerate ABIs (`pnpm hh:compile`, copy scripts), `check:events`/`check:compat` for the new event and overload.

## Interface seams assumed (A1 and neighbours)

- Marketplace -> router: after I03 the payout is a single `revenueRouter.routeRevenue(token, amount)` call (Marketplace.sol:462 today inside `_payoutSeller`, to be renamed by I03). SHI-292 requires I03 to keep one routing call site so T5 is a one-line change; if I03 splits it into several (e.g. partial refunds), each passes the offer's tag.
- `Offer.cohortTag` keeps its type `uint256` and meaning (0 = all). Validation of the tag at `createOffer` is NOT required: the router ignores a stale tag (S5). The Manager (I16) should still offer only active cohorts.
- Router stays `restricted` by role 6 (`REVENUE_ROUTER_DISTRIBUTOR_ROLE`), held only by the Marketplace (R-05); the new overload has the same selector role mapping (deploy wiring must map BOTH selectors; the wizard session adds the overload selector to the function-role list).
- ParamController: `getCohortParams(uint256)` unchanged (C4 owns the file; no edit here).
- Edit surfaces (C2): `RevenueRouter.sol`, `CohortRegistry.sol`; T5 touches one line of `Marketplace.sol` (C1) after I03. Disjoint from C4/C7.

## Checks

- `forge test --match-path "test/RevenueRouter*"`, `--match-path "test/CohortRegistry*"`, `--match-path "test/MarketplaceRevenueRouter*"`, then `pnpm forge:test`.
- `pnpm forge:cov`, `pnpm cov:gate`.
- `pnpm hh:compile`, `node scripts/copy-ponder-abis.js`, `node scripts/copy-web-abis.js`, `pnpm --filter @shift/indexer run check:events`, `pnpm --filter @shift/indexer run check:compat`.
- `pnpm --filter @shift/web test:unit` if the access matrix/function-role fixtures change for the new selector.

## Open questions (defaults)

- OQ1: invalid tag handling. Default: ignore silently with the `applied=false` event (S5).
- OQ2: wire or hide the priority scheme. Default: wire (S7); hide only if the owner objects.
- OQ3: max active cohorts. Default: enforce in `CohortRegistry` with an optional controller (S8); fallback hide.
- OQ4: C5 is still listed as open in the triage file but was relayed as decided. If the owner changes the semantics, T1 and S3/S4 change; everything else stands.

## Log

- L1 (2026-12-14) Request, verbatim from the parent session: "SHI-292 (I07 `cohortTag` directs the investor-pool share) ... `cohortTag` semantics: tagged revenue still goes through the community waterfall, the investor-pool share goes to the tagged cohort first, spillover to the others after it recovers; wire or remove `COHORT_PRIORITY_SCHEME` / `MAX_INVESTOR_COHORTS_ACTIVE` ... The marketplace/token interface seams (the RevenueRouter payout call, the community-token payment) belong to the A1 spec session (I01/I03); coordinate by documenting the exact seams you assume".
- L2 Source: Linear SHI-292 (Feature, High, `domain:contracts`), triage I07 and consult C5. The owner's C5 confirmation is taken from the parent session brief, not from a new owner message.
- L3 Grounding: Marketplace.sol:76,221,243,445-467; RevenueRouter.sol:135-179,194-224; CohortRegistry.sol:246-263; ParamController.sol:400-433 on `e5c01ca`. Static reading only.
- L4 Implementation order: I05 -> I06 -> I07; blocked by SHI-288 (I03), SHI-281, SHI-289.
- L5 (2026-12-14) Implemented (A2 session), commit `35020bc`. RED: new suites did not compile (no overload, no `getCohortParams` on the router interface, no `CohortRegistry.setParamController`), then GREEN: `forge test --match-path "test/{RevenueRouter*,CohortRegistry*,MarketplaceRevenueRouter,Wiring,DeploymentRoleWiring,InvestmentCohortManager}.t.sol"` = 14 suites, 80 passed, 0 failed (Tag 9 incl. fuzz conservation, Scheme 4, MaxActive 5).
  - Spec deviations: **T5 NOT done** (Marketplace.sol is outside this session's edit surface; A1 owns it): the one-line change `revenueRouter.routeRevenue(order.paymentToken, amount, offer.cohortTag)` plus the end-to-end test remain for the freeze/integration session. **T6** (ABI regeneration) deferred to the freeze gate. OQ2/OQ3 defaults taken (wire both). Because the function is now overloaded, existing tests that used `router.routeRevenue.selector` were changed to `bytes4(keccak256("routeRevenue(address,uint256)"))` with no assertion changed.
  - Behaviour note: default scheme (unset) is now UNWEIGHTED, so `priorityWeight` is ignored unless the community sets scheme 1 (S7).
  - The capped excess of an untagged sale is NOT re-split to other cohorts (single pass); tagged sales do spill to the others (S4).

### Integration wiring needed at freeze

- `routeRevenue(address,uint256,uint256)` needs the same function role as the 2-arg selector (`REVENUE_ROUTER_DISTRIBUTOR_ROLE`, 6) in the wizard executor / deploy lib. With the overload, `router.routeRevenue.selector` is ambiguous in Solidity and `routeRevenue` by name is ambiguous in ethers/viem ABIs (`apps/web/components/economy/revenue-panel.tsx` uses `functionName="routeRevenue"` with args; `scripts/manage-cohorts.ts:310` calls it by name): use explicit signatures.
- New event `TaggedRevenueRouted(communityId, token, cohortTag, toTagged, toOthers, applied)`: indexer handler and `check:events` allow-list.
- `CohortRegistry.setParamController(address)` (restricted, ADMIN): the wizard must call it with the community `ParamController` (otherwise no limit applies) and map its selector to the admin role. `CohortRegistry` also depends on `IParamController.getCohortParams`.
- Marketplace payout call site: pass `offer.cohortTag` (A1 / freeze integration).

- L-int (integration session, commit a6f0ab9) T5 DONE: `Marketplace._routeRevenue` now calls `routeRevenue(token, amount, offers[order.offerId].cohortTag)` for every payout (settle, policy refund remainder, housing cancel remainder). End-to-end test `test/MarketplaceCohortTag.t.sol`: a tagged offer gives that cohort the whole sale (RED observed 50e6 != 100e6 before the change), an untagged offer still spreads across cohorts. Fixtures that wire the Marketplace as router distributor now map BOTH overloads by explicit signature (`StorefrontFixture`, `MarketplaceStorefront`, `MarketplaceRevenueRouter`, `Wiring`, `DeploymentRoleWiring`); the deploy lib / `access-matrix.json` must map `routeRevenue(address,uint256,uint256)` to `REVENUE_ROUTER_DISTRIBUTOR_ROLE` too or EVERY Marketplace settlement reverts (T6 and wiring stay for freeze).
