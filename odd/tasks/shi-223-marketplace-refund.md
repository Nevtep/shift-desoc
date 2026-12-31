# SHI-223 (2/3) Marketplace refund path

> Superseded (2026-12-14): there is no seller-only refund flow; settleOrder is permissionless and refunds come from CommerceDisputes claims or cancelFromProduct, see odd/tasks/shi-290-order-settlement-dispute-wiring.md and odd/tasks/usdc-direct-ration-model.md

Objective: make the real refund and settlement rules visible and correct in the Manager and the docs. Branch: feat/SHI-223/marketplace-refund. Runner: vitest.

## Specs
- S1: `settleOrder` is seller-only; the Manager only offers "settle" to the seller (previously offered to anyone, which would revert `OnlySeller`).
- S2: Buyer sees how a refund happens (dispute inside the 3-day window, outcome REFUND_BUYER); disputed and refunded orders are labelled.
- S3: `docs/EN/contracts/Marketplace.md` documents settlement, the dispute-only refund path and the absence of a pre-fulfilment cancel.

## Tasks
- T1 (S1) `orderActions` seller-only settle + test.
- T2 (S2) panel notices, EN/ES.
- T3 (S3) docs.

## Log
- L1: Correction of SHI-220: its ODD doc/PR said anyone settles; the contract reverts `OnlySeller`. Fixed here.
- L2: The test change and the code change were made together, so a separate RED run was not observed for T1.
- Risk: none (UI/docs); behaviour change is removing an action that always reverted for non-sellers.
