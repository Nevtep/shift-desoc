# Access Role Matrix: the one place to edit

Every restricted (AccessManaged `restricted`) external function maps to an AccessManager role. That mapping lives in **one file**:

`apps/web/lib/deploy/access-matrix.json`

It holds the role-id table (`roles`), the wired entries (`entries`: module key, Solidity contract, role, signatures), the module that must hold each role (`moduleRoleHolders`) and the explicit `unwired` list. `ADMIN` entries use the AccessManager `ADMIN_ROLE`; the timelock holds it after the governance handoff, so the matrix is the same in Admin-managed and Governance-managed mode (this is a data file, not a policy: the staged authority lifecycle is unchanged).

## Who reads it

| Consumer | How |
| --- | --- |
| Deploy wizard (`factory-step-executor.ts`) | builds the `bootstrapAccessAndRuntime` selector assignments |
| Hardhat deploy (`scripts/hardhat/access-matrix.ts` → `wireCommunityRoles`) | `setTargetFunctionRole`, signatures resolved against the compiled ABI |
| Manager access inspection (`access-inspection.ts`) | `ACCESS_WIRING_CHECKS` |
| `apps/web/scripts/verify-access-wiring.mjs` | on-chain verification, via `access-matrix-checks.mjs` |
| Draft-composer allowlist (`pnpm generate:composer-allowlist`) | ADMIN signatures → `timelock-v1.json`, `specs/010.../contracts/*.json` |

## Adding a restricted function

1. Add the Solidity function with `restricted`.
2. Add its canonical signature to the right `entries` item in `access-matrix.json` (same module + role group; create a new item for a new role, and add the role id to `roles` and `scripts/roles.ts` / `contracts/libs/Roles.sol`). If you deliberately do not wire it, add it to `unwired` with the reason.
3. `pnpm hh:compile && node scripts/copy-web-deploy-artifacts.js` so the bundled ABI contains it.
4. If it is ADMIN-gated and governance should be able to call it, run `pnpm generate:composer-allowlist` and commit the regenerated files.
5. Role **grants** (which account holds a non-ADMIN role) are not part of the matrix: they stay in `factory-step-executor.ts` (`roleGrants`) and `community-deploy-lib.ts` (`grantRole`).
6. Run `pnpm --filter @shift/web test:unit`. `tests/unit/lib/deploy/access-matrix.test.ts` fails when a `restricted` function is missing from both `entries` and `unwired`, when a signature is not in the compiled ABI, when role ids drift from `scripts/roles.ts`, when the allowlist is stale or when a consumer copies the list again.

Never copy the list into a consumer: derive it from the registry.

## Commerce and project modules

These modules are deployed per community. Who can call what, taken from `access-matrix.json` (verified against the contracts):

| Module | `ADMIN` (admin in Admin-managed mode, Timelock in Governance-managed mode) | Dedicated role | Open to any wallet or party |
| --- | --- | --- | --- |
| `StoreCatalog` | `setCommunityActive`, `setStockProvider`, `pause`, `unpause` | `STORE_CHECKOUT_CALLER_ROLE` (19) for `takeUnit` and `restoreUnit`, held by the Marketplace | `createOffer`, `updateOffer`, `addStock`, `removeStock`: the position or credential set in SBTPermissions, or the authority |
| `Marketplace` | `setRevenueRouter`, `setInvestorApproval`, `proposeCurrency`, `removeCurrency`, `pause`, `unpause` | `COMMERCE_DISPUTES_HOLDER_ROLE` (13) for `holdOrder` and `COMMERCE_DISPUTES_RESOLVER_ROLE` (20) for `onDisputeResolved`, held by CommerceDisputes | `purchase`, `settleOrder` (after the claim window), `cancelUndeliveredOrder` (after the delivery period), `acceptCurrency`, `markOrderDelivered` (holder of the offer's delivery position, or the authority), `fulfillFromProduct` and `cancelFromProduct` (the stock provider of the order) |
| `CommerceDisputes` | `setDisputeReceiver`, `setArbitrator`, `setDisputeTemplate`, `finalizeDispute`, `cancelDispute`, `submitCommunityEvidence`, `withdrawNative`, `pause`, `unpause` | none | `claimOrder`, `acceptClaimOffer`, `rejectClaimOffer` (the buyer), `acceptClaim`, `offerClaim`, `sendClaimToJury` (the position or credential set in SBTPermissions, or the authority), `closeExpiredClaim` (after the deadline), `submitEvidence` (the parties), `fundArbitration`, `rule` (only the arbitrator of the dispute) |
| `HousingManager` | `createUnit`, `updateUnit`, `setCommunityTreasury`, `setParamController`, `pause`, `unpause` | `HOUSING_MARKETPLACE_CALLER_ROLE` (14) for `consume` and `onOrderSettled`, held by the Marketplace | `checkIn`, `checkOut`, `cancelReservation` (guest only) |
| `SBTPermissions` | `setRequirements` | none | views only |
| `PositionSanctions` | `lift` | none | `sanction`: the position or credential set in SBTPermissions, or the authority |
| `ProjectFactory` | `create`, `updateProject`, `setProjectStatus` (not listed in `entries`: listed in `unwired`, so they fall back to the AccessManager default, `ADMIN_ROLE`) | none | views only |
| `CommunityTokenAddon` (optional add-on, not part of the core) | `setAmount` (listed in `unwired`: AccessManager default, `ADMIN_ROLE`) | `onTokenIssued` only from the SBT contract of the community | `payMissed` |

Pausing a fund-handling module is `ADMIN` in both modes. `StoreCatalog`, `Marketplace`, `CommerceDisputes` and `HousingManager` are pausable; the others are not (they handle no funds).

In the RevenueRouter, the Marketplace holds `REVENUE_ROUTER_DISTRIBUTOR_ROLE` (6) for `routeRevenue`, and PositionSanctions holds `REVENUE_ROUTER_SANCTIONS_ROLE` (21) for `suspendPosition` and `resumePosition`. A replaced CommerceDisputes loses the role 13 and keeps the role 20 until its claims are closed.

## Work verification and juries

Deployed per community with the verification layer. Taken from the contracts:

| Module | `ADMIN` | Dedicated role | Open to any wallet or party |
| --- | --- | --- | --- |
| `Engagements` | `updateContracts`, `setVerificationAction`, `setJuryRandomness` | `ENGAGEMENTS_JURY_ASSIGNER_ROLE` (24) for `assignJury`, held by JuryRandomness | `submit`, `submitAppeal` (the participant), `verify` and `voteAppeal` (assigned jurors), `resolveExpired`, `resolveExpiredAppeal`, `finalizeVerification`, `retryFraudReport`, `claimVerificationCredit` (a juror who voted with the final outcome) |
| `VerifierManager` | none | `VERIFIER_MANAGER_CALLER_ROLE` (15) for `freezeJury`, `drawJury` and `reportFraud`, held by Engagements | views only |
| `JuryRandomness` | none | `JURY_RANDOMNESS_CALLER_ROLE` (23) for `request`, held by Engagements | `rawFulfillRandomWords` (only the Wrapper), `finishAssignment` (anyone) |

A JuryRandomness that was replaced keeps the role 24 until none of its requests is waiting, and VERIFY fails during that time. See [JuryRandomness](../contracts/JuryRandomness.md).

## Work offers

Deployed per community with the coordination layer. The `ADMIN` column is taken from `access-matrix.json`, the rest from the contract:

| Module | `ADMIN` | Position or credential in SBTPermissions, or the authority | Open to any wallet or party |
| --- | --- | --- | --- |
| `WorkOffers` | `setArbitrator`, `pause`, `unpause` | `chooseWorker`, `accept`, `object`, `submitEvidence`, `cancel`, only for treasury offers; for a member's offer, only that member | `publish` (treasury or member), `take` (member or chosen worker), `giveBack`, `deliver`, `disputeRejection` and `submitEvidence` (the worker), `startReview`, `settle`, `reopen` (anyone), `rule` (only the offer's arbitrator) |

`WorkOffers` is pausable, and its pause stops only `publish` and `take`. It holds no role on other modules. See [WorkOffers](../contracts/WorkOffers.md).

## Investor modules

Deployed per community with the economic layer. Taken from `access-matrix.json`:

| Module | `ADMIN` | Dedicated role | Open to any wallet or party |
| --- | --- | --- | --- |
| `InvestmentCohortManager` | `createRound`, `submitMilestone`, `setArbitrator`, `pause`, `unpause` | none | `invest`, `closeRound` (at the target or after the deadline), `withdraw`, `objectMilestone` (investors), `requestArbitration` (anyone who pays the fee, within `ARBITRATION_REQUEST_PERIOD`, 30 days, of the objection), `finalizeMilestone`, `rule` (only the arbitrator) |
| `CohortRegistry` | `setInvestorApproval` (once), `setRevenueRouter` and `setCohortManager` (after the first setting, only with `InvestorApproval.isApproved`), `setParamController`, `pause`, `unpause` | `COHORT_INVESTMENT_RECORDER_ROLE` (2) for `createCohort`, `addInvestment`, `closeRound`, `failRound`, `release`, `stopReleases`, held by the InvestmentCohortManager; `COHORT_REVENUE_ROUTER_ROLE` (1) for `markRecovered`, held by the RevenueRouter. Both also check the exact configured address | views only |
| `InvestorApproval` | none | `INVESTOR_APPROVAL_OBJECTION_ROLE` (22) for `openObjection`, held by the Marketplace | `approve` and `object` (investors of an owed cohort) |
| `Marketplace` (currencies) | `setInvestorApproval` (once), `setRevenueRouter` (after the first setting, only with `InvestorApproval.isApproved`), `proposeCurrency`, `removeCurrency` | none | `acceptCurrency` (after the objection window, unless investors blocked it) |

## Treasury guardian role

`TREASURY_GUARDIAN_ROLE = 18` (`contracts/libs/Roles.sol`, `scripts/roles.ts`, `access-matrix.json` `roles`). It only lets its holders call `TreasuryPolicyGuard.pause()`; the guard checks `hasRole` directly, so no selector is mapped. `TreasuryPolicyGuard` admin operations are `ADMIN` and are added to `entries` at the freeze gate (see SHI-244, "Integration wiring needed at freeze"). See [Safe Treasury](Safe-Treasury.md).
