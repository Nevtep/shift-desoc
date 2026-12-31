# BootstrapCoordinator Contract

## Purpose & Role

`BootstrapCoordinator` is shared infrastructure that creates and configures a community with as few signatures as possible.

It is intended for bootstrap/setup workflows where many `setTargetFunctionRole` and `grantRole` calls would otherwise require multiple wallet confirmations.
It also creates the community's AccessManager and treasury Safe, installs the treasury guard, connects the modules and hands over the final authority (SHI-443), and provides an end-to-end runtime bootstrap path, a membership bootstrap and an initial-state bootstrap, so fresh community deploys do not require post-deploy reconciliation writes.

## Core Model

`BootstrapCoordinator` is intentionally minimal and state-light:

- No mutable storage for role policies.
- Caller-provided batch payloads.
- Runtime authorization checks against the target AccessManager.

### Data Structures

```solidity
struct TargetRoleConfig {
    address target;
    bytes4[] selectors;
    uint64 role;
}

struct RoleGrant {
    uint64 role;
    address account;
    uint32 executionDelay;
}

struct RuntimeBootstrapConfig {
  uint256 communityId;
  address valuableActionRegistry;
  address verifierPowerToken;
  address valuableActionSBT;
  address revenueRouter;
  address treasuryAdapter;
  address storeCatalog;
  address treasuryVault;
  address[] supportedTokens;
  uint16 tokenCapBps;
  string verifierMetadataURI;
}

struct MembershipBootstrapConfig {
    address credentialManager;
    address membershipInvites;
    address founder;
    uint64 approverRole;
}

struct InitializationConfig {
    uint256 communityId;
    address membershipToken;
    address[] members;
    uint256[] memberAmounts;
    string memberReason;
    address verifierElection;
    address[] verifiers;
    uint256[] verifierWeights;
    string verifierReason;
    address valuableActionRegistry;
    Types.ValuableAction[] actions;
}
```

```solidity
struct ConnectionsConfig {
    address communityRegistry;
    uint256 communityId;
    address orderToken;
    address treasuryGuard;        // zero with an EOA treasury
    address investorApproval;
    address juryRandomness;
    address membershipInvites;
    address workOffers;
    address commerceArbitrator;   // a zero arbitrator is skipped
    address investmentArbitrator;
    address workOffersArbitrator;
}
```

### SafeHandoffHelper

The constructor of the coordinator deploys the `SafeHandoffHelper` of the network, and `handoffHelper()` returns its address. It is a separate contract with no storage and no permissions, shared by every community. The scripts and the wizard read its address from the coordinator: no variable holds it. A guard pins the helper that existed when its community was created, so a new coordinator changes nothing in the communities that already exist.

## Signatures of the Deploy Wizard

| Signature | Call | Admin-managed | Governance-managed |
| --- | --- | --- | --- |
| Create the AccessManager and the Safe | `prepareCommunity` | 1 | 1 |
| Deploy the modules | one call per layer factory (each one is near the gas limit of a transaction) | 6 | 6 |
| Register the community | `CommunityRegistry.bootstrapCommunity` | 1 | 1 |
| Create and install the guard | `Safe.execTransaction` -> `installTreasuryGuard` | 1 | 1 |
| Roles, members, initial state and connections | `multicall` | 1 | 1 |
| Give the community to its governance | `finishGovernanceManaged` | 0 | 1 |
| **Total** | | **10** | **11** |

The number does not depend on the founders, the initial members or the arbitrators. With an EOA treasury there is no guard signature: 9 and 10.

## API

### `multicall(bytes[] data)`

Runs several of the calls below in one transaction. Each one keeps the caller of the transaction, so each one checks the same permissions as on its own. If one fails, nothing is written.

### `prepareCommunity(bytes accessManagerCreationCode, address safeProxyFactory, address safeSingleton, bytes safeSetup, uint256 safeSaltNonce)`

Creates the community's AccessManager, with the caller and the coordinator as admins, and its treasury Safe. `safeSetup` names the owners of the Safe; the coordinator is none of them. A zero `safeProxyFactory` skips the Safe. Emits `CommunityPrepared(operator, accessManager, treasurySafe)`.

### `installTreasuryGuard(bytes guardInitCode, address newOwner)`

Only works as a `delegatecall` from a Safe, signed by its owners. It deploys the TreasuryPolicyGuard, installs it as module guard and as transaction guard, and, when `newOwner` is not zero, leaves that address as the only owner. In a governance-managed community `newOwner` is the Timelock. It rejects the guard of another Safe.

### `connectModules(address accessManager, ConnectionsConfig cfg)`

Writes every address that a module keeps of another one: treasury guard and Timelock, allowed treasury calls, sales token, housing, stock provider, dispute receiver, investor approval, revenue router, cohort manager, jury randomness, arbitrators, and the `membershipInvites` and `workOffers` extension modules. It reads the other modules from the CommunityRegistry. Idempotent. Emits `ModulesConnected(operator, communityId)`.

### `finishAdminManaged(address accessManager, address timelock)`

Leaves the caller as the admin: it also approves credentials and administers the Timelock, which gets its powers in a later handoff. The coordinator loses `ADMIN_ROLE`. Emits `AuthorityFinalized(accessManager, caller)`.

### `finishGovernanceManaged(address accessManager, address timelock, address governor)`

Gives the Governor the proposer, executor and canceller roles of the Timelock, leaves the Timelock as the only `ADMIN_ROLE` holder, and takes that role from the caller and the coordinator. **It cannot be undone.** Emits `AuthorityFinalized(accessManager, timelock)`.

Both need a Timelock deployed with the community's AccessManager as its admin.

### `configureAccessManager(address accessManager, TargetRoleConfig[] selectorConfigs, RoleGrant[] roleGrants)`

Applies selector-role assignments and role grants in one call.

Flow:

1. Validates non-zero AccessManager.
2. Reads `ADMIN_ROLE` from the target AccessManager.
3. Verifies caller currently has `ADMIN_ROLE` without an execution delay (the coordinator would skip it).
4. Verifies coordinator contract currently has `ADMIN_ROLE`.
5. Applies all selector mappings via `setTargetFunctionRole`.
6. Applies grants only when `hasRole` returns false.

Rejects zero targets, zero grant accounts and empty selector lists. Emits `AccessManagerBootstrapped(accessManager, operator, selectorConfigCount, roleGrantCount)`.

### `bootstrapAccessAndRuntime(address accessManager, TargetRoleConfig[] selectorConfigs, RoleGrant[] roleGrants, RuntimeBootstrapConfig runtimeConfig)`

Performs a full bootstrap in one coordinator call:

1. Applies all access selector-role assignments and role grants.
2. Initializes verifier power token community metadata (if not initialized).
3. Links ValuableActionRegistry runtime references (`valuableActionSBT`).
4. Sets RevenueRouter treasury and supported tokens.
5. Sets TreasuryAdapter token allowlist and cap bps. The `treasuryVault` is the community treasury Safe address.
6. Activates the community in StoreCatalog, so its offers can sell.

All runtime writes are idempotent: existing correct state is preserved without duplicate writes. Requires `communityId != 0`, every address in the config non-zero and `tokenCapBps <= 10000`. Emits `RuntimeBootstrapped(operator, communityId, supportedTokenCount)` in addition to `AccessManagerBootstrapped`.

### `bootstrapMembership(address accessManager, MembershipBootstrapConfig cfg)`

Prepares member admission (SHI-210):

1. Requires the same admin pair as above (caller and coordinator hold `ADMIN_ROLE`) and non-zero `credentialManager`, `membershipInvites` and `founder`.
2. Defines the `community-member` course on CredentialManager if it does not exist, with the `MembershipInvites` contract (not a person) as its verifier, so the creator keeps no unilateral admission power after the authority handoff.
3. Grants `MembershipInvites` the credential approver role if it lacks it.
4. If the founder is not yet a member, the coordinator borrows the approver role, grants the founder's member credential and gives the role back.

Idempotent: an existing course, grant or credential is left as is. Emits `MembershipBootstrapped`.

### `bootstrapInitialization(address accessManager, InitializationConfig cfg)`

Applies the initial community state in one transaction, before the coordinator's `ADMIN_ROLE` is revoked (SHI-203). Requires `communityId != 0`. Every section is optional (an empty array skips it) and idempotent:

1. **Members**: mints initial membership tokens with one `batchMint` to members that hold no tokens yet (members that already hold tokens are skipped). Mints go through the membership token, so the holdings cap and the first-receipt self-delegation apply.
2. **Verifiers**: sets the initial verifier roster through `VerifierElection.setVerifierSet`, only if the roster is currently empty.
3. **Valuable actions**: proposes and activates each initial action under the deterministic reference `bootstrapActionRef(communityId, index)`, skipping references already used.

For each restricted call the coordinator temporarily borrows the role the selector requires and releases it afterwards. The deterministic reference is not a governance bypass: only an AccessManager admin pair can reach this path, and it exists only while the coordinator holds `ADMIN_ROLE`. Emits `CommunityInitialized(operator, communityId, membersMinted, verifiersSet, actionsActivated)`.

## Security Notes

- The caller chooses the AccessManager, so every module the coordinator writes to must answer that same address in `authority()`; otherwise the call reverts with `InvalidInput("Module of another AccessManager")`. Without this check, a stranger with a fake AccessManager could write to the modules of any community where the coordinator is still admin (SHI-441).
- The contract does not introduce a new authority domain: it only executes when the caller is already AccessManager admin.
- The coordinator must also hold AccessManager admin to execute writes; this is an explicit deployment/wiring decision.
- If coordinator admin membership is revoked, batching is naturally disabled.
- Input validation rejects zero addresses and empty selector lists.
- `connectModules` only accepts the community whose registered AccessManager is the one of the call (SHI-443).
- The SafeHandoffHelper acts only on the Safe that delegates to it, with the signatures that Safe requires. A direct call reverts with `NotInSafeContext`. Once the guard is installed, the only accepted target is the Timelock recorded in the registry (`HandoffInvalid` otherwise).

## Integration Points

- Intended consumer: the deploy wizard, in `PROVISION_TREASURY_SAFE`, `CONFIGURE_ACCESS_PERMISSIONS` and `FINALIZE_AUTHORITY_MODE`.
- Wizard uses strict coordinator mode:
  - Coordinator address must exist,
  - Coordinator must have bytecode,
  - Coordinator must hold AccessManager admin.
- If those conditions fail, deployment should stop with explicit errors (no direct role-by-role fallback).

## Operational Guidance

- Grant coordinator admin only in environments where batched bootstrap is required.
- Keep timelock handoff semantics unchanged: timelock remains the durable governance admin after bootstrap.
- Do not use this contract to bypass timelock-controlled post-bootstrap governance flows.
