# Final redeploy: USDC store, claims, position sanctions and the optional ration module

Objective: the community store takes USDC, buyers can claim before the jury, position holders can be sanctioned, and the core carries no add-on code. A community that wants a ration installs a custom module. Everything ships in one final Base Sepolia redeploy.
Integration branch: `feat/final-redeploy`. Delivery: one PR per task. Test runner: `forge test`. Linear: SHI-328, SHI-306/307/308.
This file holds only current decisions. Earlier designs live in git history and in the Log; they are not requirements.

## Specs

### Core store

- S1. USDC is the only payment in the Marketplace. The community token (`CommunityToken`, backing purchases, TreasuryAdapter redeem path) is removed.
- S2. Every offer belongs to the community. There are no third-party sellers.
- S3. Stock is tracked on-chain: a unit counter or an unlimited flag (services). Every order decrements it; refunds and cancellations restore it.
- S4. An offer may declare a stock provider instead of a counter (generalize the existing product module interface). Housing is core; `HousingManager` is a provider.
- S5. Governance designates the position type that manages the store. Its holders create and edit offers (price, stock). ADMIN keeps all of it as a fallback. An offer price is always above zero: no order is ever 0 USDC.
- S6. Each offer declares the position type that delivers it. Any current holder can mark an order delivered (no per-offer operator wallet). Whoever marked it is recorded and is the counterparty in a dispute. A provider order (reservation) cannot be marked delivered before its start date.
- S7. If an order is not marked delivered within a period the community configures, the buyer can cancel and recover the full payment. Housing keeps its own cancellation.

### Optional modules (no add-on code in core)

- S8. No core contract, ParamController key, role or ValuableActionSBT hook names or special-cases an optional module.
- S9. The Marketplace is only the Marketplace: no add-on orders, no add-on callbacks. The catalog has no set-aside and no add-on registry.
- S10. The catalog keeps the stock and does not care who sells: `takeUnit` and `restoreUnit` are `restricted`, and governance grants that role to the Marketplace and to any module it installs. The community answers for what it grants.
- S11. A module keeps its own orders, its own payment token and its own rules.

### Ration module (custom, optional, not part of this batch)

- S12. Ration credit: non-transferable, unbacked, not redeemable, 6 decimals, 1 credit = 1 USDC unit of the offer's price.
- S13. Its parameters live in the module and change only through governance.
- S14. Nothing is reserved. The configured share of stock only sizes how many ration tokens a period issues; if USDC buyers empty the stock, none is left for rations.
- S15. A ration delivery takes units from the catalog when it happens, and restores them if it is undone.
- S16. A member's weight is the points of their active position tokens plus the points of listed credentials (for example a dependent). Members enroll their tokens once and count from the next period. The add-on keeps its own checkpointed total; anyone can remove an ended token. The SBT does not change.
- S17. Claims are pull-based, computed at period start. A past period can be claimed while its credits would still be alive. Claims per period never exceed the pool.
- S18. Credits are fungible, spent oldest first, expire lazily. Refunds return them with their original period stamp.
- S19. Ration orders are handled by the module and have no claims.

### Already merged into the integration branch

- S20. `Engagements` juror-vote getters (PR #210).
- S21. No verifier terms; positions and credentials never expire; unused fields removed; alliances removed; parent approval of child communities (PR #210; indexer and Manager pending push of `feat/redeploy-apps-cleanups`).
- S22. Tracked treasury tokens and ProjectFactory composer actions (PR #209).

### Pending core items

- S23. Optional holder cap per position type (0 = no limit), accurate however the position ends.
- S24. Role 16 can reject credential applications; ProjectFactory restricted functions are wired to a role.
- S25. Community templates are wizard presets only; no new contracts.
- S26. `StoreCatalog` holds offers, prices, stock and stock providers. `Marketplace` holds the money and the orders (purchase, escrow, delivery, settlement, refunds, the claim window, provider callbacks) and knows nothing about claims: its only disputes entry points are `holdOrder` (role 13) and `onDisputeResolved` (role 20), both granted to `CommerceDisputes`, which owns claims and disputes. Replacing the disputes module moves role 13 at once; the old one keeps role 20 until its claims close. Each held order records which module holds it.
- S27. `SBTPermissions` is core, one per community like its AccessManager. Governance (`restricted`) sets per (target, selector) one requirement: a position type or a credential (course). A holder whose SBT is owned by the caller, of the same community and not ended or revoked passes; otherwise AccessManager decides, so ADMIN is never locked out; with no requirement only AccessManager applies; a target closed in the AccessManager is closed to holders too. It is usable as a modifier (`sbtPermitted`) or a function call, and answers the data-level query for an offer's delivery position. The store-manager setting lives there. Other existing permissions are not moved.
- S28. Position sanctions are a core module, one per community. A holder of the coordination position (`SBTPermissions`) or the authority sanctions a position token and it is suspended at once. No notice, grace, duration or reactivation step. Nobody sanctions their own position. Sanctions touch positions only: never investors, investments or amounts already earned.
- S29. While suspended, the position's share of revenue goes to the community treasury, never to peers. It stays suspended until governance lifts the sanction or the position is revoked. `RevenueRouter` gets only the suspend and resume entry points, `restricted`.
- S30. The only appeal is a governance proposal that lifts the sanction; compensation, if any, is a treasury spend proposal. Revoking a position stays a governance decision. Modules can query whether a position is suspended; nothing but revenue reacts by default.
- S31. Every store order can be claimed before the external jury. The buyer claims an amount with evidence. Window: counted and unlimited offers, 3 days from delivery by default; provider offers (housing), from the start date of the reservation until the window after its end, without check-in or check-out. Cancellation before the start date is unchanged. There is no self-service refund after delivery, for products or reservations. With no arbitrator configured no order can be claimed, and the Manager says so before the purchase: "No hay un sistema de apelaciones definido, por lo que no podrás hacer reclamos por esta compra."
- S32. The community answers a claim through a holder of the position governance chose (`SBTPermissions`) or the authority: accept, offer another amount, or send it to the jury with evidence. The buyer accepts the offer or sends it to the jury. A community silent past its deadline loses: the buyer collects the claimed amount. A buyer silent past the deadline accepts the offer. No claim in the window: the community collects. Funds are never locked forever.
- S33. The jury picks one of the two amounts (the claim or the offer, 0 without an offer), never another. Whoever rejects the agreement pays arbitration: the buyer who refuses an offer, the community that sends the claim. This replaces the per-offer fee payer.
- S34. Claim and answer deadlines are governance settings per community in `ParamController`, default 3 days, with a minimum of 1 day.
- S35. The answer period of a claim is the one in force when the claim is opened. A stay nobody marked counts as done on the reserved date for claims and settlement.

## Tasks

- Done and merged: store split, SBT permissions, position sanctions (first version).
- T8 (S26, S31-S35): claim in `CommerceDisputes`, PR #214.
- T9 (S28-S30): immediate sanctions, own PR.
- T10 (S5, S8-S11): remove add-on code from core, price above zero, own PR.
- T3: deploy scripts, bootstrap, wizard, access matrix (includes S25).
- T4: indexer and Manager.
- T5: docs EN/ES and the new runbook; the ration documented apart as an add-on.
- T2 (S12-S19): ration module, later.
- T6: owner test findings.
- T9b (S6, S31): no delivery before the reservation starts, own PR.
- T9c (S31, S35): no self-service refund for reservations, same PR as T9b.
- One independent verification after T8-T10, at most one Copilot review per PR, completeness audit before the final merge.


## Open questions

- None.

## Log

- L1 (2026-12-15, owner): "el marketplace usa USDC directamente y el token de ración es la community token ... Que el total de la ración lo fije la gobernanza en un presupuesto por periodo ... según los puntos, se reparte entre los usuarios." and "cuanto traspaso seria configurable por comunidad".
- L2 (2026-12-15, owner): there are no active communities and no deposited funds; nothing to migrate.
- L3 (2026-12-15): spec drafted from the repo map; Q1-Q10 open.
- L4 (2026-12-15, owner): "las ordenes que fueron pagadas en el token de racion tienen que modificar el stock, cada periodo la comunidad asigna una cantidad de stock para ser comprada con raciones ... en base a esa cantidad de stock es que se emiten los tokens de racion ... un mecanismo para dar peso adicional a los miembros que tienen personas a su cargo ... un sbt por cada hijo ... cada comunidad decide como lo implementa ... la duracion del periodo tambien tendria que ser configurable." Closed Q1 and Q9; opened Q11 and Q12.
- L5 (2026-12-15, owner): dependents weight = "Multiplicador por comunidad".
- L6 (2026-12-15, owner): fungibility answer: "Fungibles".
- L7 (2026-12-15, owner): confirmed time-computed periods, first-touch pool, standing ratio. Asked to deepen position enumeration; answer is S18 (checkpoints, no enumeration). Opened Q13 (stock model).
- L8 (2026-12-15, owner): "algunas unidades podrian estar disponibles para rentarse con raciones y otras no ... se rentaria por la duracion completa del periodo ... mas que generic quiza sea product el tipo correcto ... si la comunidad configura 10% entonces de cada producto se puede comprar el 10% del stock que habia al principio del periodo, no hace falta setearlo en cada producto." Stock on-chain confirmed.
- L9 (2026-12-15, owner): cash (USDC) purchases must also reduce stock, like a rented housing unit becoming unavailable. Already S19; opened Q15 (contention).
- L10 (2026-12-15, owner): reserve the ration cap, as a per-community parameter. Q14 (housing scope) still unanswered.
- L11 (2026-12-15, owner): refunds keep the original stamp; everything, housing included, in one final redeploy "sin pendientes ni para despues".
- L12 (2026-12-15, owner): dependents SBT "declara y se aprueba" (or proposes and a vote mints it), it is UX and project-specific, not necessarily protocol. Agent recommendation: generic weight modifiers via credentials (S25).
- L13 (2026-12-15, owner): cap configurable, 100% = no cap, with the Timy/Murcia/Paco example (30% each).
- L14 (2026-12-15, owner): flat cap problem: with 40% for everyone, another member could buy Timy's share. Agent proposal: cap proportional to weight (S27).
- L15 (2026-12-15, owner): "Sí, proporcional" (S27 confirmed).
- L16 (2026-12-15, owner): fixed points per modifier credential ("puntos fijos"); each community decides how many points a dependent is worth.
- L17 (2026-12-15, owner): total always maintained, ration activated later by switch (S28 confirmed).
- L18 (2026-12-15, owner): ration price always equals USDC price ("siempre igual, simplifica").
- L19 (2026-12-15, owner): defaults S32 approved. Spec closed.
- L20 (2026-12-15, owner): add the juror vote getters to the redeploy ("Sí, sumala").
- L21 (2026-12-16, owner): "si entra todo Shift Manager y shift protocol". Q16-Q19 opened.
- L22 (2026-12-16, owner): "Sí, cerralo así" (SHI-306: no terms, delete unused fields).
- L23 (2026-12-16, owner): agrees with the SHI-307 recommendation (no expiry, optional position cap).
- L24 (2026-12-16, owner): templates live in the wizard ("Sí, en el wizard").
- L25 (2026-12-16, owner): alliances make no sense, parentCommunityId already groups communities.
- L26 (2026-12-16, owner): add parent approval, keep it simple. All definitions closed.
- 2026-12-16 (T12 + T13 partial, branch feat/redeploy-cleanups). Covered S33, S35, S38, S39. Not covered here: the holder cap per position type (S36, part of T13; PositionManager is out of this unit).
  - S33: `Engagements.getJurorVote` and `getAppealJurorVote` return `(voted, approve)`. S35: `activationDelay`, `deprecationWarning` and `ElectionFinalized.termEnd` removed. S38: `formAlliance`, `allyCommunityIds`, `CommunityAllianceFormed` removed; `getCommunityRelationships` now returns only the parent id. S39: `setParentApproval`, `parentApproved`, `CommunityParentApprovalSet`, cleared on parent change; authorization is the parent's `_requireCommunityAdmin` (admin wallet, then the timelock after handoff).
  - Evidence: RED = new tests fail to compile against the previous contracts (`parentApproved` not found). Removal of struct fields has no behavioral RED. GREEN = `forge build --sizes` ok; `forge test` 1121 passed, 1 failed, 1 skipped, the failure being a missing local npm package (`safe-deployments`); rerun of that test with the package present passed.
  - Sizes (bytes): Engagements 23473 -> 23852 (EIP-170 margin 724), CommunityRegistry 23257 -> 23191.
  - Pending for later waves: apps/indexer, apps/web, docs EN/ES and `contracts/FEATURES.md` (alliances) still describe the old ABI. Independent verifier and completeness audit pending.
- L30 (2026-12-16, owner): design closed ("Cerralo y arrancá"): add-on architecture, enrollment in the module, no SBT counters.
- L31 (2026-12-16, owner): store manager by position, delivery by position, release and pause immediate, buyer cancel on non-delivery, housing is core.
- L32 (2026-12-16, owner): stop work on superseded design, normalize spec and decisions, then advance.
- 2026-12-16 (T1, branch feat/redeploy-core-store). Covered S1-S8, S9-S11 (core plug only, exercised by a test mock), S23, S24 (partially).
  - Store: USDC-only Marketplace with counted, unlimited or provider stock; store manager and delivery positions; non-delivery cancellation (`STORE_DELIVERY_PERIOD`, default 14 days, bounds 1-90 days); add-on plug (`approveAddon`, `pauseAddon`, `revokeAddon`, `setAsideStock`, `releaseStock`, `releaseAddonStock`, `createAddonOrder`, `IStoreAddon.onOrderClosed`). CommunityToken removed from contracts, registry, factories, bootstrap coordinator and TreasuryAdapter.
  - S24: the approver role can now reject credential applications. Wiring ProjectFactory restricted selectors is deploy configuration and is left to T3.
  - Evidence: S24 behavior test observed failing on the base (`AccessManagedUnauthorized`); new API tests cannot compile against the base. `forge test` 1107 passed, 0 failed, 1 skipped (base: 1122 passed, 0 failed, 1 skipped; the difference is removed CommunityToken suites net of new ones). `forge build --sizes` ok; Marketplace 15094 -> 23908 bytes (EIP-170 margin 668), Engagements 23657 (margin 919).
  - Choices to confirm: a partial policy refund restores the unit; delivery cannot be marked after the deadline; non-delivery cancellation does not apply to provider offers; stock providers need a governance allowlist; `purchase` takes `maxPrice`; add-on orders are refused on unlimited offers and are not capped on provider offers; the dispute respondent of provider-fulfilled orders is the community treasury; a position reopened with `setEndedAt(0)` can exceed its cap (the count stays accurate).
  - Pending: T3 (deploy scripts, access matrix, `setStockProvider`, `setStoreManagerRole`), T4, T5, independent verifier and completeness audit.
- 2026-12-16 (owner, split): "Si marketplace creció tanto yo analizaria, quizá el stock tiene que ser un contrato a parte." and, after the proposed split, "Sí, separalo". Added S26.
- 2026-12-16 (owner): contract-to-contract calls go through AccessManager like the rest of the product; replaces a one-time `setMarketplace` binding. `StoreCatalog.takeUnit` and `restoreUnit` are wired to `Roles.STORE_CHECKOUT_CALLER_ROLE` (19). Replacing the checkout: grant the new Marketplace the role; the old one needs it until its open orders are closed, or their refunds revert. To stop the old one selling while it still restocks, governance can move `takeUnit` to a new role or deactivate its offers.
- 2026-12-16 (verifier findings on 1aa0d7ce, no blockers): N1 offer stock bounded to uint128 so a restored unit never overflows; N2 the invariant handler now really revokes and re-approves, with a second add-on, disputes, rulings, pauses and manager releases; N4 zero units are refused; `Types.ValuableAction.communityTokenReward` removed. N3 (provider orders have no buyer exit) waits for the owner. N1, N2 and N4 tests observed failing before the fix.
- 2026-12-16 (owner): `Marketplace.onDisputeResolved` / `onDisputeCancelled` follow the product pattern: `restricted`, granted to CommerceDisputes through `Roles.COMMERCE_DISPUTES_RESOLVER_ROLE` (20). `setCommerceDisputes` stays for opening disputes and reading the arbitrator and its cost. `disputeToOrder` is keyed by disputes module, so a replacement numbering from 1 cannot reach older orders; the old module keeps the role until its disputes are closed. ParamController's CommunityRegistry check is unchanged.
- 2026-12-16 (owner): "seria un modulo generico de permisos por SBT que la tienda usa y el add on de raciones tambien, es parte del core como el access manager y se despliega para cada comunidad". Added S27. Credential tokens identify their course by `actionTypeId`.
- 2026-12-16 (owner): the admin (governance or superuser) can always create offers and mark orders delivered, and store-manager and delivery position SBTs work in addition once configured; one proposal must be able to create the position types, appoint the people, map permissions and create the offers. So `markOrderDelivered` admits the delivery position holder or whoever the AccessManager allows, an offer may name no delivery position, and `PositionManager.appoint` (`restricted`, ADMIN unless wired like `approveApplication`) assigns a position without an application.
- 2026-12-16 (PR 212 review): the permission check reads the authority of the target, not its own, so a migrated and closed target stays closed to SBT holders; a nonexistent token fails the check and leaves the AccessManager path; batch module validation covers all 27 addresses; StoreCatalog rejects a permission module of another community. Four tests observed failing before the fix; forge test 1128 pass, 0 fail, 1 skip. T3 must wire both pause switches (Marketplace and StoreCatalog). Risk: items 2 and 3.
- 2026-12-16 (owner, sanctions): "las sanciones se aplican en core a Revenue Router y listo"; "solo apelación ante la gobernanza"; "El que está sancionado, ese dinero no se reparte entre los demás. Va a la tesorería."
- 2026-12-16 (owner, claims): "la comunidad puede aceptarlo o elevarlo a un jurado externo con evidencias"; "configurables, pero si juan reclama y nadie le contesta, gana juan no?"; jury picks between the two amounts and whoever rejects the agreement pays (approved).
- 2026-12-16 (owner, T8 placement): "quiero que lo arregles [...] con responsabilidades separadas, sin engordar el marketplace, con las disputas donde van las disputas de comercio". The claim (S31-S34) moves to `CommerceDisputes`; `Marketplace` keeps escrow, the claim window, the policy refund, `holdOrder` and `onDisputeResolved`. Rewrites S26 only. The store registers each paid order in `CommerceDisputes` so the answer period stays the one in force at purchase. A claimed order is `DISPUTED` in the store; the claim status tells an unanswered claim from one at the jury. `setDisputeReceiver` is refused while claims are open. RED: the moved tests do not compile against the previous contracts (`holdOrder` not found).
- 2026-12-16 (owner, design review): "Yo no quiero que Marketplace tenga un montón de reglas para poder soportar un sistema de raciones"; "el catálogo gestiona el catálogo"; sanctions apply at once and "la duración máxima de las sanciones, sacala"; unmarked check-in or check-out is assumed done; no sanction cooldown. Plan approved ("Sí, avanzá"): T8, then T9, then T10, one at a time. Supersedes earlier add-on plug and sanction specs.
- 2026-12-17 (owner, partial refund): "Queda vendida". A partial policy refund keeps the unit sold; only a full refund or a cancellation before delivery restores it (already the behavior in PR 217).
- 2026-12-17 (owner, screens): "todas las pantallas si." The Manager gets every screen the new contracts need, then the owner delegated the overnight run: small doubts are resolved with the safest default and logged here; the redeploy, on-chain writes, PR 148 and `ia/develop` -> `main` stay with the owner.
- 2026-12-17 (T3, PR 218 merged into `feat/final-redeploy`). Wizard, factory executor, Hardhat library, access matrix, allowlist and verification cover StoreCatalog, SBTPermissions and PositionSanctions; the community token is gone from the wizard, the matrix and the allowlist. The wizard plan is 15 transactions in governance mode (includes `StoreCatalog.setStockProvider`); the factory order token is the first supported token or the configured stable token. Hardhat suite 45 passing, deploy unit tests 246 passing.
  - Found while wiring: the CommunityToken UI, hooks and treasury redeem were still in the Manager and broke the Vercel build; `PositionManager.appoint` and `setPositionTypeCap` needed matrix rows.
- 2026-12-17 (T4a, PR 219). Indexer: dropped CommunityToken and alliance projections; added `storeOffers`, reshaped `marketplaceOrders`, `orderClaims`, `positionSuspensions`, `sbtRequirements` and the endpoints `/store/offers`, `/claims`, `/sanctions`, `/sbt-requirements`. The tracked-token handler now also books Safe outflows (the store's USDC replaces the community-token transfers). `check:events` passes for 30 contracts; unit suite passes except `rpc-get-logs-range-limit` (needs the patched ponder install, environment only). `generated/schema.graphql` is regenerated by `pnpm --filter @shift/indexer build` in CI or locally; ponder codegen could not run in the agent worktree.
- 2026-12-17 (T4b, PR 219). Manager screens: store (offers, purchase with USDC approval, housing dates, my orders, cancel undelivered, settle, policy refund, claim), store admin (catalog, stock, refund policy, open/close, pause, deliveries, community side of claims), buyer and community claim cards, sanctions and SBT requirements. Safe defaults chosen: `positionTokenId` is an explicit field on every position-gated form (0 acts as the authority); offer prices show in the stablecoin's on-chain decimals; claim `amount` defaults to the order amount.
- 2026-12-17 (T5, PR 220). Flows, Architecture and Layers (EN/ES) rewritten as the protocol is; the ration is documented in `docs/EN/addons/Ration.md` and `docs/ES/addons/Ration.md`, outside Core. Follow-up not done: Tokenomics, Whitepaper, README contract list and the per-contract pages still describe the removed community token; the legacy scripts (`scripts/legacy/deploy-complete.ts`, `check-balance.ts`, `manage-cohorts.ts`, `manage-communities.ts`, `verify-base-sepolia.ts`) still use CommunityToken.
- 2026-12-17 (owner, positions and governance): "las positions tienen que poder dar membership token" so that people who hold a position can govern without doing engagements; also asked for a backtrace of `investorSBTReward` before removing it. Backtrace: declared in the first `ValuableAction` struct (2025-11-16) for "InvestorSBT minting for investment-type actions", never read by any contract; `InvestmentCohortManager.invest` issues the investor SBT itself (weight = amount). The field stays in the struct for now (removal changes the ABI the indexer and wizard consume) and is documented as unused.
- 2026-12-17 (PositionManager membership grant). `PositionManager` takes the MembershipToken in its constructor and keeps `membershipGrant[roleTypeId]` (default 0), set by the restricted `setPositionTypeMembershipGrant`; `approveApplication` and `appoint` mint it to the holder through a try/catch (`PositionMembershipGranted` / `PositionMembershipSkipped`), so a holdings or supply cap never blocks an assignment; closing takes nothing back. `PositionManager` gets `MEMBERSHIP_TOKEN_MINTER_ROLE` in the Hardhat library and the wizard plan; matrix, allowlist (103 signatures), indexer (`position_types.membership_grant`) and the Manager positions panel (grant editor per type) follow.
  - Evidence: RED = new tests did not compile (`membershipGrant` missing, constructor arity). GREEN = `forge test` 1172 passed, 0 failed, 1 skipped; Hardhat 45 passing; `deploy:rehearse` OK (90,677,810 gas); web 304/305 files (the remaining one is a worker crash, the route test passes alone); indexer 60/61 files (the RPC range test needs the patched ponder install).
  - Pending: the redeploy must use these artifacts (the wizard bundles are regenerated). The ERC20 community token as an add-on (mint only by valuable actions, optional store currency) is deferred until after the redeploy.
- 2026-12-17 (owner, one signature): the grant is a parameter of `definePositionType(roleTypeId, points, active, membershipGrant)` as proposed and approved; the separate setter shipped first was a change nobody approved and cost two signatures. `PositionTypeDefined` carries the grant; `setPositionTypeMembershipGrant` and its event are gone (allowlist back to 102).
- 2026-12-17 (completeness audit, owner approved the fix: "Sí, corregilo"): a housing order could be marked delivered before the stay started, which removed the guest's pre-stay cancellation and let the self-service refund window expire before the stay. `markOrderDelivered` now reverts `DeliveryNotStarted` before `startsAt`. RED: the new tests did not compile (`DeliveryNotStarted` missing). GREEN: `forge test` 1174 passed, 0 failed, 1 skipped; 14 existing provider tests now deliver on or after the start date; Hardhat 45 passing; `deploy:rehearse` OK. Risk: item 3 (contract behavior change).
- 2026-12-17 (owner, reservations and refunds): "No me parece justo con el comercio. Va al huésped, se aloja 4 días y después pide el reembolso y estuvo ahí gratis." and, on removing the automatic refund for reservations, "Sí, quitalo". `StoreCatalog.setRefundPolicy` reverts `NoRefundPolicyForReservations` for provider offers and `Marketplace.claimPolicyRefund` needs a delivered order. Supersedes the reservation part of S35. RED: the new tests did not compile (`NoRefundPolicyForReservations` missing). GREEN: `forge test` 1174 passed, 0 failed, 1 skipped; `deploy:rehearse` OK; Hardhat 45 passing; independent verifier found no blockers. Risk: item 3.
- 2026-12-17 (owner, products too): "si, sacalo, me parece importante proteger a la comunidad de los abusos, no darle todos los beneficios al comprador, en todo caso las app (la intewrfaz de marketplace del manager) tendran que avisar si no hay juerado configureado y decirle al comprador \"no hay sistema de apelaciones definido por lo que no podrás hacer reclamos por esta compra\" y chau". The policy refund is removed entirely (`setRefundPolicy`, `claimPolicyRefund`, `refundPolicies`, `orderPolicies`, `RefundPolicyUpdated`); the store shows the warning and offers no claim when `CommerceDisputes.arbitrator()` is zero. Supersedes the refund-policy parts of S26, S31 and S35.
