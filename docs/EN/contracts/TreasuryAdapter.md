# TreasuryAdapter

## Purpose

`TreasuryAdapter` is the **static policy source** of a community treasury and the builder of Safe-ready payloads. It never custodies funds and never executes a transfer: the community treasury is a **Safe v1.5.0 (SafeL2)** owned by the community Timelock, and `TreasuryPolicyGuard` enforces the policy at execution time by reading this contract.

See [Safe-Treasury guide](../guides/Safe-Treasury.md) for the full model (provisioning, guard, handoff, emergency controls).

> Independent audit required before any mainnet deployment (guard, adapter changes and `SafeHandoffHelper`). Base Sepolia only until then.

## Policy it holds

| Policy | Setter (AccessManager `restricted`, Timelock in governance mode) | Read |
| --- | --- | --- |
| Allowed tokens (max 16, enumerable) | `setTokenAllowed(token, allowed)` | `tokenAllowed`, `allowedTokens()` |
| Allowed destinations (ERC-20 `transfer` recipients) | `setDestinationAllowed(target, allowed)` | `destinationAllowed` |
| Vault adapters (valid `approve` spenders) | `setVaultAdapterAllowed(adapter, allowed)` | `vaultAdapterAllowed` |
| Registered calls `(target, selector)` | `setCallAllowed(target, selector, allowed)` | `callAllowed` |
| Per-transaction cap, bps of the Safe balance | `setCapBps(token, bps)` | `capBps`, `maxSpendPerTx` |
| Policy guard (set once) | `setGuard(guard)` | `guard()`, event `GuardSet` |

Every setter emits `PolicyUpdated(communityId, kind, target, value)`; `setCallAllowed` uses `kind = "CALL"` and `value = (uint32(selector) << 1) | allowed`.

### Limits are optional and OFF by default

`capBps == 0` means **no per-transaction limit** on the Safe path (`isSafeTxAllowed`). The window limit lives in the guard (`TREASURY_WINDOW_BPS`, per-token `TREASURY_WINDOW_ABS`, default off). `validateSpend` follows the same rule: `capBps == 0` means no per-transaction cap and the call is not rejected for it (`CAP_NOT_SET` stays in the ABI but is never returned).

`capBps` is **advisory**: it limits a single transaction to a share of the Safe balance, it is off by default, and nothing forces a Safe to use the adapter's builders. The contract does **not** implement a "1 spend per week / 10% of the treasury" rule; that claim was removed. Investor protection comes from rounds held in escrow and released in tranches as milestones are met, judged by a jury when investors object (see [InvestmentCohortManager](InvestmentCohortManager.md)), not from a treasury spending cap.

### Hardening of `setCallAllowed`

Forbidden targets: the zero address, the Safe, the guard, the adapter, the AccessManager, the Timelock, the ParamController, the CommunityRegistry, the Governor and the guard's handoff helper. Forbidden selectors on this path: `transfer`, `transferFrom`, `approve`, `increaseAllowance` (they have dedicated shapes). An allowed token (including the community token) can only be registered for `redeem`. Every registered target is trusted with the funds it can pull from the Safe.

## `isSafeTxAllowed(to, value, data, operation) -> (ok, reason)`

Allows exactly:

1. `ERC20.transfer(recipient, amount)` on an allowed token to an allowed destination (cap checked only when `capBps > 0`);
2. `ERC20.approve(spender, amount)` on an allowed token, spender = vault adapter or registered target (cap checked only when `capBps > 0`);
3. `RevenueRouter.withdrawTreasury(token, amount, to)` registered through `setCallAllowed`, only with `to == Safe`;
4. any other `(target, selector)` registered through `setCallAllowed` (value 0, Call).

Everything else is rejected with a reason: `TREASURY_NOT_SET`, `VALUE_NOT_ZERO`, `OP_NOT_CALL`, `BAD_CALLDATA`, `TOKEN_NOT_ALLOWED`, `DEST_NOT_ALLOWED`, `ADAPTER_NOT_ALLOWED`, `AMOUNT_EXCEEDS_CAP`, `CALL_NOT_ALLOWED`, `ROUTER_TO_NOT_SAFE`. The Manager uses this view to simulate the exact decision the guard will take.

The community token is an allowed token and `CommunityToken.redeem(uint256)` is a registered call, so the Safe can redeem community tokens for USDC. `isSafeTxAllowed` is the static policy only; the pause of the adapter does not change its answer (the guard has its own pause).

### Funding a work offer

The deploy registers `WorkOffers.publish` as an allowed call. The Safe funds an offer with two transactions: `approve(workOffers, amount)` on an allowed token, then `publish`. With a window limit on, the guard counts the approval and the transfer, so the offer uses **twice its amount** of the limit. The per-transaction cap checks each transaction on its own. Refunds return to the Safe and do not give back any of the limit. See [WorkOffers](WorkOffers.md).

## Builders (all `view`)

- `buildSafeExecTx(to, value, data)`: `(safe, 0, execTransaction calldata)` with the pre-validated signature of the Timelock (`bytes32(owner) | 0 | 0x01`, zero gas parameters). No signature round: the Timelock is the single owner, threshold 1.
- `buildSafeExecTxFor(owner, to, value, data)`: same for an explicit owner (admin-managed phase).
- `buildCommunityTokenRedeemTx(tokenAmount)`: calldata for `CommunityToken.redeem(tokenAmount)` executed by the Safe (the community token must be an allowed token).
- `buildRouterTreasuryWithdrawTx(router, token, amount)`: calldata for `RevenueRouter.withdrawTreasury(token, amount, safe)`; the receiver is fixed to the Safe, the router must be an allowed destination.
- Payload builders that validate against `validateSpend`: `buildERC20TransferTx`, `buildVaultDepositTx`, and `buildVaultWithdrawTx`.

Builders revert with `TxValidationFailed(reason)`; a destination that is allowed in the same proposal is not yet allowed when the Manager builds the payload, so "allow destination + pay" proposals encode the Safe call directly (the guard reads the allowlist at execution time).

## Pause (SHI-284)

`pause()`/`unpause()` are `restricted` (ADMIN by default). While paused, `validateSpend` returns `(false, "PAUSED")` and `buildERC20TransferTx`, `buildVaultDepositTx` and `buildVaultWithdrawTx` revert. The adapter holds and moves no funds, so **pausing it only stops payload generation through those builders; it does not stop a Safe from executing a transaction that was built earlier.** The brake for the Safe itself is the guard's guardian pause (see the [Treasury Emergency Runbook](../guides/Treasury-Emergency-Runbook.md)).

## Off-ramp

Turning treasury USDC into real-world spending is external to the contracts: a proposal, validation by the adapter and the guard, execution by the Safe, and a USDC transfer to the operator's off-ramp account. Custody, KYC and terms vary by provider and need legal review; no provider is recommended and there is no on-chain code for it.

## Events

`PolicyUpdated(communityId, kind, target, value)` and `GuardSet(communityId, guard)`, plus OpenZeppelin `Paused`/`Unpaused`. The former `TxBuilt` event was removed (it was never emitted).
