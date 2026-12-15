# CommunityRegistry Contract

## 🎯 Purpose & Role

The **CommunityRegistry** is the on-chain directory of communities in the Shift DeSoc ecosystem. For each community it stores metadata, the full inventory of module addresses, the community's admin set, scoped moderator/curator roles and cross-community links (parent and alliances). Modules, the Manager and the indexer resolve a community's contracts through it.

It stores **registry metadata only**. It does not hold funds, run votes, or contain the community's policy values: governance and economic parameters live in [ParamController](./ParamController.md), and the registry only exposes pass-through views of them.

## 🏗️ Core Architecture

### Data Structures

```solidity
struct Community {
    string name;
    string description;
    string metadataURI;          // IPFS URI for additional metadata
    bool active;
    uint256 createdAt;

    // Module addresses (26 fields, see "Module inventory")
    address accessManager;
    address membershipToken;
    address governor;
    address timelock;
    address countingMultiChoice; // stays zero: multi-choice counting is native to ShiftGovernor
    address requestHub;
    address draftsManager;
    address engagementsManager;
    address valuableActionRegistry;
    address verifierPowerToken;
    address verifierElection;
    address verifierManager;
    address valuableActionSBT;
    address positionManager;
    address credentialManager;
    address cohortRegistry;
    address investmentCohortManager;
    address revenueRouter;
    address treasuryVault;       // the community treasury Safe
    address treasuryAdapter;
    address communityToken;
    address paramController;
    address commerceDisputes;
    address marketplace;
    address housingManager;
    address projectFactory;

    // Cross-community links
    uint256 parentCommunityId;   // 0 for a root community
    uint256[] allyCommunityIds;
}
```

The struct no longer contains governance windows, eligibility rules, a revenue split, `feeOnWithdraw` or `backingAssets`: those are ParamController values.

### Module inventory

`getCommunityModules(communityId)` returns the `ModuleAddresses` struct, which mirrors the 26 module fields above. The same names are the `keccak256("<name>")` keys accepted by `setModuleAddress`. The verifier power token key is `verifierPowerToken`.

Modules that are not part of the fixed struct (for example `MembershipInvites`) are registered as **extension modules**: `extensionModules[communityId][key]`, written by `setExtensionModule` and announced through `ModuleAddressUpdated` so indexers discover them. Keys that collide with the 26 fixed names are rejected as reserved.

### Roles and admin state

```solidity
mapping(uint256 => mapping(address => bool)) public communityAdmins;        // per-community admin set
mapping(uint256 => uint256) public communityAdminCount;                     // never drops below 1
mapping(uint256 => mapping(address => mapping(bytes32 => bool))) public communityRoles; // MODERATOR_ROLE, CURATOR_ROLE
```

## ⚙️ Key Functions & Logic

### Community Registration

```solidity
function registerCommunity(string name, string description, string metadataURI, uint256 parentCommunityId)
    external returns (uint256 communityId)

function bootstrapCommunity(
    string name, string description, string metadataURI, uint256 parentCommunityId,
    BootstrapParams bootstrapParams, ModuleAddresses modules
) external returns (uint256 communityId)
```

- The name cannot be empty. Names are not required to be unique.
- The community id is sequential. The caller becomes the community's first admin, `communityAdminCount` starts at 1 and `CommunityAdminGranted` and `CommunityRegistered` are emitted.
- If a parent is given it must exist and be active.
- `bootstrapCommunity` registers the community, configures ParamController through its registry-only bootstrap entrypoint (timelock still unset, caller is a community admin, verifier and revenue constraints re-validated) and writes the module addresses in one transaction.
- `initializeDefaultParameters(communityId)` (community admin) asks ParamController to write its defaults for the community.

### Post-creation metadata and parent updates

```solidity
function updateCommunityMetadataURI(uint256 communityId, string newMetadataURI) external
function updateParentCommunity(uint256 communityId, uint256 newParentCommunityId) external
```

Restricted to the community timelock (the timelock must be set and be the caller). The parent cannot be the community itself, must exist and must be active, or may be cleared to `0`. The registry does not check for parent cycles beyond the self-parent case. Events: `CommunityMetadataURIUpdated`, `CommunityParentUpdated`.

### Module address management

```solidity
function setModuleAddress(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external
function setExtensionModule(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
```

- Caller must be an admin **of that community**. There is no protocol-level or global admin override.
- A module address must be non-zero and have deployed code. `treasuryVault` is exempt from the code check only in that it may be a Safe or other address chosen by the community.
- In the batch `setModuleAddresses`, a zero field means "leave unchanged"; every non-zero field is validated and emits `ModuleAddressUpdated`.
- `setModuleAddress` rejects unknown keys. `setExtensionModule` rejects the zero key and every fixed key.
- **Upgrading a module** means deploying a new module and repointing its registry key. The registry does not migrate state: the new module and the previous one must be wired and authorized by the community. Fund-handling modules can also be paused (see "Pausing" in the Security section).

### Community admins (SHI-286)

```solidity
function grantCommunityAdmin(uint256 communityId, address account) external
function revokeCommunityAdmin(uint256 communityId, address account) external
function transferCommunityAdmin(uint256 communityId, address newAdmin) external
```

- Only a current admin of the same community can grant or revoke admins of that community.
- The last admin can never be revoked (`communityAdminCount` stays at least 1). Granting an existing admin reverts.
- `transferCommunityAdmin` grants `newAdmin` and revokes the caller in one transaction. The deploy flow uses it for the staged authority handoff: the creator is added as the first admin during Admin-managed bootstrap and the community timelock becomes the admin in the Governance-managed phase, so the creator is not a permanent admin. A timelock admin must have deployed code.
- Events: `CommunityAdminGranted`, `CommunityAdminRevoked`.

### Roles

```solidity
function grantCommunityRole(uint256 communityId, address user, bytes32 role) external   // community admin
function revokeCommunityRole(uint256 communityId, address user, bytes32 role) external  // community admin
function hasRole(uint256 communityId, address user, bytes32 role) external view returns (bool)
```

Only `MODERATOR_ROLE` and `CURATOR_ROLE` can be granted here (moderation in [RequestHub](./RequestHub.md) and curation); any other role reverts. Community admin is tracked separately in `communityAdmins`.

### Status and alliances

```solidity
function setCommunityStatus(uint256 communityId, bool active) external      // community admin
function formAlliance(uint256 communityId1, uint256 communityId2) external  // admin of communityId1
```

`formAlliance` appends each community to the other's `allyCommunityIds` and emits `CommunityAllianceFormed`. Alliances are stored as metadata only: nothing in the protocol grants allies reduced fees, shared verification pools or other benefits.

### Views

`getCommunity`, `getTimelock`, `getCommunityModules`, `getCommunityRelationships`, `getActiveCommunities`, `hasRole`, plus two pass-through views of ParamController values:

- `getGovernanceParameters(communityId)` returns `(debateWindow, voteWindow, executionDelay)`. These are stored values; the Governor does not read them (see [ParamController](./ParamController.md)).
- `getEconomicParameters(communityId)` returns `(minTreasuryBps, minPositionsBps, spilloverTarget, spilloverSplitBpsToTreasury, feeOnWithdraw, backingAssets)`.

## 🛡️ Security Features

### Authority model

- Every restricted registry function checks `communityAdmins[communityId][msg.sender]` for **that** community. Two communities share no admin authority, and there is no global-admin override.
- Metadata and parent changes require the community timelock, not an admin shortcut.
- Because the community timelock can itself become an admin (through `transferCommunityAdmin`), governance-managed communities can change module addresses through a passed proposal, and the creator can be removed from the admin set.

### Input validation

- Community must exist (`communityId` between 1 and the last assigned id).
- Module addresses: non-zero and with code (single and batch paths).
- Parent: exists, active, not itself.
- Admin changes: no zero address, no duplicate admin, never the last admin.

### Pausing

The registry itself is not pausable. Fund-handling modules are individually pausable by a restricted `pause()`/`unpause()` (RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, InvestmentCohortManager, CohortRegistry, CommunityToken). Pausing does not move funds by itself.

## 🔗 Integration Points

```solidity
// Resolve a module for a community
ICommunityRegistry.ModuleAddresses memory m = registry.getCommunityModules(communityId);

// Role and admin checks used by modules such as RequestHub
registry.hasRole(communityId, user, registry.MODERATOR_ROLE());
registry.communityAdmins(communityId, user);

// ParamController authorization uses the registry timelock lookup
registry.getTimelock(communityId);
```

## 🎛️ Configuration Examples

### Register a community

```solidity
uint256 communityId = registry.registerCommunity(
    "DeveloperDAO",
    "Community for Web3 developers",
    "ipfs://QmCommunityMetadata...",
    0 // no parent community
);
// Governance and economic defaults are not set here: call initializeDefaultParameters(communityId)
// or use bootstrapCommunity, which configures ParamController in the same transaction.
```

### Federation metadata

```solidity
uint256 childId = registry.registerCommunity("Developer Chapter", "Subcommunity", "ipfs://QmChild...", parentId);
registry.formAlliance(childId, anotherCommunityId);  // stored as metadata
```

### Handoff to governance

```solidity
// Called by the creator (current admin): the timelock becomes admin and the creator is revoked atomically
registry.transferCommunityAdmin(communityId, timelock);
```

## 🚀 Planned

> **Planned ([SHI-308](https://linear.app/phantom-cortex/issue/SHI-308)):** federation and alliance benefits (inherited policies, binding parent constraints, reduced fees between allies, shared verification pools or treasuries) are not implemented. Today the parent link and the ally list are metadata only. Community templates and transitions are planned under the same issue.

---

The CommunityRegistry gives every community a verifiable module map and a per-community admin set that governance can take over, while keeping policy values in ParamController.
