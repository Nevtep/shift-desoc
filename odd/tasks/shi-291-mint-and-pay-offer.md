# SHI-291 Mint and pay an offer in one transaction (I02)

> Superseded (2026-12-16): there is no community token to mint; Marketplace.purchase takes USDC or another accepted currency directly, see odd/tasks/usdc-direct-ration-model.md

Linear: SHI-291 (Feature, Shift Protocol, `domain:contracts`, `workflow:needs-spec`). Delivery branch: `feat/SHI-291/mint-and-pay-offer` cut AFTER SHI-295 merges. Delivery strategy: `ask-on-risk`, work-unit commits, high-risk slice alone. Test runner: Foundry (`pnpm forge:test`); web `pnpm --filter @shift/web test:unit`; indexer `check:events`/`check:compat`.
Batch position: C1 step 5 of `I01 -> I03 -> I04 -> I35 -> I02 -> I08`. Depends on SHI-280 (backed token, decimals parity) and SHI-288 (single payment token). Sources: triage S2, S6; issue I02.

## Objective

An outsider who holds only USDC buys an offer with ONE approval and ONE call: the Marketplace pulls the exact USDC price, mints community tokens 1:1 into its own escrow, and creates the order. No generic `execute` anywhere (owner S6).

## Problem (verified)

- Today an outsider needs three transactions: approve USDC to the token, `CommunityToken.mint(usdc)` (:154), approve the Marketplace, `Marketplace.purchase` (:275). `CommunityToken.mint` is deliberately unrestricted and mints to `msg.sender` (:154-178).
- `mintTo` is restricted (:226) and would require giving the Marketplace the minter role (a new privilege): not needed if the Marketplace calls the public `mint` itself and escrows the tokens it receives. (Verified from code: `mint` has `onlyBacked whenNotPaused nonReentrant` and no `restricted`; after SHI-280 `onlyBacked` disappears.)

## Scope

In: one new external function on `Marketplace` plus a small internal refactor of `purchase`, tests, ABIs, compile-level web fixes.
Out of scope: Manager buy flow UX (A4, I16/SHI-319), EIP-2612 permit variant and EIP-5792 batching (client-side options; non-goals), investor deposit (I06), any change to `CommunityToken` (the public `mint` is reused as is).

## Non-goals

- No generic multicall/`execute` on the Marketplace or CommunityRegistry (owner S6: "No generic `execute` on CommunityRegistry. Use purpose-built atomic functions...").
- No new role, no minter role for the Marketplace. No unbacked path. No stablecoin other than the token's backing asset.

## Specs

- S1 (owner S2, verbatim) "Entry for outsiders: one function that mints and pays an offer atomically." and (parent decision) "outsiders enter with an atomic mint+pay function (one approval, one call)". Acceptance: `Marketplace.purchaseWithBacking(uint256 offerId, bytes params, uint256 maxBackingAmount) returns (uint256 orderId)` exists; a wallet that holds only USDC and has approved the Marketplace once for the price creates an order in one transaction; its USDC balance falls by exactly `price`, the Marketplace escrow of community tokens rises by exactly `price`, `CommunityToken.totalSupply` and the token's USDC balance both rise by `price`.
- S2 Price: `price` is computed with the same path as `purchase` (offer base price or the product module `quote`, SHI-288 S2); because decimals equal the backing token's decimals (SHI-280 S2) 1 backing unit = 1 token unit. If `price > maxBackingAmount` the call reverts `PriceAboveMax(price, maxBackingAmount)` (slippage guard for variable quotes such as housing dates).
- S3 Flow (checks-effects-interactions, `nonReentrant`): (1) validate offer active, community active, routing available (SHI-288 S3/S4); (2) pull `price` of `CommunityToken.USDC()` from `msg.sender` to the Marketplace with `safeTransferFrom`; (3) `forceApprove(communityToken, price)`; (4) call `communityToken.mint(price)` (mints to the Marketplace); require the returned amount `== price` (revert `MintShortfall` otherwise, covering fee-on-transfer backing assets); (5) run the same internal order creation as `purchase` with `buyer = msg.sender` (module `consume`, order record, `OrderCreated`); (6) reset the approval to 0. Emit `OrderBackingMinted(orderId, buyer, backingAmount)` (new event for the indexer).
- S4 No new privilege: the Marketplace uses only the public `mint`; deployment wiring grants nothing new. Acceptance: test runs with the Marketplace holding no token roles.
- S5 Failure propagation (atomicity): a paused token (`mint` reverts), `MaxSupplyExceeded`, insufficient allowance/balance, inactive offer, or a reverting product module leave no partial state (USDC and tokens unchanged, no order).
- S6 Reserve invariant preserved: after any `purchaseWithBacking`, `USDC.balanceOf(communityToken) >= totalSupply()` (extend SHI-280's invariant handler with this call).
- S7 Refund asymmetry is documented and tested: refunds, dispute outcomes and housing cancellations pay the buyer in COMMUNITY TOKENS (the escrow token), who may then redeem 1:1 minus the redemption fee. Acceptance: test that a buyer who entered with USDC and is refunded holds community tokens equal to the refunded amount and can `redeem` them.
- S8 Existing `purchase(offerId, params)` (community-token holders) is unchanged in behavior; both functions share one internal `_createOrder(offerId, buyer, price, params)` so I08/housing logic exists once.

## Tasks (strict TDD)

- [x] T1 RED tests in new `test/MarketplacePurchaseWithBacking.t.sol` (fixture from `test/MarketplaceRevenueRouter.t.sol`/`MarketplaceHousing.t.sol` with a 6-decimals USDC mock): S1 happy path with GENERIC and HOUSING offers, S2 slippage, S5 failures (paused, max supply, no allowance), S4 no-roles, S6 invariant handler update (`test/CommunityTokenInvariant.t.sol`), S7 refund then redeem. Route: inline. Risk: item 1/3.
- [x] T2 `Marketplace.sol`: `_createOrder` refactor + `purchaseWithBacking` + event; minimal `ICommunityTokenBacking` interface (`USDC()`, `mint(uint256)`). Route: inline. Own commit. Risk: item 1/3, high.
- [~] T3 ABI regeneration (`pnpm hh:compile`, `node scripts/copy-web-deploy-artifacts.js`, `node scripts/copy-web-abis.js`, `node scripts/copy-ponder-abis.js`), compile-level fixes only; indexer handler for `OrderBackingMinted` is optional and belongs to A4 (I17/SHI-320). Route: inline. Risk: item 3.

## Edit surfaces (C1-exclusive)

`contracts/modules/Marketplace.sol`, `test/MarketplacePurchaseWithBacking.t.sol` (new), `test/CommunityTokenInvariant.t.sol` (handler addition), generated ABIs.

## Checks

```
forge test --match-path "test/Marketplace*.t.sol"
forge test --match-path "test/CommunityTokenInvariant.t.sol"
pnpm forge:test
pnpm forge:cov
pnpm cov:gate
pnpm --filter @shift/web test:unit
pnpm --filter @shift/indexer run check:events
pnpm --filter @shift/indexer run check:compat
```

## Interface seams other areas depend on

- Manager (A4, I16/SHI-319): the member/outsider "Buy" flow reads `communityTokens()`, then `CommunityToken.USDC()`/`decimals()`; it needs a single approval of USDC to the MARKETPLACE (not to the token) and then `purchaseWithBacking(offerId, params, maxBackingAmount)`. Users who already hold community tokens approve the Marketplace for the token and call `purchase`.
- Indexer (A4, I17/SHI-320): new event `OrderBackingMinted(orderId, buyer, backingAmount)`; `OrderCreated` unchanged.
- A2 (I06/SHI-289 investor deposit) is independent: investor capital never enters the token (owner correction 2026-12-14; SHI-280 removes `depositToTreasury`), so it is independent of this path.
- Wizard/Bootstrap: no new wiring (S4).

## Open questions

- Q1 `maxBackingAmount` slippage argument vs exact price. Default: keep the argument (S2); a client passing the quoted price gets exact-price behavior.
- Q2 Permit (EIP-2612) single-signature variant for gasless approval. Default: out of scope, tracked as a possible follow-up; the requirement "one approval, one call" is met without it.

## Risk

Risk: item 1/3 (money path and ABI). Independent verifier required for T2; separate-session completeness audit before PR.

## Log

- L1 (2026-12-14) Owner request, verbatim from the parent session: "Write the ODD feature documents ... SHI-291 (I02 mint and pay an offer in one transaction) ... outsiders enter with an atomic mint+pay function (one approval, one call), governance holds every restricted function with no permanent god-admin". Triage: "I02 Mint and pay an offer in one transaction ... One USDC approval, one call mints and pays (S6, no generic execute). QA: a wallet with only USDC buys an offer in one tx."
- L2 (2026-12-14) Grounding: read `CommunityToken.sol:154-245`, `Marketplace.sol:275-316`. Design choice (Marketplace calls the public `mint` and escrows the tokens; no minter role) is mine, justified by the owner's "no extra privileges" direction; verify against SHI-280/288 final signatures before implementing.
- L3 (2026-12-14) Seam text aligned with the SHI-280 owner correction (no token treasury pot).
- L4 Spec-only document; no code changed. Mirror: Engram topic `odd/shi-291-mint-and-pay-offer/tasks`.
- L5 (2026-12-14, implementation) Commit "feat(contracts): mint and pay an offer in one transaction". RED: new `test/MarketplacePurchaseWithBacking.t.sol` did not compile (`purchaseWithBacking` not found); GREEN: 12 tests in that file pass; `test/CommunityTokenInvariant.t.sol` extended with a `buyWithBacking` handler action (18446 calls, 0 reverts, invariant holds); full `forge test`: 710 passed, 0 failed (46 suites).
- L6 Decisions: `purchase` and `purchaseWithBacking` share `_requirePurchasable` and `_createOrder`; errors `PriceAboveMax(price, max)` and `MintShortfall(expected, minted)`; the `ICommunityTokenBacking` interface is declared in `Marketplace.sol` (`USDC()`, `mint(uint256)`). The housing path is covered with a 6-decimals fixture (3 nights quoted 30e6). The approval to the token is reset to 0 after the mint. Q1/Q2 defaults kept (slippage argument, no permit).
- L7 Deviation: T3 (ABIs, web fixes) deferred to freeze per the DEPLOY WIRING RULE.

## Integration wiring needed at freeze

- `Marketplace` ABI: `purchaseWithBacking(uint256 offerId, bytes params, uint256 maxBackingAmount) returns (uint256)`, event `OrderBackingMinted(orderId, buyer, backingAmount)`, errors `PriceAboveMax`, `MintShortfall`. No new role, no constructor change, no deploy step.
- Manager buy flow: one USDC approval to the MARKETPLACE (not to the token), then `purchaseWithBacking(offerId, params, quotedPrice)`; token holders keep using `purchase`. Indexer: optional handler for `OrderBackingMinted` (A4).
