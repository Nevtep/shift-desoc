# SHI-111 CommunityToken admin

> Superseded (2026-12-16): the core has no CommunityToken; the community token is the optional CommunityTokenAddon, an unbacked token paid only when a WORK SBT is issued, see odd/tasks/shi-330-community-token-addon.md

Objective: Manager route `/communities/:id/economy/token` with token state, indexed summary/events and admin forms. Branch: feat/SHI-111/community-token. Runner: vitest.

## Specs
- S1: Index all CommunityToken events (`community_token_events`) and expose `/communities/:id/token` with a summary.
- S2: Show backing mode, supply, max supply, paused and treasury read on-chain.
- S3: Admin forms pause, unpause, mintTo, setTreasury, setMaxSupply via ModuleCallForm (direct when authorized, else calldata for a manual proposal since CommunityToken is not in the proposal allowlist).
- S4: Backed-only actions (withdrawFromTreasury) are hidden when the token is Unbacked.

## Tasks
- T1 (S1) indexer handlers, schema, module key, factory contract, integration test.
- T2 (S2,S4) web helpers (`backingModeLabel`, `isBackedOnly`, `previewRedemption`) + unit tests.
- T3 (S2,S3,S4) panel, hooks, i18n EN/ES, route; `ModuleCallForm` `targetId` optional.

## Log
- L1: Implemented inline; tests: indexer integration, web unit (140 passed in economy/admin/components).
- Risk: item 2 (admin forms rely on AccessManager canCall, fail-closed); item 3 (additive optional prop on ModuleCallForm).
