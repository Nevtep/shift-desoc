# SHI-333 + SHI-331: investor revenue share, rounds, milestone jury, currencies

Objective: investor cohorts become revenue-based financing. Each cohort is one escrowed round that collects a fixed, capped share of investment-currency sales until it reaches its return target; milestones are judged by an ERC-792 jury; investors must approve the replacement of the contracts that pay them. Marketplace offers are priced in any accepted currency (SHI-331).
Branch: `feat/SHI-333/investor-revenue-share` from `ia/develop`. Delivery: work-unit commits per task, one PR, one final redeploy (no live migration). Test runners: `pnpm forge:test`, `forge build --sizes`, `pnpm --filter @shift/indexer run test:unit|check:events|check:compat`, `pnpm --filter @shift/web test:unit`.
Source of truth: Linear SHI-333 and SHI-331 (requirements, owner quotes, rejected alternatives). Replaces branch `feat/investor-guarantees` (only `153cad96` reused, as test ideas). Out of scope: SHI-336 items 2-6, SHI-329, SHI-330, SHI-337.

## Specs

- S1 Share per cohort, declared at creation with its target amount; applies to all sales or only to sales of offers tagged to the cohort's project.
- S2 Proportional: a cohort that raises half of its target takes half of its share. Nobody can invest above the target.
- S3 Community cap on the total share committed to investors, per sale (general cohorts plus that offer's project cohorts). Lowering it does not touch existing cohorts.
- S4 Investors are paid first; one parameter splits the rest between work and treasury; with no active positions the work part goes to treasury.
- S5 The whole share is reserved against the cap at round creation; what was not raised is freed at close; each tranche starts collecting when released; a refund frees what was reserved and not delivered.
- S6 Return target unchanged; a recovered cohort's share goes back to work and treasury.
- S7 A funded cohort that is still owed cannot be deactivated.
- S8 Currency veto while a cohort is unrecovered: objection window; blocked when a majority of any one cohort objects; silence passes.
- S9 Cap and split configurable in the wizard and deploy env variables, defaults 50% cap and 50/50 split, changeable by governance.
- S10 One round is one cohort with several milestones; no 20-investor cap, no loop over investors, no per-tranche cohorts. A release only raises the share that cohort collects.
- S11 A round has a target and a deadline; whichever comes first closes it. No money reaches the community before close. Cohorts collect from close.
- S12 Below the minimum at the deadline the round fails; every investor withdraws; the reserved share is freed.
- S13 A direct investment is a one-tranche round released at close; no other path pays the community on investment.
- S14 Anyone can close a round once its target is reached or its deadline passed.
- S15 The investment SBT is minted at investment; a refunded investment is marked ended (full refund only; a partial refund keeps collecting on the released part).
- S16 With several tranches the first is released at close; each approved milestone releases the next.
- S17 Each milestone has a due date set at creation; not submitted by then, investors withdraw the unreleased part with no one's permission. Submitted on time, it follows the normal path even if the date passes.
- S18 The community submits; no majority objection within the window approves it. A cohort majority objection opens the jury path; the burden of proof is on the objector: if nobody takes it to the jury within `ARBITRATION_TIMEOUT` from the objection, it is met.
- S19 Jury: same ERC-792 interface and configurable arbitrator address as CommerceDisputes; one question, two answers; ruling 1 community, 2 investors, anything else or no answer within 30 days community. Fees paid by the requester. A round with milestones cannot be created without an arbitrator.
- S20 Projects: a cohort declares a `ProjectFactory` project id or none; a project can have several cohorts; the project's cohort field is removed; offers are tagged with a project; closing a project changes nothing owed.
- S21 Replacing the router or the cohort manager while investors are owed needs express approval of every owed cohort by a majority of its weight (what is still owed at the return target); silence does not pass; open rounds count; the admin phase is locked too. With no investors owed, governance decides alone.
- S22 The registry stores the router and the cohort manager; only those exact addresses record payments and investments; a role alone is not enough.
- S23 The Marketplace keeps its own router address; changing it asks the approval contract first.
- S24 Investors cannot propose, they approve one exact address. A normal Governor proposal; without approval execution fails and stays executable later without a new vote.
- S25 Currencies (SHI-331): the community approves accepted currencies; one per offer; default is the investment currency; cohorts earn only from investment-currency sales; no swap; other currencies go to work and treasury.
- S26 Investment terms state the limits listed in SHI-333 and SHI-331.

## Module split

As settled in SHI-333 (four boxes); *(tech)* marks implementation detail inside a box.

- **CohortRegistry** (data, who may write, no money): per cohort `projectId, shareBps, targetAmount, minAmount, raised, released, reservedBps, status (OPEN, COLLECTING, ENDED, FAILED), manager` *(tech: each cohort finishes with the manager that created it)*; reservations per project checked against `INVESTOR_SHARE_CAP_BPS`; stores `revenueRouter`, `cohortManager`, `investorApproval` (set once). Writes: `restricted` role 2 and caller == cohort manager; `markRecovered` role 1 and caller == `revenueRouter`; `setRevenueRouter`/`setCohortManager` ADMIN and `investorApproval.isApproved`. Removed: priority, start/end, `getCohortWeight`, `activatePlanCohort`, `setCohortActive`.
- **InvestmentCohortManager** (rounds, no sale split): `createRound`, `invest`, `closeRound`, `withdraw`, `submitMilestone`, `objectMilestone`, `requestArbitration` (payable, excess refunded), `rule` (IArbitrableV2), `finalizeMilestone`, `setArbitrator`, pause. Claim weight per investor = commitment / raised, fixed at close. Removed: direct `invest`, plans, attestor, threshold, investor cap and array, `enableRefund`, `voteMilestone`, wrappers.
- **RevenueRouter** (split and claims, no rounds): immutable `investmentToken` and `cohortRegistry`; `routeRevenue(token, amount, projectId)`; investment token pays collecting cohorts first, capped at what is owed; the rest split by `WORK_SHARE_BPS`. Removed: tag-first, pro rata, priority, minimums, spillover.
- **InvestorApproval** (new, counts, executes nothing): `approve`, `isApproved`, `openObjection` (role 22, Marketplace), `object`, `blocked`.
- From decided text, outside the table: ProjectFactory drops `cohortId`; StoreCatalog offers carry `projectId` and `currency`; Marketplace currencies with the objection window; ParamController keys `INVESTOR_SHARE_CAP_BPS`, `WORK_SHARE_BPS`, `CURRENCY_OBJECTION_WINDOW` (default 7 days, 1-30 days) replace the minimums, spillover and priority keys.

## Tasks

| ID | Specs | Work | Route | Depends | Status |
|---|---|---|---|---|---|
| T1 | S3 S4 S9 | ParamController policy keys and bootstrap struct (CommunityRegistry margin 394 B: shrink only) | inline | - | done 5307bb13 |
| T2 | S1-S7 S22 | CohortRegistry rewrite | inline | T1 | done 5307bb13 |
| T3 | S8 S21 S24 | InvestorApproval and registry setters | inline | T2 | done 5307bb13 |
| T4 | S1 S4 S6 S25 | RevenueRouter routing | inline | T2 | done 5307bb13, dust fix |
| T5 | S10-S19 | Rounds and milestone jury in InvestmentCohortManager | inline | T2 | done 5307bb13, 23d56d87 |
| T6 | S20 S23 S25 S8 | StoreCatalog, Marketplace currencies, ProjectFactory | inline | T3 T4 | done 5307bb13, 23d56d87 |
| T7 | all | Deploy wiring, roles, access matrix, env, wizard executor, bundles | delegated (parallel unit, disjoint surface) | T5 T6 | done 388d27e6 |
| T8 | all | Indexer handlers, schema, ABIs | delegated (parallel unit) | T7 | done b8798a44, 23d56d87 |
| T9 | all | Manager screens and wizard defaults | delegated (parallel unit) | T7 | done 15439574, 23d56d87 |
| T10 | S19 S26 | Terms, docs EN/ES, redeploy checklist, sizes, independent verifier | docs delegated; verifier independent | all | done f834aaae, 23d56d87; verifier blockers fixed |

## Risks

Rounds contract size (20.0 KB, arbitration added; removals must pay for it). CommunityRegistry 394 B margin. A Marketplace router unknown to the registry makes investment-currency settlements revert (deploy verification checks both match). No bypass setters. Pro-rata dust.

## Log

- L1 Owner (2026-12-18): "quiero que apliques todo ese cambio grande que hicimos en G133, que cambia lo de los hitos, la corte, cómo se le paga, todo eso, y con ya los contratos cerrados, y hechos, ahí redespliego. Hacé todo. Y usá ODD, rompen tareas."
- L2 Owner: "No reinventes la rueda": the module split was already settled; the design talk transcript was read in full and SHI-333/331/329/330/336 corrected.
- L3 Technical gaps resolved by the owner's rules: objection never taken to the jury counts as met (burden of proof on the objector); each cohort finishes with its own manager; SBT ends only on a full refund; currency window default 7 days.
- L4 2026-12-18: contracts for T1-T6 written inline and compiling (`forge build contracts`: exit 0). EconomicLayerFactory deploys InvestorApproval; role 22 `INVESTOR_APPROVAL_OBJECTION_ROLE` for the Marketplace. Tests (forge) delegated to one writer, deploy flow (T7) to a second writer with disjoint surfaces (context backstop + parallel units).
- L5 2026-12-18: T7 deploy (delegated) done: `pnpm hh:test` 54 passing, hardhat rehearsal OK, web deploy/actions vitest 299/299 after the forge ABI refresh; wizard investment-arbitrator field and verification labels added inline (components 421/421). T8 indexer (delegated) done: unit 176, integration 133, check:events and check:compat pass; InvestorApproval found through InvestorApprovalSet. T9 Manager delegated; docs delegated; forge tests still running.
- L6 2026-12-18: forge tests (delegated) found one contract bug: RevenueRouter credited index rounding dust to the treasury while positions recovered it through the accumulated index (owed > held). Fixed inline: the work part is fully allocated when positions exist, dust stays unallocated; the four marked tests became regressions. `forge test`: 1126 passed, 0 failed, 1 skipped. Commit 5307bb13 (T1-T6 contracts + forge tests). `pnpm cov:gate` falls back to a hardcoded estimate when `forge coverage` fails to compile (stack too deep in a governor-style function); pre-existing, coverage not measured. Docs (delegated) done: 53 files changed + 2 new, zero hits for the removed terms.
- L7 2026-12-18: T9 Manager (delegated) done: web unit 312 files / 1958 tests pass, tsc 23 (base). Commits: 5307bb13 contracts+forge tests (T1-T6), 388d27e6 deploy (T7), b8798a44 indexer (T8), 15439574 web (T9), f834aaae docs (T10 docs). Independent verifier launched over adeee124..HEAD (high risk: contracts, roles, deploy).
- L8 2026-12-18: independent verifier: every S# PASS except S17/S18 and S8. Blocker 1: the next milestone cannot be submitted while one is in review, so an objection nobody took to the jury still made the next milestone LATE. Fix: when a milestone is met, later due dates move out by its review time (`dueDateShift`, `dueDate()`, `DueDatesShifted`). Blocker 2: a vetoed currency stayed pending (the revert undid the delete) and anyone could accept it later. Fix: a veto settles it as rejected (`CurrencyRejected`), and a pending currency cannot be proposed again. RED: regression tests in test/MilestoneCurrencyRegressions.t.sol failed to compile before the fix; GREEN after. `forge test`: 1130 passed, 0 failed, 1 skipped. Indexer projects both events (unit 178, check:events OK); Manager closes a blocked currency as rejected (web unit 1958); docs EN/ES updated.
- L9 2026-12-18: sizes (`forge build --sizes`, runtime bytes, limit 24,576): CommunityRegistry 24,035 (margin 541), InvestmentCohortManager 18,837, Marketplace 15,282, ParamController 14,097, RevenueRouter 11,067, CohortRegistry 10,154, InvestorApproval 4,591. All tasks done; next: separate-thread completeness audit, then PR to ia/develop.
- L10 2026-12-18: completeness audit (separate thread) at 1b9525ec: `incomplete`, two in-scope gaps. S9 partial: the wizard had no inputs for the cap and the work split; added percent inputs on the currency step (defaults 50/50, 0-100 with two decimals, Next blocked when invalid), RED then GREEN in tests/unit/components/deploy-config-currency-step.test.tsx. DOC-STATUS: IMPLEMENTATION_STATUS 3.7/3.8/3.9 and a STATUS_REVIEW changelog entry updated. Synced with origin/ia/develop 51e26f2b (SHI-335) in merge e0c0a1ed: conflicts in the store indexer handler (one getOffer read now gives price, project and currency) and useWriteSurface (accepts both `value` and `valueFrom`); the SHI-335 createOffer allowlist signature moved to the new OfferParams. Web unit 1967, indexer unit 186, tsc 23.
- L11 2026-12-18: PR #233 (into ia/develop) opened at b589ac05 after the re-audit passed; CI green. One Copilot review: 9 findings, all verified and fixed. Contracts (ca9c6a1b): `collecting` returns exact shares (bps x 1e18) instead of flooring to whole bps; `createRound` refuses a minimum that cannot fund every tranche but the last; a ruling after `ARBITRATION_TIMEOUT` counts as met; provider offers use the investment currency. Indexer/web (b732b0f8, delegated writer, disjoint surface): InvestorApproval registration checks its `cohortRegistry()` and never remaps; a replaced manager's round events still resolve; the Manager uses the cohort's recorded manager, OPEN = 1, and requires a positive, fundable minimum. Independent verifier: PASS on six items, one BLOCKER introduced by the exact shares: reservations still floored, so exact payouts could pass the cap and, at a 100% cap, exceed the sale and revert every sale. Fixed: `reservedBps` rounds up and the router clamps payouts to the sale; regression `testExactSharesNeverExceedTheCap` (RED 1666 != 1667, then GREEN). `forge test` 1135 passed, hh:test 54, indexer unit 190, web unit 1973; sizes CommunityRegistry 24,035, InvestmentCohortManager 19,049, CohortRegistry 10,221, RevenueRouter 10,942, StoreCatalog 6,457.
