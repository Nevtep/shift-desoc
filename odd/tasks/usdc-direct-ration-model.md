# USDC-direct marketplace and ration credit

Objective: the Marketplace takes USDC directly; the community token becomes a non-transferable, unbacked "ration credit" that governance budgets per period and that is split among workers by POSITION points.
Branch: not created yet (spec phase). Delivery strategy: ask-on-risk. Linear: SHI-328 (research), to be split into Feature issues once this spec is closed.
Status: SPEC CLOSED 2026-12-15 (all questions answered; S1-S32). Contract work may start; owner test findings will be appended as extra tasks before the final redeploy. Contracts, money paths and authority wiring are high-risk (independent verifier required).

## Specs

Decided by the owner (2026-12-15, see SHI-328 comments):

- S1. The Marketplace accepts USDC directly as the only cash payment. The 1:1 USDC-backed community token is no longer a payment rail.
- S2. The community token becomes a ration credit: non-transferable, unbacked, not redeemable for USDC, usable only on ration-eligible offers.
- S3. Governance sets the ration total as a budget per period (ParamController, per `communityId`).
- S4. The budget is split among workers proportionally to POSITION points (a 40-point position gets twice a 20-point one).
- S5. Points are snapshotted at the start of each period.
- S6. A product's ration value starts from its USDC price.
- S7. Workers freely choose which ration-eligible offers to spend their ration on.
- S8. Claims are pull-based per period (like RevenueRouter). Balances are epoch-stamped so expiry needs no iteration over holders.
- S9. Carryover of unused ration is configurable per community (ParamController, periods of carryover, 0 = use it or lose it), with a protocol-level hard maximum. A per-wallet per-offer cap per period keeps issued credits within deliverable stock.
- S10. Name: "ration credit" (it is not universal income: only workers, by points).

Decided later the same day (owner, L4):

- S11. A ration purchase is a normal Marketplace **order** paid in ration credits. It decrements the offer's per-period ration stock allocation. It does not route USDC to RevenueRouter (no cash arrives).
- S12. Each period the community assigns how much of each offer's stock is available for ration (for example a ratio such as 20% of stock for internal consumption). The credits issued for the period derive from that allocated stock (units x ration price), then are split among workers by weight. This replaces the free-standing budget of S3: the budget is the value of the stock the community puts up for ration.
- S13. Period length is configurable per community (week, month, quarter, ...).
- S15. Dependents count through a per-community multiplier stored in ParamController (not a fixed protocol weight). Still open: SBT kind/issuer (Q11b).
- S16. Ration credits are fungible across offers; stock limits are per offer. Leftover credits follow the carryover rule (S9).
- S17. Periods are computed from time (start date + configured length); no "start period" call exists. The ratio of stock offered for ration is a standing ParamController value, valid until governance changes it. Q4 and Q5 are closed by this.
- S18. No on-chain enumeration of positions. A `RationRoster` keeps, per member, points and dependents count, and checkpoints (timestamp, value) both per member and the community total weighted points (OZ `Checkpoints.Trace`), updated by hooks when a position is registered/closed and when a dependent SBT is issued/ended. Claim for period p reads member weight and total weight as of the period start, so shares are exact without a snapshot call. Claims cost O(member's own tokens). Only the period's ration pool (credits to issue) is locked on first touch (first claim or first ration purchase), because it depends on stock at that time.
- S19. Stock is tracked on-chain per offer (Q13 closed). The offer kind `GENERIC` becomes `PRODUCT`: an offer with a stock counter that EVERY order decrements (USDC or ration, like a housing unit becoming unavailable once rented), plus a flag for unlimited (services). Stock is replenished by admin/governance with an event.
- S20. The ration share of stock is ONE community ratio in ParamController (for example 10%), not a per-product setting. For a PRODUCT offer, the ration cap of a period is floor(stock at period start x ratio); ration orders consume it, cash orders do not. "Stock at period start" is locked on first touch of the period (S18).
- S21. Housing units may be marked ration-eligible per unit (yes/no, not a percentage). A ration rental covers the whole period when the unit is free for all of it. Scope (same redeploy or later) is open, see Q14.
- S22. The unspent ration cap is reserved against cash buyers (released when the period ends). Reservation is a per-community ParamController setting (reserve on/off), so a community can choose first come first served.
- S23. Refunds of ration orders return the credits with their ORIGINAL period stamp (no life extension by buy/refund loops). Stock and ration cap return to the offer while the period is current.
- S24. Scope: everything ships in ONE final redeploy, including housing in ration. No items deferred.
- S25. The protocol has no `DEPENDENT` concept. It offers a generic ration WEIGHT MODIFIER: ParamController per community lists credential ids (CredentialManager courses/SBTs) with a multiplier each; the RationRoster counts the member's ACTIVE credential SBTs of those ids and applies the multipliers. What a credential means (a dependent, extra hours, seniority) is each community's rule. Issuance reuses the existing credential flow (member declares/applies, approver approves; or governance proposes the mint), so no new UX. Ending uses `endedAt`, which needs credential validity/expiry (SHI-307) in the same redeploy. Supersedes S14/S15 wording and closes Q11/Q11b.
- S26 (REVISED, see S27). Flat per-wallet cap: a ParamController percentage of each product's ration stock per period that one wallet may take (100% = no cap). Units round up to at least 1. The Manager warns when the cap is below the largest member's weight share, because that member could not spend all their credits.
  Worked example (owner): Timy, Murcia, Paco; ration = 10% of production; products A, B, C worth 50, 30, 20 USDC at that 10%. Weights 40/30/30 -> 100 credits minted (40, 30, 30). Cap 30% of each product's ration stock: each wallet can take 15 of A, 9 of B, 6 of C (30 credits total). Consequence: Timy holds 40 credits but can spend only 30, so 10 expire or carry over; a 40% cap would fit him.
- S27 (DECIDED by owner). The per-wallet cap is proportional to the member's weight share at period start: cap_m = ceil(share_m x factor x ration stock of the product). The community sets `factor` (bps): 100% = strictly proportional (shares sum to 100%, so nobody can crowd out a member with a dependent); higher values give more freedom of choice (S7) at the cost of possible crowding; unlimited = no cap. Reason: a flat cap cannot serve unequal weights (owner: Timy has 40% because of a dependent, a flat 40% would let another member take his share).
- S28 (DECIDED by owner, with the single global total of S29 instead of a roster). The ration module REPLACES the community token module (module key `communityToken` becomes the ration credit). Ration is activatable at any time by a switch (`rationEnabled`, ParamController per community, set by admin/governance). To make late activation correct, the RationRoster (per-member points/modifiers and checkpoints, S18) is ALWAYS deployed and hooked from day one: it is only bookkeeping. Without it, positions that existed before activation would be missing from the totals (no on-chain enumeration). Stock fields and the ration paths exist in the Marketplace for every community; they stay inert while `rationEnabled` is off. The credit token itself can be deployed at activation or at bootstrap.
- S29 (DECIDED by owner, supersedes the multiplier in S15/S25 and the per-member roster in S18). Modifiers are FIXED POINTS: each ration-weight credential adds a fixed number of points (set per community in ParamController, e.g. "dependent = +N points"; communities size N from consumption and prices). A member's weight = sum of the points of their active POSITION tokens and listed modifier credentials, computed at claim time from the token ids the member passes in (verified with ownerOf and getTokenData, vigente al inicio del periodo via issuedAt/endedAt). The only state is ONE global checkpointed number: the community's total active ration-weight points, updated when a position or modifier credential is issued or ended. No per-member roster, no enumeration. Claim gas is proportional to the member's own tokens, not to community size.
- S30 (design note, derived, no owner decision needed). Pool and caps without iterating offers. Stock of an offer changes only through "touches" (orders, replenish, refunds), so: (a) each offer snapshots its stock at its first touch in a period, which equals its stock at period start; the per-offer ration cap in units = floor(snapshot x ratio) (min 1 unit); (b) the community keeps ONE running sum of ration-eligible stock value (stock x ration price) checkpointed by time, updated on every touch of an eligible offer; the period pool of credits = ratio x that sum as of period start. Cost: one extra checkpoint write per order. Housing units flagged eligible contribute their full-period ration price.
- S31 (DECIDED by owner). Ration price is ALWAYS the offer's USDC `basePrice` (6-decimal credits 1:1 with USDC units). No per-offer override.
- S32 (DECIDED by owner; closes Q10).
  - Roles: claiming is permissionless (a member claims for their own tokens); only the ration module mints credits; creating offers, setting stock, replenishing and flagging ration eligibility are `restricted` like `createOffer` today (admin or governance via AccessManager); all ration parameters (rationEnabled, ratio, period length, carryover periods, cap factor, reserve on/off, modifier credentials and points) live in ParamController per community.
  - Period anchor: `rationStart` = activation time; period index = floor((now - anchor) / length). A length change takes effect at the next period boundary by recording a new (anchor, length) entry; past periods keep the length they had.
  - Expiry: a credit stamped with period p is spendable through period p + carryover; spending uses the oldest credits first; expired credits are ignored by balance views and burned lazily when touched (no iteration over holders).
  - Protocol hard maximum for carryover: 12 periods.
- S33 (DECIDED by owner). `Engagements` exposes read-only getters for a juror's vote in both instances (engagement and appeal): whether they voted and what they voted. Votes are already public through `EngagementVerified` and `AppealVoted`; no storage or rule changes. Purpose: app contracts (for example a LogOS coordinator paying its own reward token) can verify reviewers on-chain.
- S34 (DECIDED by owner). The final redeploy includes everything in the Shift Manager and Shift Protocol projects, including SHI-306, SHI-307 and SHI-308. Their definitions are open (Q16 verifier terms and activation guards, Q17 position terms and slots, credential validity, Q18 templates and parameter transitions, Q19 alliance benefits).
- S35 (DECIDED by owner, closes Q16 / SHI-306). No verifier terms and no re-election: a verifier keeps verifying until the community removes them (`removeVerifier`) or bans them. Remove the unused `activationDelay` and `deprecationWarning` fields of valuable actions and the event-only `termEnd`. Fresh deploy, no migration.
- S36 (DECIDED by owner, closes Q17 / SHI-307). Positions and credentials never expire and have no term: they last until the community closes (`closePosition`) or revokes (`revokeCredential`) them. New: an optional holder cap per position type (0 = no limit; approval fails when full). Revoking a ration-weight credential removes its points. Supersedes the credential validity/expiry wording in S25 and T6.
- S37 (DECIDED by owner, closes Q18). Community templates are wizard presets only; no new contracts. `applyParameterTemplate` and `scheduleParameterTransition` are dropped from the docs; later parameter changes go through governance proposals.
- S38 (DECIDED by owner, closes Q19). Remove alliances from `CommunityRegistry` (`formAlliance`, `allyCommunityIds`, `CommunityAllianceFormed`) with indexer, Manager and docs. Grouping uses `parentCommunityId`. No federation benefits.
- S39 (DECIDED by owner). Parent approval, kept simple: the parent community can approve or withdraw approval of a child (one flag). Registering with a parent works as today and nothing is blocked while unapproved; only approved children are shown and treated as part of the node (Manager, apps). Changing the parent clears the approval.
- S40 (DECIDED by owner; supersedes placement in S22, S27-S30, S32). The ration is an optional add-on. No core contract, ParamController key, role or ValuableActionSBT hook may mention it. The add-on lives in `contracts/addons/ration/`, holds its own parameters (ratio, carryover, cap factor, period length), changeable only by community governance.
- S41. Core marketplace plug, generic for any add-on: community governance approves add-ons; an approved add-on can set aside units of an offer, create orders without USDC from them (or through the offer's stock provider), and is notified of settlement and refunds. USDC buyers cannot take set-aside units; the add-on cannot sell beyond them. A seller must allow an add-on once before it can touch their offers (assumption, to protect third-party sellers).
- S42. External stock: the offer declares its stock provider (set by the seller, never by the buyer). Generalize the existing product module interface; HousingManager is one provider. Without a provider the Marketplace keeps a unit counter or unlimited flag.
- S43. No cash-buyer reservation switch and no per-wallet computation in the Marketplace: set-aside units replace reservation. The add-on sets aside units from the ratio automatically; its eligibility list (offers, housing units) and caps live in the add-on.
- S44. Members enroll their tokens once in the add-on; they count from the next period. The add-on keeps its own checkpointed total. Position tokens use their own points; credential points (dependents) are an add-on table. Anyone can remove an ended token. No change to the SBT and no separate weights contract.
- S45. A past period can be claimed while its credits would still be alive (period + carryover >= current period, max 12). Claims per period never exceed the pool.
- S46 (DECIDED by owner). All offers belong to the community; there are no third-party sellers. No per-seller add-on authorization (supersedes that part of S41): governance approval is enough. The ration set-aside limit is the ratio governance configures inside the add-on.
- S47. Governance designates the position type that manages the store. Its holders can create and edit offers (price, stock), release set-aside stock and pause an add-on immediately. Only governance approves, re-enables or revokes add-ons and designates the manager position. ADMIN keeps all of it as a fallback.
- S48. Each offer declares the position type that delivers it. Any current holder can mark an order delivered (replaces the single `operator` wallet). Whoever marked it is recorded and is the counterparty in a dispute.
- S49. If an order is not marked delivered within a community-configured period, the buyer can cancel and recover the full payment (ration orders: credits and stock). Does not apply to housing, which keeps its own cancellation.
- S50. Housing is core.
- S14. Dependents: workers with people in their care can receive extra ration. Shift only has to support the relation in its data model (for example one SBT per dependent). How it counts is each community's rule (a dependent SBT adds weight, or a community just gives a higher-valued position SBT). Configurable and defined per community.

Not applicable: migration of existing communities or funds. No community with funds exists; the next deploy is fresh.

## Current code that changes (from the repo map, 2026-12-15)

- `contracts/tokens/CommunityToken.sol`: public `mint`/`redeem`, `mintTo` with deposit, USDC backing, `maxSupply`, `FEE_ON_WITHDRAW`, plain transferable ERC20. Replaced by the ration credit (no backing, `_update` override blocking transfers, restricted issuance).
- `contracts/modules/Marketplace.sol`: single payment token `_communityToken` (`setCommunityToken`), `purchase` (community token escrow), `purchaseWithBacking` (USDC then mint), `_requirePurchasable` checks `revenueRouter.supportedTokens`. All settled sales go 100% to RevenueRouter; refunds pay in `order.paymentToken`.
- `RevenueRouter`: already holds any supported token; `supportedTokens` becomes USDC. Position points are registered at `registerPosition`; no period snapshot exists, so S5 is new work.
- `ParamController`: no ration keys; new keys needed (budget, period length, carryover, per-wallet cap).
- Dead after the change: TreasuryAdapter `buildCommunityTokenRedeemTx` and the Safe redeem allowlist, `useReserveIntegrity`, Manager `economy/token` panels, `checkout.ts` backing flow, indexer `community_token_events` and `OrderBackingMinted` handler (rework, not delete: the ration credit needs its own events).
- Deploy: BootstrapCoordinator requires `cfg.communityToken != 0` and calls `marketplace.setCommunityToken`; `treasuryStableToken` and `supportedTokens` must be the USDC address.

## Open questions (to close one at a time with the owner)

- Q1. CLOSED (S11): ration purchases are orders against the per-period ration stock; no USDC routing.
- Q2. CLOSED (S20, S21: PRODUCT by ratio, HOUSING per unit). Was: Which offers are ration-eligible: a per-offer flag with a ration price (default = USDC price), or a separate offer kind? Can one offer accept both USDC and ration?
- Q3. Who is a worker for the budget: only holders of an active position token (POSITION points), or also valuable-action/credential points? (Current decision text says POSITION points.)
- Q4. CLOSED (S17). Was: Period: length parameter, and who starts a period (permissionless `startPeriod` once the previous ended, or governance/admin)? What happens with periods nobody starts?
- Q5. CLOSED (S18). Was: Points snapshot: positions open/close during a period. Snapshot at period start only (a position opened mid-period gets nothing until the next period), or pro-rate?
- Q6. CLOSED (S23). Was: Refunds of ration orders: re-issue the credit with its original period stamp, or issue a fresh credit valid for the current period? Expired credits cannot be refunded?
- Q7. CLOSED (S28). Was: Is the ration credit a core module of every community or optional (a community that only sells for USDC does not deploy it)? Affects BootstrapCoordinator and the wizard.
- Q8. CLOSED (S26, plus S19/S20). Was: Stock control: who sets the per-offer stock and the per-wallet per-offer cap per period (offer parameters set by the admin or governance when creating the offer)?
- Q9. CLOSED by S12: the budget is derived from the stock allocated to ration.
- Q11. CLOSED (S25). Was: PARTLY CLOSED (S15: multiplier per community). Open: Q11b, extend ValuableActionSBT (kinds today: WORK, ROLE, CREDENTIAL, POSITION, INVESTMENT; TokenData already has a `weight` field, set to 0 by the mint paths) with a DEPENDENT kind, or a separate small registry? Who issues it (admin/governance, with what evidence)? Does a dependent SBT add a fixed weight per dependent, or a ParamController multiplier per community?
- Q12. CLOSED (S16: credits are fungible, workers keep leftovers per carryover rules). Was: Fungibility vs stock: credits are fungible across offers but stock is per offer, so a worker may hold credits for a product that already sold out its ration allocation. Accept this (credits expire or carry over), or issue credits per offer (less flexible, S7 says workers choose freely)?
- Q13. CLOSED (S19). Was: Stock: Marketplace `Offer` today has no stock or quantity field (only price, kind, product, cohortTag). Ration needs stock per offer. Track stock on-chain (new `stock` and ration allocation fields, decremented by orders), or keep stock off-chain and have the admin/governance declare units offered for ration each period?
- Q15. CLOSED (S22). Was: Stock contention: cash and ration orders share one stock. Reserve the unspent ration cap so cash buyers cannot take it (released when the period ends), or first come first served (a ration cap can then be unfulfillable)?
- Q14. CLOSED (S24: housing ration ships in the same redeploy). Was: Housing in ration: include in the same redeploy (per-unit flag, full-period reservation, ration price = nightly prices summed) or ship PRODUCT first and add housing later?
- Q10. CLOSED (S32). Was: Roles: who may call the issuance entry point (permissionless claim against the stored period budget, with the contract itself holding the minter role)?

## Tasks (final scope of the single redeploy)

- T1 (S2, S8, S9, S16, S23, S32): `RationCredit` token: non-transferable, unbacked, period-stamped balances, FIFO spend, lazy expiry, carryover, claim, refund re-credit with original stamp. Replaces `CommunityToken` and module key `communityToken`.
- T2 (S17, S18, S29): global checkpointed total of ration-weight points, hooks from position and modifier-credential issue/close, claim weight from the member's own token ids as of period start. Tests: invariants on total vs sum of active tokens.
- T3 (S3-S5, S12, S13, S20, S22, S26, S27, S30, S32): ParamController keys (rationEnabled, ratio, period length, carryover, cap factor, reserve flag, modifier credentials and points) and the period/pool/cap logic.
- T4 (S1, S11, S19, S31): Marketplace: USDC-only cash payment, `GENERIC` -> `PRODUCT` with on-chain stock (all orders decrement), ration-eligible flag, ration orders, reservation, refunds in the original payment. Remove `purchaseWithBacking`, `setCommunityToken`, backing interface.
- T5 (S21, S24): HousingManager: per-unit ration flag, full-period reservation, ration price = sum of nightly prices.
- T6 (S25, S29): modifier credentials: `CredentialManager` validity/expiry and end (SHI-307) so a credential can stop counting.
- T7: BootstrapCoordinator, deploy scripts, wizard (ration optional, activation later), access-matrix wiring. Includes the other redeploy items: role 16 able to reject applications, ProjectFactory restricted functions wired to a role so composed proposals can execute, TreasuryAdapter redeem path removed.
- T8: Indexer projections and events (ration claims, ration orders, stock, period pool); remove community_token_events and OrderBackingMinted flow.
- T9: Manager: ration claim and spend UI, stock and ration settings, cap warning (S26), new checkout; remove token panels.
- T10: Docs EN/ES (Tokenomics, CommunityToken -> RationCredit, Marketplace, Housing, Flows, Layers, guides) and the new runbook for the finished product.
- T12 (S33): `Engagements` juror-vote getters for engagement and appeal, with tests.
- T13 (S35-S39): remove `activationDelay`, `deprecationWarning`, event-only `termEnd` and alliances; optional holder cap per position type; parent approval of child communities.
- T11: Owner test findings (to be appended) and optional SHI-306/308 if the owner includes them.

Every contract task is high-risk (money paths, authority): independent verifier per task, Copilot review, then the separate completeness audit.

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
