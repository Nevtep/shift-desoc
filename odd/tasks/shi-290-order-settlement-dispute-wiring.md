# SHI-290 Order settlement and dispute wiring (I04)

Linear: SHI-290 (Bug, Shift Protocol, `domain:contracts`, `workflow:needs-spec`; wizard part touches deploy flow). Delivery branch: `fix/SHI-290/order-settlement-dispute-wiring` cut AFTER SHI-288 merges. Delivery strategy: `ask-on-risk`, work-unit commits, high-risk slices alone. Test runner: Foundry (`pnpm forge:test`); web `pnpm --filter @shift/web test:unit`; indexer `check:events`/`check:compat`.
Batch position: C1 step 3 of `I01 -> I03 -> I04 -> I35 -> I02 -> I08`. Sources: triage rows D-02, D-04 (code), D-12, P-01, Engram `decisions/commerce-disputes-arbitration`.

## Objective

An undisputed order settles after the dispute window by ANY wallet; fulfilment cannot depend on one seller key (housing `checkOut` drives it); cancelling a dispute leaves the order settleable; a dispute on a wizard-deployed community can be finalized (the receiver is wired by every deploy path).

## Problem (verified)

- `settleOrder` is seller-only: `Marketplace.sol:379-383` (`if (msg.sender != offer.seller) revert OnlySeller()`). Under owner S1 the seller is only an operator, and no keeper exists (D-02).
- `markOrderFulfilled` is seller-only too (:360-364). `HousingManager.checkOut` (`HousingManager.sol:403-415`) only flips the reservation to CHECKED_OUT; it never tells the Marketplace, so a housing order stays `ESCROWED` and unsettleable (D-04 code part).
- `CommerceDisputes.cancelDispute` (:356-369) sets the dispute CANCELLED and clears `activeDisputeFor` but never calls the receiver, so `Marketplace` order stays `DISPUTED` forever (D-12): `settleOrder` requires `FULFILLED` (:384), `onDisputeResolved` requires `DISPUTED` (:528).
- `setDisputeReceiver` is called only by `scripts/hardhat/community-deploy-lib.ts:1074`. The wizard executor (`apps/web/lib/deploy/factory-step-executor.ts`) and `BootstrapCoordinator` (`contracts/core/BootstrapCoordinator.sol:474-481` only calls `setCommunityActive`/`setCommunityToken`) do not, so `_finalize` reverts `NoReceiver()` (CommerceDisputes.sol:257) for wizard-made communities (P-01). Verified by grep: no `setDisputeReceiver` in the wizard executor or Bootstrap.
- Outcome codes are `1 = refund buyer`, `2 = pay seller/community` (`CommerceDisputes.sol:260`, `Marketplace.sol:532-543`).

## Scope

In: `Marketplace.sol` (`settleOrder`, `markOrderFulfilled`, new product-fulfil hook, dispute-cancel callback), `IDisputeReceiver.sol` (new callback), `CommerceDisputes.cancelDispute`, `HousingManager.checkOut` (one hook call only), wizard/Bootstrap/hardhat-lib wiring of `setDisputeReceiver`, tests, ABIs.
Out of scope: refund policy and arbitrator (I35/SHI-295 rewrites CommerceDisputes; keep this change small so it merges cleanly), removing the internal jury (I35), removing stake/stablecoin from Housing (I08), indexer handlers (A4), mint+pay (I02).

## Non-goals

- Do not remove or restructure the jury here; `setJuryConfig` stays untouched in this issue and is deleted by I35 (owner: "no `setJuryConfig`" in the final wiring; in this issue the wiring simply does not add it).
- No timeout/no-show path for escrow that is never fulfilled (see Risks and Q2).

## Specs

- S1 (D-02) `settleOrder` is permissionless once the window has passed. Acceptance: any EOA settles a `FULFILLED` order after `fulfilledAt + DISPUTE_WINDOW` (3 days, :37); before that it reverts `DisputeWindowActive`; wrong status reverts `InvalidStatus`; value still goes only through the RevenueRouter (SHI-288 S3); `OrderSettled` event unchanged.
- S2 (D-02/D-04 code) Fulfilment: `markOrderFulfilled(orderId)` stays callable by the offer operator (`offer.seller`); in addition `Marketplace.fulfillFromProduct(uint256 resourceId)` (mirrors `cancelFromProduct` :418-443, keyed on `productResourceOrder[msg.sender][resourceId]` so only the offer's own product module can call it for its own resource) moves `ESCROWED -> FULFILLED` and starts the window. `HousingManager.checkOut` calls it after setting CHECKED_OUT (via `reservationMarketplace[reservationId]`, :113, :351). Acceptance: a guest check-in/check-out of a housing reservation makes the order `FULFILLED`; after 3 days anyone settles; a random contract calling `fulfillFromProduct` reverts `OrderNotFound`; calling it twice reverts `InvalidStatus`.
- S3 (D-12) `cancelDispute` restores a settleable state. `IDisputeReceiver` gains `onDisputeCancelled(uint256 disputeId)`; `CommerceDisputes.cancelDispute` calls it (after state update, receiver required: `NoReceiver` otherwise); `Marketplace.onDisputeCancelled` (only the CommerceDisputes address) sets the order back to `FULFILLED`, resets `fulfilledAt = block.timestamp` (a fresh window so the buyer can dispute again once) and clears `order.disputeId` and `disputeToOrder[disputeId]`. Acceptance: after governance cancels, the order is `FULFILLED`, `canOpenDispute` is true, and after the new window anyone settles; cancelling twice reverts `DisputeNotOpen`. (Default for the window reset: see Q1.)
- S4 (P-01) Every deploy path wires the receiver: `scripts/hardhat/community-deploy-lib.ts` already does (:1074; keep); the wizard executor gets an explicit step `commerceDisputes.setDisputeReceiver(marketplace)` in the same configure phase that runs `marketplace.setCommunityActive/setCommunityToken` (find the step in `apps/web/lib/deploy/factory-step-executor.ts`, gas table near :114); `BootstrapCoordinator` either performs the call (add `commerceDisputes` to its runtime config) or the wizard step is the single owner. Default: wizard step + bootstrap check function `assertDisputeWiring` used by verification (`apps/web/lib/deploy/verification.ts` already has tests). Acceptance: a Foundry deployment-wiring test and a wizard unit test show `commerceDisputes.disputeReceiver() == marketplace` right after deployment, and a dispute can be finalized in that fixture.
- S5 Roles unchanged: `COMMERCE_DISPUTES_CALLER_ROLE` and `HOUSING_MARKETPLACE_CALLER_ROLE` stay with the Marketplace (`community-deploy-lib.ts:1040-1042`); `HousingManager` needs no new role to call `fulfillFromProduct` (Marketplace function is unrestricted but keyed on `msg.sender`). Governance still holds `setDisputeReceiver`/`finalizeDispute`/`cancelDispute` (`restricted`).

## Tasks (strict TDD)

- [x] T1 (S1) RED: permissionless settle test; wrong-window and wrong-status tests; PAY path routes via RevenueRouter. Edit `test/MarketplaceDisputes.t.sol` (`test_SettleAfterDisputeWindow` :393 currently uses the seller). Route: inline. Risk: item 1/3.
- [x] T2 (S2) RED then GREEN: `fulfillFromProduct` + `HousingManager.checkOut` hook; housing end-to-end in `test/MarketplaceHousing.t.sol` (`test_SettlementAfterCheckout` :368 currently settles after the seller marks fulfilled). Route: inline. Risk: item 1/3.
- [x] T3 (S3) RED then GREEN: `cancelDispute` + `onDisputeCancelled`; update `test/CommerceDisputesJury.t.sol` helper contracts that implement `IDisputeReceiver` (grep implementers, they must add the new function). Route: inline. Risk: item 1/3 (interface change).
- [~] T4 (S4) wiring: wizard step, Bootstrap/verification check, Foundry wiring test in `test/DeploymentRoleWiring.t.sol`/`test/BootstrapCoordinator.t.sol`, unit test in `apps/web/tests/unit/hooks/use-deploy-wizard-execution.test.tsx` fixtures. Route: inline. Risk: item 5/2 (deploy flow).
- [~] T5 ABI regeneration (`pnpm hh:compile`, `copy-web-deploy-artifacts`, `copy-web-abis`, `copy-ponder-abis`) and compile-level consumer fixes. Route: inline.
- Commit slices: slice 1 = T1+T2+T3 contracts (high risk, own commit), slice 2 = T4+T5.

## Edit surfaces (C1-exclusive)

`contracts/modules/Marketplace.sol`, `contracts/modules/CommerceDisputes.sol` (only `cancelDispute` + interface), `contracts/modules/interfaces/IDisputeReceiver.sol`, `contracts/modules/HousingManager.sol` (ONLY the `checkOut` hook; I08 owns the rest later), test files named above, `apps/web/lib/deploy/factory-step-executor.ts` (+ its test), `contracts/core/BootstrapCoordinator.sol` if the default is changed, generated ABIs.

## Checks

```
forge test --match-path "test/Marketplace*.t.sol"
forge test --match-path "test/CommerceDisputes*.t.sol"
pnpm forge:test
pnpm forge:cov
pnpm cov:gate
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
```

## Interface seams other areas depend on

- Wizard executor wiring (A3/A4, I24/SHI-327): `setDisputeReceiver(marketplace)` is mandatory; the optional arbitrator step and any pause roles come from I35/I25 and must reuse the same configure phase. `setJuryConfig` is never added by any wizard step.
- `IDisputeReceiver` now has two callbacks (`onDisputeResolved`, `onDisputeCancelled`); I35 must keep both when it rewrites CommerceDisputes.
- ABIs for the indexer/Manager (A4): new `Marketplace.fulfillFromProduct`, `IDisputeReceiver.onDisputeCancelled`; `OrderFulfilled` is now also emitted from the housing checkout path (same event). The indexer has no handler for `Marketplace:OrderCancelled` (observed in Engram; fixed separately per the issue map I17 note) - not in this issue.
- I08 (SHI-296) builds on `HousingManager.checkOut` already notifying the Marketplace.

## Open questions

- Q1 After `cancelDispute`, reset the dispute window? Default: yes, `fulfilledAt = block.timestamp` (buyer keeps one more chance; governance cancelled the dispute, it did not rule).
- Q2 What if an order is never fulfilled (operator disappears, guest never checks out)? Not an owner decision and not a blocker for this issue. Default: out of scope, recorded as a follow-up risk (candidate fix: a time-boxed governance-restricted `refundEscrowed` or a permissionless refund after a deadline per-offer policy, to be considered in I35's refund policy).

## Risk

Risk: item 1/3 (money paths, interface/ABI) plus item 5 (deploy wiring). Independent verifier required for slice 1; separate-session completeness audit before PR.

## Log

- L1 (2026-12-14) Owner request, verbatim from the parent session: "Write the ODD feature documents ... SHI-290 (I04 order settlement and dispute wiring) ... interface seams other areas depend on (RevenueRouter payout call, the wizard executor wiring `setDisputeReceiver`/arbitrator/pause roles, ABIs that the indexer/Manager need)". Triage I04: "Permissionless `settleOrder` AND a way to fulfil (`markOrderFulfilled` is seller-only too; housing `checkOut` must drive it), `cancelDispute` restores a settleable state, wizard/Bootstrap/hardhat lib call `setDisputeReceiver` and the optional arbitrator step of I35 (no `setJuryConfig`...)".
- L2 (2026-12-14) Grounding: read `Marketplace.sol`, `CommerceDisputes.sol`, `HousingManager.sol`, `IModuleProduct.sol`, `IDisputeReceiver.sol`, deploy lib wiring. Verified: items cited above. Inferred: the wizard executor has no receiver step (grep found no `setDisputeReceiver` in `apps/web/lib/deploy/factory-step-executor.ts`); re-grep at implementation time.
- L3 Spec-only document; no code changed. Mirror: Engram topic `odd/shi-290-order-settlement-dispute-wiring/tasks`.
- L4 (2026-12-14, implementation) Slice 1 (T1+T2+T3) commit "fix(contracts): settle orders permissionlessly and wire fulfilment and dispute cancel". RED: `forge test --match-path test/MarketplaceDisputes.t.sol` did not compile ("Member fulfillFromProduct not found"); GREEN after implementation; the change surfaced `test_SettlementAfterCheckout` failing `InvalidStatus(2,1)` (check-out now fulfils the order, so the operator's manual mark reverts): the test now asserts FULFILLED right after check-out and settles from a stranger. Full `forge test`: 675 passed, 0 failed.
- L5 Decisions: Q1 default applied (fresh window on cancel). `HousingManager.checkOut` calls `fulfillFromProduct` inside `try/catch` so an order the operator already fulfilled (or cancelled) never blocks the guest's check-out (test `test_CheckOutStillWorksWhenOperatorAlreadyFulfilled`). `OrderDisputeCancelled(orderId, disputeId)` event added to the Marketplace. Q2 (never-fulfilled escrow) remains out of scope, see SHI-295 refund policy.
- L6 Deviation (DEPLOY WIRING RULE): T4 (wizard executor step, Bootstrap `assertDisputeWiring`, wizard unit test) and T5 (ABIs) are not done in this session; they are the freeze items below. `scripts/hardhat/community-deploy-lib.ts:1074` already wires the receiver.

## Integration wiring needed at freeze

- Wizard configure phase (`apps/web/lib/deploy/factory-step-executor.ts`) must call `commerceDisputes.setDisputeReceiver(marketplace)` in the same phase as `marketplace.setCommunityActive/setCommunityToken`; never add `setJuryConfig`. Optional `bootstrap/verification` check `commerceDisputes.disputeReceiver() == marketplace`.
- `cancelDispute` now REQUIRES a receiver (`NoReceiver` otherwise) and the receiver must implement `onDisputeCancelled`.
- ABIs: `Marketplace` (+`fulfillFromProduct`, +`onDisputeCancelled`, +event `OrderDisputeCancelled`; `settleOrder` no longer seller-gated), `IDisputeReceiver`, `CommerceDisputes` (behaviour), `HousingManager` (checkOut external call). Indexer: add a handler/table update for `Marketplace:OrderDisputeCancelled` (order back to FULFILLED) and note `OrderFulfilled` is also emitted from the housing check-out path. No new roles.
