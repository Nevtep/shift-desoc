# SHI-114 Commerce disputes admin

> Superseded (2026-12-14): CommerceDisputes has no community jury; a buyer claims an order and an unsettled claim can go to an optional external ERC-792 arbitrator, see odd/tasks/shi-295-commerce-arbitration-hook.md

Objective: admins and jurors see commerce disputes, run the jury path and finalize or cancel. Branch: feat/SHI-114/commerce-disputes (stacked on SHI-220). Runner: vitest.

## Specs
- S1: Indexer projects CommerceDisputes (`commerce_disputes`): opened, jurors assigned, votes, resolved, cancelled; endpoint `/communities/:id/disputes` with summary.
- S2: Panel lists disputes with type, status, outcome and jury votes; states that commerce disputes are separate from work verification.
- S3: Permissionless jury steps: `requestJury`, `drawJury`, and `castVote` for assigned jurors.
- S4: `finalizeDispute` (1 refund buyer, 2 pay seller) and `cancelDispute` through ModuleCallForm with the `commerceDisputes` allowlist target (direct when granted, otherwise proposal).

## Tasks
- T1 (S1) indexer schema, handlers, helpers + test (RED first).
- T2 (S2-S4) web helpers + tests (RED first), panel, EN/ES, route `commerce/disputes`.

## Log
- L1: Contract after SHI-51: a jury that is still voting decides; admin finalize is only the fallback after its deadline.
- Risk: item 2 (finalize/cancel are AccessManager-restricted, fail-closed); indexer additive.
