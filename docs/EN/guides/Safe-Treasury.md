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

1. **Admin-managed (staging).** Safe created with the deployer as sole owner; guard installed **module guard first, then transaction guard** (the first install is unguarded because the slot is empty); adapter `setGuard`; allowed tokens, destinations and registered calls configured. The wizard installs the guard in one Safe transaction, with `BootstrapCoordinator.installTreasuryGuard`; in a governance-managed community that same transaction hands the Safe to the Timelock.
2. **Governance-managed.** The helper handoff leaves owners `[Timelock]`, threshold 1. Spending goes through a governance proposal: the Timelock calls `execTransaction` with a pre-validated signature (`TreasuryAdapter.buildSafeExecTx`).
3. **Income.** The Safe collects its part of the sales with `RevenueRouter.withdrawTreasury`. The deploy already registers that call in the `TreasuryAdapter`, so it works before and after the handoff with no extra setting. It receives each currency as it was paid, and there is nothing to redeem.

## How money reaches the Safe

- **Sales revenue.** Every storefront sale is routed to the RevenueRouter in the currency of its offer; investor cohorts are paid first in the investment currency, and the rest is split between positions and treasury. The treasury's share accrues in the router; the Safe (set with `RevenueRouter.setCommunityTreasury`) pulls it with `withdrawTreasury(token, amount, safe)`. Only the registered treasury address can call it, it is capped by the treasury accrual and cannot touch worker or investor entitlements, and the guard only accepts the call when the receiver is the Safe (`ROUTER_TO_NOT_SAFE` otherwise). `TreasuryAdapter.buildRouterTreasuryWithdrawTx` builds the payload.
- **Investors.** `InvestmentCohortManager.invest` holds the investor's money in the round's escrow in the cohort manager; nothing reaches the Safe (`treasuryVault`) before the round closes. At close the first tranche goes to the Safe, and each met milestone releases the next one. Investors withdraw only money still in escrow (a failed round, a milestone ruled for them, or a milestone not submitted on time); see the [cohort investment guide](Cohort-Based-Investment-Guide.md).
- **Refunds of work offers.** When an offer paid by the treasury ends without paying the worker, its money returns to the Safe (see [WorkOffers](../contracts/WorkOffers.md)).

## Spending

The Safe spends only what the adapter policy allows: ERC-20 `transfer` to an allowed destination, `approve` to an allowed adapter or registered target, `RevenueRouter.withdrawTreasury` to itself, and registered calls. Per-transaction and window limits are optional (off by default) and advisory in the adapter; there is no "1 spend per week / 10%" rule. Converting USDC into real-world spending (an off-ramp) is external to the contracts: a proposal, validation by the adapter and the guard, execution by the Safe, then a transfer to the operator's off-ramp account. Custody, KYC and terms depend on the provider and need legal review; no provider is recommended and there is no code for it.

## Not supported here

Guard replacement, module changes and owner changes are only possible through an announced admin operation. See the [emergency runbook](Treasury-Emergency-Runbook.md) for the treasury controls.

## Hardening notes (independent review of PR #186)

- **No EIP-1271.** The treasury Safe uses the token-callback-only fallback handler, never the compatibility handler. Signature-based approvals (ERC-2612 permit, Permit2, any `isValidSignature` consumer) therefore cannot create allowances behind the guard, because they never pass through `execTransaction`. `approveHash` only pre-approves Safe transaction hashes, which still execute through the guard. Residual risk: a token or protocol that accepts a plain owner EOA signature is not covered while the owner is the deployer EOA; the Timelock owner is a contract and has no such signature.
- **Pinned helper.** The guard stores the code hash of `SafeHandoffHelper` and rechecks it before the only allowed delegatecall; the deploy refuses a helper that differs from the compiled artifact.
- **Timing parameters are clamped** (1 hour minimum; admin delay up to 30 days, pause up to 14 days, cooldown up to 30 days). A pause never shortens an active pause.
- **Announcements are consumed only when the Safe call succeeds.** A failed inner call (with `safeTxGas` set) leaves the announcement usable until its grace ends.
- **Allow-listed calls** cannot target the registry, Governor, Timelock, ParamController, adapter, guard, helper or Safe, and an allowed token cannot be registered for any other call: it moves only through `transfer` and `approve`.
- **Limits accounting edge cases.** An allowance granted while limits were OFF stays usable after limits are turned on, and an `approve` is charged in full when it is made (not when it is later spent). Funding a [work offer](../contracts/WorkOffers.md) therefore uses twice its amount of the window limit: once for the approval and once for the transfer.
- **Single-signer assumption.** The handoff scripts assume the deployer is the only owner with threshold 1; a multi-owner admin Safe needs its own signing flow.
- **Guardian freeze.** One guardian can freeze outflows for up to 7 of every 10 days (7 days pause, 3 days cooldown). ADMIN can unpause at any time and revoke the guardian role in the same governance proposal; use several independent guardians for liveness.
