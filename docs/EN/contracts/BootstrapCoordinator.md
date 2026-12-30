# BootstrapCoordinator Contract

## Purpose & Role

`BootstrapCoordinator` is shared infrastructure that batches AccessManager selector-role wiring and role grants into a single transaction.

It is intended for bootstrap/setup workflows where many `setTargetFunctionRole` and `grantRole` calls would otherwise require multiple wallet confirmations.
It also provides an end-to-end runtime bootstrap path, a membership bootstrap and an initial-state bootstrap, so fresh community deploys do not require post-deploy reconciliation writes.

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
  address founder;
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

## API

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
3. Links ValuableActionRegistry runtime references (`valuableActionSBT`, founder allowlist).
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

## Integration Points

- Intended consumer: deploy wizard `CONFIGURE_ACCESS_PERMISSIONS` step.
- Wizard uses strict coordinator mode:
  - Coordinator address must exist,
  - Coordinator must have bytecode,
  - Coordinator must hold AccessManager admin.
- If those conditions fail, deployment should stop with explicit errors (no direct role-by-role fallback).

## Operational Guidance

- Grant coordinator admin only in environments where batched bootstrap is required.
- Keep timelock handoff semantics unchanged: timelock remains the durable governance admin after bootstrap.
- Do not use this contract to bypass timelock-controlled post-bootstrap governance flows.
