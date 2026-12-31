# SHI-220 Marketplace for members

> Superseded (2026-12-16): the store has no third-party sellers; offers live in StoreCatalog, created by the admin or store-manager position holders, and order claims go through CommerceDisputes, see odd/tasks/usdc-direct-ration-model.md

Objective: sellers and buyers run the Marketplace flows from the Manager. Branch: feat/SHI-220/marketplace-member. Runner: vitest.

## Specs
- S1: Indexer projects offers and orders (`marketplace_offers`, `marketplace_orders`) with status transitions from OfferCreated/OfferUpdated/OrderCreated/OrderFulfilled/OrderDisputeOpened/OrderSettled/OrderRefunded; endpoints `/communities/:id/marketplace/offers` and `/orders?account=`.
- S2: Buyer browses offers, pays with community token (discounted) or stablecoin (approve then purchase).
- S3: Seller creates (GENERIC), pauses/resumes offers and marks orders fulfilled.
- S4: Buyer opens a dispute inside the 3-day window; anyone settles after it.
- S5: Orders show status, amount, dispute deadline and escrow/settled/refunded totals.

## Tasks
- T1 (S1) indexer schema, handlers, summary helper + test (RED first).
- T2 (S2-S5) pure helpers `lib/commerce/marketplace.ts` + tests (RED first).
- T3 (S2-S5) panel, hooks, EN/ES, routes `commerce` and `commerce/marketplace`; Commerce tab enabled.

## Log
- L1: The contract has no buyer "confirm" step: settlement is permissionless after the dispute window. The panel does not invent one.
- L2: OfferCreated carries no price; prices are read on-chain via `getOffer`.
- Risk: item 3 (Commerce tab now enabled; section tests updated); indexer is additive.
