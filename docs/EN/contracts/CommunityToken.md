# CommunityToken Contract

## Purpose & Role

`CommunityToken` is the community currency. It is **always backed 1:1** by one stablecoin (USDC on Base) and holds **only** that reserve: `USDC.balanceOf(token) >= totalSupply()`. There is no unbacked mode, no surplus and no treasury pot inside the token. It is the single payment token of the community storefront ([Marketplace](Marketplace.md)) and the token the [RevenueRouter](RevenueRouter.md) distributes.

Because every unit is paid for by a deposit, the community token can never be minted "from nothing" as a reward for work or verification.

## Core Architecture

```solidity
contract CommunityToken is ERC20, AccessManaged, Pausable, ReentrancyGuard {
    IERC20  public immutable USDC;          // backing asset (name kept for ABI compatibility)
    uint256 public immutable communityId;
    uint256 public maxSupply;
    uint256 public constant MAX_REDEMPTION_FEE = 1000; // 10% cap, in bps
    address public treasury;                // receives the redemption fee (the community Safe)
    ParamController public paramController; // source of the redemption fee
}
```

- **Access control** is the OpenZeppelin `AccessManager` (`AccessManaged` + `restricted`), not `AccessControl`. There are no `TREASURY_ROLE` or `EMERGENCY_ROLE` on the token. The only token role is `COMMUNITY_TOKEN_MINTER_ROLE = 8`, used by `mintTo`.
- **Decimals** equal the backing token's decimals (`decimals()` mirrors `IERC20Metadata(USDC).decimals()`, read once in the constructor; it reverts if the asset does not answer). With USDC the token has 6 decimals. Mint and redeem are 1:1 in raw units.
- **Constructor** reverts on a zero backing asset, zero treasury, zero ParamController, zero manager, zero `communityId` or zero `maxSupply`.

## Key Functions & Logic

### Minting

| Function | Who | Behavior |
| --- | --- | --- |
| `mint(usdcAmount)` | anyone, `whenNotPaused` | Pulls `usdcAmount` of the backing asset and mints the same raw amount. Reverts above `maxSupply`. If a fee-on-transfer asset delivers less, only the amount actually received is minted. |
| `mintTo(to, amount)` | `restricted` (minter role), `whenNotPaused` | Mints to `to`, but the **caller must fund it** with a 1:1 deposit of the backing asset (`transferFrom(msg.sender)`; reverts `InsufficientUSDCBalance` if the deposit is short). The reserve is never diluted. |

Outsiders buy offers through `Marketplace.purchaseWithBacking`, which mints and pays in one call through the public `mint` (no minter role needed).

### Redemption

`redeem(tokenAmount)` (`whenNotPaused`): burns the tokens and pays `tokenAmount - fee` USDC to the caller; the fee goes to `treasury`.

- `fee = tokenAmount * feeBps / 10000`, where `feeBps` is read from ParamController (`FEE_ON_WITHDRAW`, per community) and capped at `MAX_REDEMPTION_FEE` (10%). There is no `redemptionFeeBps` storage and no `setRedemptionFee` on the token; the fee changes through ParamController.
- `treasury` must be the community Safe. An EOA is accepted only as a labeled staging interim. When the Safe redeems the community tokens it received from the router, the fee lands back at `treasury` (itself), so it is a no-op for the Safe.
- Redemption is immediate (no delay, no minimum). It reverts `InsufficientUSDCBalance` only if the reserve were short, which the 1:1 rule prevents.

### Views

- `getBackingRatio()`: `USDC balance * 10000 / totalSupply` in bps (10000 when supply is 0). With the reserve-only model it stays at 10000.
- `calculateRedemption(tokenAmount)`: `(grossUsdc, fee, netUsdc)`.
- `getEffectiveRedemptionFee()`: the current fee in bps after the 10% cap.

### Governance setters (all `restricted`)

`setTreasury(address)`, `setParamController(address)`, `setMaxSupply(uint256)` (cannot go below the current supply), `pause()` and `unpause()`.

Events: `TokensMinted`, `TokensRedeemed`, `TreasuryUpdated`, `MaxSupplyUpdated`, and OpenZeppelin `Paused`/`Unpaused` (`RedemptionFeeUpdated` is declared but no function emits it).

## Pause semantics

`pause()` stops **`mint`, `redeem` and `mintTo` only**. Transfers (`transfer`, `transferFrom`) stay enabled on purpose: a transfer freeze would also freeze the RevenueRouter payouts that workers and investors claim in this token. Previous versions of this doc said that pause halts all operations and transfers; that is not what the contract does.

Pausing the token does not pause the other fund-handling modules; each has its own switch (RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, InvestmentCohortManager, CohortRegistry, WorkOffers). `pause()`/`unpause()` are `restricted`: with no explicit role mapping they fall back to the AccessManager default `ADMIN_ROLE` (the deployer in Admin-managed mode, the community Timelock in Governance-managed mode).

## Integration Points

- **Marketplace:** the only payment token; `purchase` pays in community tokens and `purchaseWithBacking` mints from USDC and pays atomically.
- **RevenueRouter:** every sale is routed in this token (`routeRevenue(token, amount, projectId)`). Workers and investors claim in community tokens and can redeem them 1:1 (minus the fee) into USDC.
- **Treasury Safe:** the Safe turns community tokens into USDC with `redeem`. `TreasuryAdapter.buildCommunityTokenRedeemTx` builds that call; the token is an allowed token and `redeem` is the only call the adapter lets the Safe make on it. See [TreasuryAdapter](TreasuryAdapter.md) and the [Safe Treasury guide](../guides/Safe-Treasury.md).
- **Off-ramp:** turning USDC into real-world spending is external to the contracts (proposal, TreasuryAdapter validation, Safe execution, transfer to an off-ramp account). Custody, KYC and terms depend on the provider and need legal review; no provider is recommended and no contract code covers it.

## Economic Model

- **1:1 backing, no yield.** The reserve is not invested and earns nothing; there are no multi-asset baskets, oracles or algorithmic stabilization.
- **Fees:** minting and transfers carry no protocol fee (gas only); redemption carries the ParamController fee (0-10%) paid to the treasury.
- **Supply cap:** `maxSupply` bounds issuance. The factory sets it to `1_000_000 * 10**decimals` of the backing token at deployment.
- **Reserve invariant:** `USDC.balanceOf(token) >= totalSupply()` at all times, checked by a Foundry invariant test (`test/CommunityTokenInvariant.t.sol`). Direct USDC transfers to the token only increase the balance and are not accounted anywhere (there is no function to withdraw them).

## Implementation Status

Implemented: always-backed mint/redeem, decimals parity, fee to the treasury, supply cap, pause on mint/redeem/mintTo, funded `mintTo`, reserve invariant test.

Removed (no longer in the ABI): the Unbacked mode and `backingMode()`, `depositToTreasury`, `withdrawFromTreasury`, the two-step emergency withdrawal, `getAvailableTreasuryBalance`, `isEmergencyWithdrawalReady` and the token-level `TREASURY_ROLE`/`EMERGENCY_ROLE`.

Not part of the token: yield generation, multi-asset backing, cross-chain bridging, token-holder voting (`ERC20Votes`). Governance voting power comes from the membership token, not from the community token.
