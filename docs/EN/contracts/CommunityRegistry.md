# CommunityRegistry Contract

## 🎯 Purpose & Role

The **CommunityRegistry** is the on-chain directory of communities in the Shift DeSoc ecosystem. For each community it stores metadata, the full inventory of module addresses, the community's own AccessManager and the link to a parent community. Modules, the Manager and the indexer resolve a community's contracts through it.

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

    // Module addresses (28 fields, see "Module inventory")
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
    address paramController;
    address commerceDisputes;
    address marketplace;
    address storeCatalog;
    address sbtPermissions;
    address positionSanctions;
    address housingManager;
    address projectFactory;

    // Cross-community links
    uint256 parentCommunityId;   // 0 for a root community
}
```

The struct no longer contains governance windows, eligibility rules, a revenue split, `feeOnWithdraw` or `backingAssets`: those are ParamController values.

### Module inventory

`getCommunityModules(communityId)` returns the `ModuleAddresses` struct, which mirrors the 28 module fields above. The same names are the `keccak256("<name>")` keys accepted by `setModuleAddress`. The verifier power token key is `verifierPowerToken`.

Modules that are not part of the fixed struct (`MembershipInvites` and `WorkOffers`) are registered as **extension modules**: `extensionModules[communityId][key]`, written by `setExtensionModule` and announced through `ModuleAddressUpdated` so indexers discover them. Keys that collide with the 28 fixed names are rejected as reserved.

### Authority

The registry stores no admins, no roles and no timelock check. Each community has **its own AccessManager** (`accessManager` in the inventory), and every role of the community lives there: `ADMIN_ROLE` (0), `COMMUNITY_MODERATOR_ROLE` (25) and the module roles. There is no AccessManager of the infrastructure.

## ⚙️ Key Functions & Logic

### Community Registration

```solidity
function registerCommunity(string name, string description, string metadataURI, uint256 parentCommunityId, address accessManager)
    external returns (uint256 communityId)

function bootstrapCommunity(
    string name, string description, string metadataURI, uint256 parentCommunityId,
    BootstrapParams bootstrapParams, ModuleAddresses modules
) external returns (uint256 communityId)
```

- The name cannot be empty. Names are not required to be unique.
- The community id is sequential. `registerCommunity` receives the AccessManager of the new community (`bootstrapCommunity` takes it from `modules.accessManager`). The caller must hold `ADMIN_ROLE` in it. `CommunityRegistered` and `ModuleAddressUpdated` (`accessManager`) are emitted.
- If a parent is given it must exist and be active.
- `bootstrapCommunity` registers the community, configures ParamController through its registry-only bootstrap entrypoint (verifier and revenue constraints re-validated) and writes the module addresses in one transaction.
- `initializeDefaultParameters(communityId)` (community admin) asks ParamController to write its defaults for the community.

### Post-creation metadata and parent updates

```solidity
function updateCommunityMetadataURI(uint256 communityId, string newMetadataURI) external
function updateParentCommunity(uint256 communityId, uint256 newParentCommunityId) external
```

Restricted to the community admin. The parent cannot be the community itself, must exist and must be active, or may be cleared to `0`. The registry does not check for parent cycles beyond the self-parent case. Events: `CommunityMetadataURIUpdated`, `CommunityParentUpdated`.

### Module address management

```solidity
function setModuleAddress(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external
function setExtensionModule(uint256 communityId, bytes32 moduleKey, address moduleAddress) external
```

- The caller must be an admin **of that community**. There is no protocol-level or global admin override. Replacing `accessManager` also requires `ADMIN_ROLE` in the new one, so a replacement cannot leave the community without an admin. The AccessManager itself lets the last admin give up its role: after that nobody can administer the community.
- An AccessManager belongs to **one** community: registering or setting one that another community uses reverts. When a community replaces its AccessManager, the old one is free again. Other modules have no such rule: a reference to the module of another community gives no authority over it, because each module obeys its own AccessManager.
- A module address must be non-zero and have deployed code. `treasuryVault` is exempt from the code check only in that it may be a Safe or other address chosen by the community.
- In the batch `setModuleAddresses`, a zero field means "leave unchanged"; every non-zero field is validated and emits `ModuleAddressUpdated`.
- `setModuleAddress` rejects unknown keys. `setExtensionModule` rejects the zero key and every fixed key.
- **Upgrading a module** means deploying a new module and repointing its registry key. The registry does not migrate state: the new module and the previous one must be wired and authorized by the community. Fund-handling modules can also be paused (see "Pausing" in the Security section).

### Role checks

```solidity
function hasCommunityRole(uint256 communityId, uint64 roleId, address account) external view returns (bool)
```

Asks the AccessManager of that community whether `account` holds `roleId` **without an execution delay**. A holder with a delay does not count here, because the registry cannot enforce it, and scheduling the call does not help (it would arrive with the AccessManager as its caller). Whoever administers the community needs `ADMIN_ROLE` with no delay. ParamController and RequestHub authorize through this view. Roles are granted and revoked on the AccessManager (`grantRole`, `revokeRole`), never on the registry.

### Status and parent approval

```solidity
function setCommunityStatus(uint256 communityId, bool active) external      // community admin
function setParentApproval(uint256 communityId, bool approved) external     // admin of the parent community
```

Communities are grouped only through `parentCommunityId`. `setParentApproval` records whether the parent accepts the child (`parentApproved`) and emits `CommunityParentApprovalSet`; a parent change clears it. The link and its approval are registry metadata: no other contract reads them.

### Views

`getCommunity`, `getTimelock`, `getCommunityModules`, `getCommunityRelationships`, `getActiveCommunities`, `hasCommunityRole`, plus two pass-through views of ParamController values:

- `getGovernanceParameters(communityId)` returns `(debateWindow, voteWindow, executionDelay)`. These are stored values; the Governor does not read them (see [ParamController](./ParamController.md)).
- `getEconomicParameters(communityId)` returns `(investorShareCapBps, workShareBps, feeOnWithdraw, backingAssets)`.

## 🛡️ Security Features

### Authority model

- Every restricted registry function requires `ADMIN_ROLE` in the AccessManager of the community it changes. Two communities share no admin authority, and there is no global-admin override.
- Who holds the role does not matter to the contract: a wallet while the community is Admin-managed, the community timelock once it is Governance-managed. A registered timelock has no authority by itself.
- The handoff to governance only moves `ADMIN_ROLE` in the AccessManager. Nothing changes in the registry.

### Input validation

- Community must exist (`communityId` between 1 and the last assigned id).
- Module addresses: non-zero and with code (single and batch paths).
- Parent: exists, active, not itself.
- AccessManager: has code and recognizes the caller as admin.

### Pausing

The registry itself is not pausable. Fund-handling modules are individually pausable by a restricted `pause()`/`unpause()` (RevenueRouter, TreasuryAdapter, Marketplace, HousingManager, CommerceDisputes, InvestmentCohortManager, CohortRegistry, WorkOffers). StoreCatalog holds no funds and has its own pause, which stops new offers. Pausing does not move funds by itself.

## 🔗 Integration Points

```solidity
// Resolve a module for a community
ICommunityRegistry.ModuleAddresses memory m = registry.getCommunityModules(communityId);

// Role checks used by ParamController and RequestHub
registry.hasCommunityRole(communityId, Roles.ADMIN_ROLE, user);
registry.hasCommunityRole(communityId, Roles.COMMUNITY_MODERATOR_ROLE, user);
```

## 🎛️ Configuration Examples

### Register a community

```solidity
uint256 communityId = registry.registerCommunity(
    "DeveloperDAO",
    "Community for Web3 developers",
    "ipfs://QmCommunityMetadata...",
    0, // no parent community
    accessManager // of this community; the caller is admin in it
);
// Governance and economic defaults are not set here: call initializeDefaultParameters(communityId)
// or use bootstrapCommunity, which configures ParamController in the same transaction.
```

### Grouping under a parent

```solidity
uint256 childId = registry.registerCommunity("Developer Chapter", "Subcommunity", "ipfs://QmChild...", parentId, childAccessManager);
// Called by an admin of the parent community
registry.setParentApproval(childId, true);
```

### Handoff to governance

```solidity
// On the AccessManager of the community, by its current admin
accessManager.grantRole(Roles.ADMIN_ROLE, timelock, 0);
accessManager.revokeRole(Roles.ADMIN_ROLE, creator);
```

## 🚀 Planned

> **Planned:** community templates and transitions are not implemented.

---

The CommunityRegistry gives every community a verifiable module map under the authority of its own AccessManager, while keeping policy values in ParamController.
