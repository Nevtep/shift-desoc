# SHI-337 Work offers: the community offers a task and whoever does it is paid

Linear: SHI-337 (Feature, Shift Protocol). Branch `feat/SHI-337/work-offers`, cut from SHI-346. One PR to `ia/develop`, delivered as work-unit commits. Tests: `forge test`, `pnpm hh:test`, `pnpm --filter @shift/web test:unit`, `pnpm --filter @shift/indexer run test:unit`.
Objective: pay for one-off work from escrow, verified by the usual engagement jury, with a say for whoever puts up the money. It ships in the final Base Sepolia redeploy.

Marks: **[owner]** decided by the owner; **[design]** chosen while writing this spec to make an owner rule work, and reported to the owner.

## Specs

### Module

- S1 [owner] A new per-community contract `WorkOffers` holds the offers and their money. `Engagements` is not changed.
- S2 [design] It is registered as the extension module `WORK_OFFERS` (`CommunityRegistry.setExtensionModule`). The registry has about 1 KB free, so it gets no fixed key.
- S3 [owner] Every new community is created with it: deploy scripts, web wizard, verification and role wiring.

### Publish

- S4 [owner] "The community offers a task paid from its treasury. A member can also publish one with their own money. The payment is held by the offers contract from that moment."
  - The caller of `publish` pays and is the funder. Only the community's treasury Safe or a member can call it.
  - An offer has: action type (active, of this community), currency, amount above zero, time to deliver (1 to 365 days), description URI and optional chosen worker.
- S5 [design] The currency must be allowed by the community's `TreasuryAdapter` (`tokenAllowed`). The contract must receive exactly the amount, so tokens that charge a fee on transfer are refused.
- S6 [design] Publishing needs an arbitrator configured; it reverts otherwise, like investment rounds with milestones. The arbitrator is fixed into the offer when it is published.
- S7 [design] The deploy registers `publish` as an allowed treasury call, so the Safe can fund offers without extra setup.

### Take

- S8 [owner] "One person takes the task, with a deadline. If they do not deliver in time, the offer opens again. A person can hold only one taken task at a time. Whoever publishes can choose who gets the task."
  - Without a chosen worker, any member can take it. With one, only that address can, member or not. The chosen worker still has to take it: nobody is committed by someone else.
  - The funder cannot take their own offer.
  - The worker can give the task back. Holding a task ends when it is delivered, given back or reopened.
- S9 [design] Open offers are for members, because the limit of one task per person means nothing if anyone can take them with new wallets.
- S10 [design] Someone who gave back, missed the deadline or was rejected cannot take the same offer again unless the funder chooses them again after that. Without that step a chosen worker could renew the deadline forever and the funder would never get the money back.

### Deliver

- S11 [owner] "The worker submits a normal engagement with evidence and the usual jury verifies it." The worker then links it with `deliver`, before the deadline.
- S12 [owner] "An engagement can be used for one offer only. It must belong to whoever took the task, match the offer's action type and have been submitted after the task was taken." Submitted after means an engagement id above `lastEngagementId` at the moment of taking.
- S13 [owner] When the engagement is finally rejected (`isFinal`), the worker can take it to the external arbitrator, paying the fee.
  - Anyone starts that period once the rejection is final. It lasts as long as the review period fixed in the offer, and needs evidence, like an objection.
  - If the worker does nothing, then anyone can reopen the offer and the funder can cancel it. Not before.
  - A rejection because the jury never voted counts as a rejection: the worker has the same recourse.

### Review and payment

- S14 [owner] "After the jury's final approval, whoever put up the money has a few days to object. Silence pays the worker."
  - Anyone can start the review once the engagement is finally approved. The period is `WORK_OFFER_REVIEW_PERIOD` (ParamController, 1 to 30 days, default 7) and is fixed into the offer when it is published.
  - After it, anyone can settle and the worker is paid. The funder can accept earlier.
- S15 [owner] "The external arbitrator decides: the worker is paid or the money goes back."
  - Objecting needs evidence and opens the dispute in the same transaction. Whoever objects pays the arbitration fee; any excess is returned. [design, announced to the owner]
  - Ruling 1 pays the worker and ruling 2 returns the money.
  - [design] Without a decision the jury's result stands. A refusal to rule, a ruling after 90 days or no ruling after 90 days pays the worker if the jury approved, and returns the money if it rejected.
- S16 [owner] "The funder alone can never keep both the work and the money." S13 covers the case where the funder is a juror and no appeal panel can be drawn.
- S17 [design] The ruling only records the outcome. `settle` moves the money, so a token that refuses a transfer cannot block the arbitrator.

### Cancel and manage

- S18 The funder can cancel, and gets the full amount back, while the offer is open, or when it was taken and the deadline passed without delivery. Never while a worker is in time, or after delivery, unless the engagement was finally rejected and the worker's period to go to the arbitrator ended.
- S19 [design] For offers paid by the treasury, choosing the worker, cancelling, accepting and objecting are open to a position with permission (`SBTPermissions`), or to the community authority, as in store claims. A governance vote takes longer than the review period, so without a position nobody could object in time. For a member's offer only that member can do it. Nobody can choose themselves as the worker of a treasury offer they manage: they could renew their own deadline forever.
- S20 Refunds of treasury offers go to the community's current treasury; refunds of members' offers go to the member.

### Safety

- S21 The contract always holds at least the sum of unsettled offers per currency. Each offer pays out exactly once.
- S22 Pause stops publishing and taking only. It never stops delivery, objections, rulings, settlement or refunds.
- S23 Checks, effects, then transfers; `nonReentrant` on every function that moves money.

### Indexer and Manager

- S24 The indexer discovers the module, projects offers with their full history, and serves list and detail endpoints.
- S25 The Manager lets a person list and open offers, publish (member, or treasury proposal with approve plus publish), take, give back, deliver from their submitted engagement, accept, object with evidence, settle, reopen and cancel. Each action shows only when it can work, and the next step, its date and who can do it are visible.
- S26 When treasury spending limits are on, the Manager says before proposing that funding an offer uses twice its amount of the period's limit, because the treasury guard counts the approval and the transfer. Before taking, the Manager warns when the action type's cooldown or limit of open engagements would stop the worker from submitting.
- S27 The review period is shown and editable with the other parameters. Texts in Spanish and English.

### Documentation

- S28 Docs in English and Spanish describe the module, its roles, parameter, deploy variables and flow, and say the same thing.

## Non-goals

Several winners, partial payments, tips, applications on-chain, an on-chain link to a request, changes to `Engagements` or `CommerceDisputes`.

## Accepted limits

- A funder who is also a verifier can be drawn for the jury. With few verifiers there may be no appeal panel, so S13 gives the worker the external arbitrator.
- A worker paid by a ruling after a rejection gets the money only: the engagement stays rejected, without SBT or membership reward.
- A contract wallet that cannot receive ERC-721 tokens can never be approved, because approval mints the SBT.
- If the token refuses the recipient, that offer waits and can be retried. Other offers are not affected.
- If governance deactivates the action type after someone took the task, they cannot submit and the offer reopens unpaid.
- Nothing notifies the contract when a jury resolves, so someone has to send the review, settle and reopen transactions. All three are open to anyone.

## Tasks

- [x] T1 (S1, S4-S23) contract, interface, ParamController bounds and Foundry tests. High risk: its own commit. Route: delegated (long parent session). Commits 04e21ee9 and e65f1ec4.
- [x] T2 (S2, S3, S7) layer factory, deploy scripts, wizard, roles, access matrix, allowlists, ABIs, bundles, verification. Route: delegated after T1. Commits 88c01e68, f2802a80, e16bbb1b, e9ae3d57.
- [x] T3 (S24) indexer. Route: delegated after T2. Commits 24581915, 87c1a293, 38492442.
- [x] T4 (S25-S27) Manager. Route: delegated after T3. Commits 04fac1f8 to 02c9fa52.
- [x] T5 (S28) docs EN/ES. Commit 7043648e.
- [ ] T6 full suites, coverage gate, layer gas under 16,777,216, independent verifier, separate audit, PR.

## Checks

`forge test`; `pnpm cov:gate`; `pnpm hh:compile --force` and `node scripts/copy-web-deploy-artifacts.js --check`; `pnpm hh:test`; web and indexer unit; `check:events`; `tsc` in `apps/web` with no new errors.

## Log

- L1 (2026-12-19, owner): "profundizá sobre las ofertas de trabajo puntual (SHI-337) y separar Engagements en dos. Las dos tocan contratos, no quiero tener que hacer mas redeploy mas adelante. porque separar engagement y porque no hariamos ahora las one shot?" The flow quoted in S4, S8, S11, S14 and S15 was proposed, and the owner answered: "Sí, sumalas".
- L2 (2026-12-19): told the owner that S6 and the fee rule of S15 follow the store and investment rounds unless they say otherwise.
- L3 (2026-12-19): mapped the precedents. Money and arbitrator follow `InvestmentCohortManager`; permissions follow `CommerceDisputes`; registration follows `MembershipInvites`.
- L4 (2026-12-20): T1 done. RED: 70 of 73 tests failed against a stub. GREEN: 68 WorkOffers, 2 ParamController and 3 guard tests; full `forge test` 1452 passed, 0 failed, 1 skipped. Deployed size 15,594 bytes. S10 corrected after the implementer showed that the first wording could hold the money forever.
- L5 (2026-12-20): the independent verifier failed S16. With 3 approvals of 3 and five verifiers, a funder drawn as juror rejected alone, no appeal panel could be drawn, and the funder kept the work and the money. It also found that a worker holding the treasury position could renew their own deadline.
- L6 (2026-12-20, owner): asked whether the worker should be able to take a final rejection to the external arbitrator, paying its cost, in the same period as an objection, the owner answered: "Sí, agregalo". S13, S15, S16, S18 and S19 rewritten; T1 reopened.
- L7 (2026-12-20): recourse of S13 done. RED: 31 new tests failed. GREEN: full `forge test` 1470 passed, 0 failed, 1 skipped. Deployed size 16,221 bytes. Two people who manage treasury offers could still choose each other and renew a deadline; ending their positions stops it.
- L8 (2026-12-20): T2 done. The module is deployed by CoordinationLayerFactory: 9,463,254 gas, against 13,242,544 already used by Commerce. After merging the recourse: `pnpm hh:test` 61, web 2034, indexer 196, `check:events`, 35 artifacts checked, `tsc` with its 23 known errors.
- L9 (2026-12-20, owner): "si, subilo a 90 dias". `ARBITRATION_TIMEOUT` goes from 30 to 90 days in WorkOffers, CommerceDisputes and InvestmentCohortManager. In the last one the same constant also limited how long objectors have to request the jury; that stays at 30 days as `ARBITRATION_REQUEST_PERIOD`, so an objection nobody pursues does not hold a milestone for three months.
- L10 (2026-12-20): second independent verification at `b228ceac`: the contract passed every spec with no blocker. One blocker in the web wizard: modules keep the community id predicted before registration, and nothing compared it with the real one. After a lost receipt, or if a stranger registered first, WorkOffers could serve another registry entry, whose admin could take treasury refunds. Fixed in `d249586e`: the run continues only if the registry names this wallet as creator of that id and the registered modules are its own; otherwise it stops. Also fixed: the handoff without verified work offers (`34232b01`), an investment arbitrator without code (`3669b89f`), a deploy that could not resume (`a204e53c`) and MembershipInvites missing from the scripts (`1748ac88`).
- L11 (2026-12-20): T3 to T5 done, and SHI-347 merged in. On the merged code: `hh:test` 63, web 2356, indexer 237 and 133, `check:events`, 35 bundles checked, `tsc` with its 23 known errors.
- L12 (2026-12-20): the screens were seen in a local browser with simulated data only. Nothing ran against a real network. SHI-350 tracks null characters in event texts for the rest of the indexer.
- L13 (2026-12-20): third independent pass at `994b7e75`, on the wizard fix and the 90-day limit: no open blocker. It interrupted the wizard at every transaction (35 admin-managed, 42 governance-managed) and the script wiring at every transaction (94 and 101). It found ten stale bundles, already refreshed in `69ae1607`. Its minor notes are fixed in `b42c2637`, `da8f0164`, `a2f1beac` and `3d20260a`: retry before giving up a deployment, warn about unset arbitrators before the handoff, and check what VERIFY requires before the first handoff transaction. Those four commits have their own tests and no separate independent pass. RequestHub binding to the community of its first request is SHI-351.
- L14 (2026-12-20): `cov:gate` passed at `bc3df725` (98.01% lines, 98.54% branches); the later commits change no contract. Web 2366, `hh:test` 66, deploy rehearsal 45 checks.
- L15 (2026-12-20): the completeness audit passed at `b4045fef` and PR 245 was opened. Copilot left 8 comments, all confirmed and fixed in `9c35c2bd` to `481ee893`: outdated recorded factories are detected before anything is deployed, the handoff refuses zero supply before its first transaction, pause state belongs to a contract address, the submit form reads the limit of the Engagements that receives the work, a newly unset arbitrator needs a new acknowledgment, a treasury proposal needs the Timelock as the only owner of the Safe, the time to rule is read from the round's own manager, and a draft cannot move more than the Safe holds. No contract changed. Web 2395, `hh:test` 73, indexer 263 and 133. The pause table changes, so the indexer needs a reindex.

Risk: high. Items 1, 2 and 3: escrowed money, roles and a new public contract. Independent verifier required.
