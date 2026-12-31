# SHI-186 Community token backing mode chosen at deploy

> Superseded (2026-12-16): the core has no CommunityToken and no backing modes; the community token is the optional CommunityTokenAddon, an unbacked token paid only when a WORK SBT is issued, see odd/tasks/shi-330-community-token-addon.md

Branch imp/SHI-186/community-token-backing-mode. Runner: forge test. Delivery: ask-on-risk.

## Specs
- S1 Immutable `backingMode` (Unbacked | SingleAsset); constructor asset `address(0)` = Unbacked (no constructor/factory signature change).
- S2 Unbacked: `mint`, `redeem`, treasury deposit/withdraw, emergency withdrawals revert `NotBacked`; `mintTo` issues freely; ratio views return 0.
- S3 SingleAsset: `mintTo` requires a 1:1 deposit from the minter (answers open question 1: rewards in backed communities are funded by the minter/treasury).
- S4 EconomicLayerFactory accepts `treasuryStableToken == address(0)` (only consumer of that argument).
- S5 Docs EN/ES, SECURITY_AUDIT D-1 superseded.

## Tasks
- T1 (S1-S4) contract + tests (47 CommunityToken tests). Inline. Done.
- T2 (S5) docs/ABIs. Done.
- Wizard/bootstrap (coordinator): add a "backing" option; pass `treasuryStableToken = 0x0` for Unbacked. Marketplace/indexer assume nothing about backing (only the token address). Clean redeploy, no migration (open question 3).
- Deferred: decimals check (token 18 vs USDC 6, 1:1 raw units) to be filed as a separate Bug if confirmed.

## Log
- L1 2026-12-12 Source: Linear SHI-186.
- L2 Risk: item 2/3 (token issuance semantics, `mintTo` now needs a deposit when backed).
