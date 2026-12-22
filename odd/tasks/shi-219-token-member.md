# SHI-219 CommunityToken as a member

> Superseded (2026-12-16): there is no backed CommunityToken to mint or redeem; the optional CommunityTokenAddon is unbacked and pays only when a WORK SBT is issued, see odd/tasks/shi-330-community-token-addon.md

Objective: members mint and redeem the community token from the Manager with previews. Branch: feat/SHI-219/token-member. Runner: vitest.

## Specs
- S1: Member sees own balance; mint (1:1 with the backing asset, approve first when allowance is short) with preview and max-supply warning.
- S2: Redeem with preview (gross / fee / net, fee in bps from `getEffectiveRedemptionFee`).
- S3: Unbacked or paused tokens show a note and no mint/redeem actions; redeem blocked on insufficient balance.
- S4: `mint`/`redeem` are unrestricted on-chain, so calls go straight through the wallet (no AccessManager check).

## Tasks
- T1 (S1-S3) pure helpers `lib/economy/token-member.ts` + unit tests (RED observed first).
- T2 (S1-S4) `TokenMemberPanel`, EN/ES strings, mounted on `economy/token`.

## Log
- L1: Web-only; reuses `useCommunityTokenState`. Tests: economy/admin/components 149 passed.
- Risk: none (additive UI; contracts and indexer untouched).
