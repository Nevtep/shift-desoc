# Safe Treasury

The community treasury is a **Safe v1.5.0 (SafeL2)**. The community Timelock is its only owner (threshold 1) once governance is in charge. Funds never sit in a Shift contract: `TreasuryAdapter` holds the policy, `TreasuryPolicyGuard` enforces it at execution time, and `SafeHandoffHelper` performs the ownership handoff.

> **Independent audit required before any mainnet deployment** (TreasuryPolicyGuard, TreasuryAdapter changes, SafeHandoffHelper). Base Sepolia only until then; the deploy flow refuses chain 8453.

> **Spend limits are optional and OFF by default.** A community that sets no limit has none; the allow-lists (tokens, destinations, registered calls) always apply.

## Pieces

| Piece | Role |
| --- | --- |
| Safe v1.5.0 SafeL2 (canonical, public constants in `config/safe-deployments.json`, codehash-verified) | Holds the funds |
| `TreasuryAdapter` | Static policy and Safe-ready payload builders ([reference](../contracts/TreasuryAdapter.md)) |
| `TreasuryPolicyGuard` | Safe transaction guard **and** module guard; blocks anything the adapter does not allow |
| `SafeHandoffHelper` | Stateless delegatecall target: adds the Timelock, removes the other owners, ends at threshold 1 |

## What the guard enforces

- **Policy.** Every Safe transaction is checked through `TreasuryAdapter.isSafeTxAllowed`; a revert fails closed.
- **Optional limits.** Per-transaction `capBps` (adapter) and a rolling window cap (`TREASURY_WINDOW_BPS`, per-token `TREASURY_WINDOW_ABS`; ParamController keys, default 0 = off). Accounting is by balance delta; tokens without an active limit are never read.
- **Reentrancy.** `execTransaction` has no lock in Safe v1.5.0, so the guard keeps its own in-flight flag.
- **Invariants after every transaction.** Owners, fallback handler, guard, module guard and enabled modules must be unchanged unless an announced admin operation allows the change. Every enabled module must be on the guard allow-list.
- **Announce-then-execute admin operations.** Delay 2 days, grace 14 days; the operation hash is `keccak256(abi.encode(to, value, data, operation))`. Cancellable by ADMIN.
- **Pause.** The guardian (`TREASURY_GUARDIAN_ROLE = 18`) can pause for up to 7 days with a 3-day re-pause cooldown; ADMIN can pause at any time; only ADMIN unpauses.
- **Handoff.** The only delegatecall allowed is the helper, with calldata exactly `completeHandoff(<bound timelock>)`, only in the admin state.

## Lifecycle

1. **Admin-managed (staging).** Safe created with the deployer as sole owner; guard installed **module guard first, then transaction guard** (the first install is unguarded because the slot is empty); adapter `setGuard`; allowed tokens, destinations and registered calls configured.
2. **Governance-managed.** The helper handoff leaves owners `[Timelock]`, threshold 1. Spending goes through a governance proposal: the Timelock calls `execTransaction` with a pre-validated signature (`TreasuryAdapter.buildSafeExecTx`).
3. **Redemption.** The community token is an allowed token and `CommunityToken.redeem(uint256)` is a registered call, so the Safe can redeem community tokens for USDC. The token itself is reserve-only.

## Not supported here

Guard replacement, module changes and owner changes are only possible through an announced admin operation. There is no token emergency path in this guide; see the [emergency runbook](Treasury-Emergency-Runbook.md) for the treasury controls.
