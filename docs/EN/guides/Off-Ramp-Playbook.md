# Off-Ramp Playbook

> Process description; not legal, tax or financial advice. Contract behavior is as of the deployed ABIs on 2026-12-14. Companion: [Batching Design Note](Batching-Design-Note.md).

## Purpose and scope

This playbook walks a community admin from a redemption of community tokens to local currency using only documented steps. Converting USDC into real-world spending happens **outside the Shift contracts**: the contracts get USDC to an account the operator controls at an off-ramp, and everything after that is between the operator and the provider.

In scope: how USDC leaves the community treasury through a governed, validated, Safe-executed transfer, and what to record. Out of scope: choosing, integrating or comparing off-ramp providers (this playbook names none), exchange rates, fees charged by providers, timing, and any legal, tax or accounting treatment.

> **Compliance:** Custody, KYC/AML and terms differ per provider and per country and need legal review before the community uses one; this playbook names no provider.

The Safe path depends on the Safe treasury work (SHI-244..248). Until a community's treasury is a Safe, a deployer-controlled EOA treasury may exist in staging only and must be labeled "staging only, not launchable"; the steps below describe the Safe path. See [Safe Treasury](Safe-Treasury.md) and the [Treasury Emergency Runbook](Treasury-Emergency-Runbook.md).

## Actors

| Actor | What they do here |
|---|---|
| Community admin or governance | Sets the treasury policy (allowed token, allowed destination) and authorizes the spend: a governance spend proposal in Governance-managed mode, an admin action in Admin-managed staging |
| Safe signers | Review the built payload and execute it from the Safe. In Governance-managed mode the community Timelock is the owner and executes after the proposal passes |
| Off-ramp operator account owner | Holds the account at the provider that receives the USDC and converts it under the provider's terms. Not a Shift role |
| Member | May redeem their own community tokens for USDC into their own wallet; what they do with it afterwards is their own business |

## Preconditions

1. The community token is backed 1:1 by USDC and is reserve-only: `USDC.balanceOf(token) >= totalSupply()`. It has no surplus to withdraw ([CommunityToken](../contracts/CommunityToken.md)).
2. The treasury is a Safe protected by `TreasuryPolicyGuard`. Funds sit in the Safe, never in a Shift contract.
3. USDC is an allowed token and the operator's off-ramp account is an allowed destination in `TreasuryAdapter` (`setTokenAllowed(usdc, true)`, `setDestinationAllowed(account, true)`, both restricted: governance or admin). Allowing a destination is itself a governed decision: review the address carefully.
4. The per-transaction cap is known: `TreasuryAdapter.maxSpendPerTx(token)` returns the cap in token units, or `0` when no per-transaction cap is configured. Spend limits are optional and OFF by default; a community that set none has none. The allow-lists always apply ([TreasuryAdapter](../contracts/TreasuryAdapter.md)).
5. The Safe holds enough USDC for the amount (see step 1 for how it gets there).

## Procedure

Each step names the surface and the evidence to keep.

1. **Get USDC into the Safe.** There are two sources, and they are different:
   - *Investor and sales funds.* Investor money is held in the round's escrow and released to the Safe in tranches (the first at close), in the investment currency, so it is already USDC when that is the investment currency. Sales are paid in community tokens and routed through the RevenueRouter; its treasury share accrues in community tokens. The Safe pulls that share with `RevenueRouter.withdrawTreasury(token, amount, safe)` (payload from `TreasuryAdapter.buildRouterTreasuryWithdrawTx`; the receiver is fixed to the Safe) and then redeems the community tokens through `CommunityToken.redeem(amount)` (payload from `TreasuryAdapter.buildCommunityTokenRedeemTx`). The redemption fee is paid to the token's `treasury`, which is the Safe, so it comes back to the Safe. Evidence: the Safe transaction hashes, `TreasuryWithdrawn`, `TokensRedeemed`.
   - *A member's own tokens.* A member redeems community tokens 1:1 for USDC (minus the redemption fee) into their own wallet with `CommunityToken.redeem`. This does not touch the community treasury, and this playbook does not promise that every member can cash out: the off-ramp from the member's wallet is the member's own business. Evidence: `TokensRedeemed`.
2. **Authorize the spend.** A governance spend proposal, executed through the Timelock and the Safe (SHI-248 is the Manager flow), authorizes sending a stated amount of USDC to the operator's off-ramp account. In Admin-managed staging this is an admin action instead. Evidence: proposal id and its execution transaction, or the admin transaction.
3. **Validate the payload.** `TreasuryAdapter.validateSpend(usdc, account, amount)` must return `ok` (token allowed, destination allowed, amount within the cap when one is set). `buildERC20TransferTx(usdc, account, amount)` returns the Safe-ready payload and reverts `TxValidationFailed(reason)` if the spend is not valid. `validateSpend` is advisory: nothing forces a Safe to use the builder, and the enforcement happens in the guard when the Safe executes. Evidence: the `ok` result and the payload.
4. **The Safe executes.** The Safe signers review the payload and execute it from the Safe (`execTransaction`). The adapter never executes anything. The guard re-checks the transaction (`TreasuryAdapter.isSafeTxAllowed`) and the optional limits at execution time. Evidence: the Safe transaction hash and the ERC-20 `Transfer` event.
5. **USDC arrives at the operator's account.** The operator confirms the deposit at the provider (same network and token as sent). Evidence: the operator's confirmation and the provider reference, kept off-chain.
6. **The operator converts to local currency** under the provider's own terms. This step is entirely outside Shift. Evidence: the provider's statement, kept off-chain.
7. **Record the conversion** in the community's records (see "Evidence to record").

## What can go wrong

| Situation | Where you see it | What to do |
|---|---|---|
| The destination is not allowed | `validateSpend` returns `DEST_NOT_ALLOWED`; `buildERC20TransferTx` reverts `TxValidationFailed`; at execution the guard rejects (`PolicyRejected`) | Governance or admin calls `setDestinationAllowed` first, after reviewing the address |
| The token is not allowed | `TOKEN_NOT_ALLOWED` | Allow USDC with `setTokenAllowed` |
| The amount exceeds a configured per-transaction cap | `AMOUNT_EXCEEDS_CAP` (the cap is `capBps` of the Safe balance; it is advisory validation plus a guard check when set) | Split the spend or ask governance to change the cap; a cap of 0 means no per-transaction cap |
| An optional window limit is on and exhausted | The guard reverts `WindowCapExceeded` or `CapExceeded` | Wait for the window or ask governance to change the limit |
| The treasury is paused | `validateSpend` returns `PAUSED`; the guard reverts `Paused` | See the [Treasury Emergency Runbook](Treasury-Emergency-Runbook.md); governance can unpause |
| The Safe threshold is not met | The Safe transaction is not executed (not enough signatures) | Collect the missing signatures; in Governance-managed mode the Timelock is the owner with threshold 1 |
| The spend proposal is not executed | The proposal is not queued or executed yet | Follow the proposal until it executes; it can be cancelled in the Timelock |
| The provider rejects or holds the deposit | Outside Shift: the provider's own message | Contact the provider; the on-chain transfer is final. Do not assume a provider accepts every deposit |
| Wrong network or wrong token | The provider does not show the deposit | Check network, token and address before sending; a transfer to a wrong address cannot be reversed by the contracts |

## Evidence to record per conversion

- Transaction hashes: the redemption (if any), the proposal or admin action, the Safe transaction, and the transfer.
- The Safe transaction hash, the amount (token units and decimal amount), and the date.
- The allowed-destination entry in force (`PolicyUpdated` event with `DEST`) and who authorized it.
- The provider reference and the local-currency result, kept off-chain with the community's records. Do not publish personal or account data on-chain or in public repositories.

## Notes on honesty

- This playbook gives no yield, exchange-rate or timing information, and makes no statement that any provider is safe, compliant or available in your country.
- `TreasuryAdapter` is a policy validator and a builder of Safe-ready payloads. It is not a wallet and does not execute spends.
- Treasury spend limits are an optional, community-set policy, not a built-in weekly or percentage rule.
