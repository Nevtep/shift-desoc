# SHI-109 RevenueRouter admin
Branch feat/SHI-109/revenue-router.

## Specs
- S1 Indexer projects `RevenueRouter` RevenueDistributed/TreasuryAllocated/PositionsAllocated/CohortsAllocated/SpilloverAllocated into `revenue_events`, TokenSupportUpdated into `revenue_tokens`, CommunityTreasuryUpdated into `revenue_config`; `/communities/:id/revenue` returns treasury, tokens, per-token totals and recent events.
- S2 `/communities/[id]/economy/revenue` shows treasury, supported tokens, totals and events, and offers setSupportedToken / setCommunityTreasury / routeRevenue through `ModuleCallForm` (direct only on immediate canCall, else governance prefill).
- S3 SBT holders preview (`getClaimable*`) and claim (`claimPosition`/`claimInvestment`, unrestricted on-chain, no AccessManager check). Pull model: no push distribution.

## Tasks
- T1 (S1) summarizeRevenue + handlers + endpoint (RED observed, GREEN). T2 (S2,S3) panel, `unrestricted` ModuleCallForm mode.

## Log
- L1 Source Linear SHI-109. `routeRevenue` needs an ERC20 allowance first; stated in the form help.
- L2 Risk: item 3 (ModuleCallForm gains opt-in `unrestricted`), treasury path touched read-only + admin calls through existing authority.
