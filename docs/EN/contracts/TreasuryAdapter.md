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

`capBps == 0` means **no per-transaction limit** on the Safe path (`isSafeTxAllowed`). The window limit lives in the guard (`TREASURY_WINDOW_BPS`, per-token `TREASURY_WINDOW_ABS`, default off). The legacy `validateSpend` keeps returning `CAP_NOT_SET` when `capBps == 0` (the TreasuryAdapter cleanup of SHI-294 revisits it).

### Hardening of `setCallAllowed`

Forbidden targets: the Safe, the guard, the adapter, the AccessManager, the Timelock and the ParamController. Forbidden selectors on this path: `transfer`, `transferFrom`, `approve`, `increaseAllowance` (they have dedicated shapes). Every registered target is trusted with the funds it can pull from the Safe.

## `isSafeTxAllowed(to, value, data, operation) -> (ok, reason)`

Allows exactly:

1. `ERC20.transfer(recipient, amount)` on an allowed token to an allowed destination (cap checked only when `capBps > 0`);
2. `ERC20.approve(spender, amount)` on an allowed token, spender = vault adapter or registered target (cap checked only when `capBps > 0`);
3. `RevenueRouter.withdrawTreasury(token, amount, to)` registered through `setCallAllowed`, only with `to == Safe`;
4. any other `(target, selector)` registered through `setCallAllowed` (value 0, Call).

Everything else is rejected with a reason: `TREASURY_NOT_SET`, `VALUE_NOT_ZERO`, `OP_NOT_CALL`, `BAD_CALLDATA`, `TOKEN_NOT_ALLOWED`, `DEST_NOT_ALLOWED`, `ADAPTER_NOT_ALLOWED`, `AMOUNT_EXCEEDS_CAP`, `CALL_NOT_ALLOWED`, `ROUTER_TO_NOT_SAFE`. The Manager uses this view to simulate the exact decision the guard will take.

The community token is an allowed token and `CommunityToken.redeem(uint256)` is a registered call, so the Safe can redeem community tokens for USDC.

## Builders (all `view`)

- `buildSafeExecTx(to, value, data)`: `(safe, 0, execTransaction calldata)` with the pre-validated signature of the Timelock (`bytes32(owner) | 0 | 0x01`, zero gas parameters). No signature round: the Timelock is the single owner, threshold 1.
- `buildSafeExecTxFor(owner, to, value, data)`: same for an explicit owner (admin-managed phase).
- Legacy builders: `buildERC20TransferTx`, `buildSetRequestBountyTx`, `buildVaultDepositTx`, `buildVaultWithdrawTx`.

Builders revert with `TxValidationFailed(reason)`; a destination that is allowed in the same proposal is not yet allowed when the Manager builds the payload, so "allow destination + pay" proposals encode the Safe call directly (the guard reads the allowlist at execution time).
