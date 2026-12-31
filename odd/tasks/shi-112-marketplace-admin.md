# SHI-112 Marketplace admin

Objective: an admin configures the community Marketplace and inspects its orders with truthful readiness. Branch: feat/SHI-112/marketplace-admin (stacked on SHI-220). Runner: vitest.

## Specs
- S1: Show on-chain config (`communityActive`, `communityTokens`, `revenueRouter`, `commerceDisputes`) and what is still missing.
- S2: Forms for `setCommunityActive`, `setCommunityToken`, `setRevenueRouter`, `setCommerceDisputes` through ModuleCallForm with the `marketplace` allowlist target (direct when AccessManager grants, otherwise governance proposal).
- S3: List community orders and escrow/settled/refunded totals from the SHI-220 projection.
- S4: Community without the module shows a not-deployed state.

## Tasks
- T1 (S1) `marketplaceReadiness` helper + tests (RED first).
- T2 (S1-S4) admin panel, EN/ES strings, route `commerce/marketplace/admin`, link from the marketplace page.

## Log
- L1: Depends on the SHI-220 projection and routes; merge #120 first (or this PR carries those commits).
- Risk: item 2 (authority-gated setters; fail-closed via canCall; no app-side authority).
