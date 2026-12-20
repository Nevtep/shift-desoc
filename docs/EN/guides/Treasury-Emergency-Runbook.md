# Treasury Emergency Runbook

For communities whose treasury is a Safe protected by `TreasuryPolicyGuard` (see [Safe Treasury](Safe-Treasury.md)).

> Independent audit required before any mainnet deployment of the guard, the adapter changes and `SafeHandoffHelper`. Base Sepolia only until then.

## Powers at a glance

| Who | Can | Cannot |
| --- | --- | --- |
| Guardian (`TREASURY_GUARDIAN_ROLE = 18`) | `pause()` outflows for `TREASURY_PAUSE_SECONDS` (default 7 days); re-pause only after `TREASURY_REPAUSE_COOLDOWN` (default 3 days) | unpause, spend, change policy, announce or cancel admin ops, write ParamController |
| Governance (ADMIN, the Timelock) | pause at any time (ignores the cooldown), `unpause()`, policy changes, announced admin operations | touch a guard or module change without announcing it first |
| Anyone | read `isPaused()`, `repauseAvailableAt()`, `adminOpEta(hash)` | |

Pause blocks outflows only. Inflows, announced admin operations and governance proposals keep working, so a paused treasury can always be recovered. A pause expires on its own: governance always has a window to act.

Parameters (ParamController, per community): `TREASURY_PAUSE_SECONDS`, `TREASURY_REPAUSE_COOLDOWN`, `TREASURY_ADMIN_DELAY` (default 2 days; grace 14 days).

## Scenarios

**a) An allow-listed destination is compromised**
1. A guardian calls `TreasuryPolicyGuard.pause()`. Event `TreasuryPaused(communityId, by, until)`.
2. Governance proposes `TreasuryAdapter.setDestinationAllowed(dest, false)`. Event `PolicyUpdated(communityId, "DEST", dest, 0)`.
3. After the proposal executes, governance calls `unpause()` (event `TreasuryUnpaused`) or lets the pause expire.

**b) A malicious spend proposal is queued in the Timelock**
Cancel it with the Timelock `cancel(id)` (CANCELLER role, held by the Governor): events `Cancelled` on the Timelock and `ProposalCanceled` on the Governor. Pausing first is optional; the spend cannot execute once cancelled.

**c) The guard is stuck or buggy**
1. Governance proposes `announceAdminOp(hash)` where `hash = adminOpHash(safe, 0, setGuard(newGuard) calldata, Call)`. Event `AdminOpAnnounced(communityId, opHash, eta)`.
2. Wait `TREASURY_ADMIN_DELAY`. Executing earlier reverts `AdminOpTooEarly`.
3. Within 14 days the Timelock executes `Safe.execTransaction(setGuard(newGuard))` through the old guard. Events `AdminOpExecuted` and the Safe's `ChangedGuard`. After the grace period the announcement expires (`AdminOpExpired`) and must be repeated.
4. This path reads no external contract, so it works even if the adapter or ParamController are broken.

**d) An enabled module is compromised**
Announce `disableModule(prevModule, module)` (same procedure as c), execute it, then remove the module from the allow-list with `setAllowedModule(module, false)`. While an unlisted module stays enabled every spend fails by design.

**e) A guardian key is compromised**
Revoke through governance: AccessManager `revokeRole(18, guardian)`. A compromised guardian can only pause; the pause expires and cannot be re-extended during the cooldown.

**f) Turning the optional limits on (or off)**
Limits are optional and off by default. Governance sets `TREASURY_WINDOW_BPS` (and `TREASURY_WINDOW_SECONDS`) or per-token `TREASURY_WINDOW_ABS` in ParamController, and `TreasuryAdapter.setCapBps(token, bps)` for a per-transaction cap. Setting a value back to 0 turns the limit off again; tokens with no active limit are never read by the guard.

**g) Guardians are replaced**
`grantRole(18, newGuardian, 0)` and `revokeRole(18, oldGuardian)` through a normal proposal. There is no on-chain member list: the Manager derives it from `RoleGranted` and `RoleRevoked` events.

**h) Stop a fund-handling module (not the Safe)**
Each module has its own `pause()`/`unpause()`, `restricted` (ADMIN by default: the Timelock in governance mode, the deployer in admin-managed mode); emergency speed in governance mode is therefore a proposal plus the Timelock delay, unless the AccessManager maps the selector to a faster role. Pausing moves no funds and extends no deadline. What each one stops:

| Module | Paused entry points | Stays available |
| --- | --- | --- |
| `StoreCatalog` | `createOffer` | price and stock changes, taking and restoring units |
| `RevenueRouter` | `routeRevenue`, `claimPosition`, `claimInvestment`, `withdrawTreasury` | `registerPosition`, `unregisterPosition`, `suspendPosition`, `resumePosition` |
| `Marketplace` | `purchase`, `cancelUndeliveredOrder`, `settleOrder`, `cancelFromProduct`, `onDisputeResolved` | marking a delivery, opening a claim (`holdOrder`) |
| `HousingManager` | `consume` (reservation creation), `cancelReservation`, `onOrderSettled` | |
| `CommerceDisputes` | `finalizeDispute`, `cancelDispute`, the arbitrator `rule` callback | `claimOrder` and the answers to a claim, as long as they do not close it while the Marketplace is paused |
| `InvestmentCohortManager` | `createRound`, `invest`, `closeRound`, `withdraw`, `submitMilestone`, `finalizeMilestone` | `objectMilestone`, `requestArbitration`, the arbitrator `rule` callback |
| `CohortRegistry` | `createCohort`, `addInvestment`, `markRecovered` | round close, release and refund bookkeeping |
| `WorkOffers` | `publish`, `take` | everything else: deliveries, reviews, disputes, the arbitrator `rule` callback, settlements and refunds |
| `TreasuryAdapter` | `validateSpend` returns `PAUSED` and the payload builders revert | `isSafeTxAllowed`; it does **not** stop a Safe transaction built earlier |

A purchase that needs a paused router reverts as a whole. A long pause can leave orders unsettled or claim windows elapsed; no window is extended. To stop the Safe itself use the guard pause (scenarios a and e). To replace a module, deploy a new one and repoint its address in the community registry; state does not migrate and roles must be granted again.

## Related

- Off-ramping USDC is an ordinary spend proposal through the Safe; see the off-ramp playbook.
