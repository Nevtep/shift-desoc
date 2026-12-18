# ProjectFactory Contract

## 🎯 Purpose & Role

ProjectFactory is a **visibility registry for community projects**: it gives a project (for example a community hen house or a shared workshop) a public record with its content, its goal, its status and a link to the valuable-action collection that belongs to it. Investor cohorts and store offers point to a project by its id; the project does not point back.

It holds **no funds, no escrow and no milestone logic**. Investing in a project goes through cohorts (see [InvestmentCohortManager](InvestmentCohortManager.md) and [CohortRegistry](CohortRegistry.md)), and nothing here promises returns. One ProjectFactory is deployed per community (constructor `(manager, communityId)`, `communityId` is immutable).

Status: implemented (code: `contracts/modules/ProjectFactory.sol`). Not a crowdfunding contract.

## 🏗️ Core Architecture

```solidity
enum ProjectStatus { Draft, Active, Completed, Cancelled }

struct Project {
    address creator;        // the caller that registered it (admin or timelock)
    string cid;             // IPFS content identifier of the project description
    address token1155;      // optional valuable-action / NFT collection, address(0) = none
    bool active;            // always equals status == Active
    uint256 communityId;
    uint256 goal;           // informational target in the payment token's smallest unit, 0 = unspecified
    ProjectStatus status;
}

mapping(uint256 => Project) public projects;   // getter returns the 7 fields (the first five keep their positions)
uint256 public lastId;
// up to 8 links per project (MAX_LINKS), each at most 256 bytes (MAX_LINK_BYTES), via getProject
```

`goal` is informational; nothing tracks funding against it.

## ⚙️ Key Functions & Logic

All writes are `restricted` (AccessManager ADMIN): the admin in Admin-managed mode, the community timelock in Governance-managed mode. A random wallet reverts with `AccessManagedUnauthorized`. There is no new role.

- `create(cid, token1155, goal, links, initialStatus)`: registers a project; `initialStatus` must be `Draft` or `Active`. The old two-argument `create(cid, token1155)` no longer exists. Requires a non-empty `cid`, a `token1155` that is zero or a contract, and valid links. Emits `ProjectCreated(id, creator, cid, token1155, communityId)` and `ProjectDetailsSet(id, cid, token1155, goal, links, status)`.
- `updateProject(id, cid, token1155, goal, links)`: only for `Draft` or `Active` projects; emits `ProjectDetailsSet`.
- `setProjectStatus(id, next)`: allowed transitions are `Draft -> Active`, `Draft -> Cancelled`, `Active -> Completed`, `Active -> Cancelled`; `Completed` and `Cancelled` are terminal (`InvalidInput("Invalid status transition")` otherwise). Emits `ProjectStatusChanged(id, old, new)`.
- `getProject(id)`: returns the project and its links; an unknown id reverts `InvalidInput("Unknown project")`.

## 🛡️ Security Features

- Only the community authority path can register or change projects; the registry cannot move funds.
- Bounded storage: at most 8 links of 256 bytes each.
- The status machine prevents reopening a completed or cancelled project; project history stays visible through events.
- The deploy access matrix lists ProjectFactory as not explicitly wired, so its restricted functions use the AccessManager default (ADMIN); see [Access Role Matrix](../guides/Access-Role-Matrix.md).

ProjectFactory is not part of the pause switch (SHI-284): it handles no funds.

## 🔗 Integration Points

- **Cohorts**: a cohort declares a `projectId` when its round is created, or none when it covers the whole venture. A project can have several cohorts. Funding, recovery and release rules live in the cohort contracts.
- **Store offers**: an offer in StoreCatalog carries a `projectId`; its sales pay that project's cohorts and the general ones. Closing or cancelling a project does not change what its investors are owed.
- **Valuable actions / collections**: `token1155` links an optional collection of the project.
- **Indexer and Manager**: the indexer projects `ProjectCreated`, `ProjectDetailsSet` and `ProjectStatusChanged`; the Manager projects panel creates projects with the five-argument `create` and changes status with `setProjectStatus`. The Manager has no form for `updateProject`.

> **Not built:** projects do not automatically spawn store offers, housing units or cohorts. One governance proposal can create a project and open its round.

> **Funds:** milestone-based release of invested capital exists in the rounds of [InvestmentCohortManager](InvestmentCohortManager.md), not in this registry. Nothing in ProjectFactory holds or releases funds.

## 🎛️ Configuration Example

```solidity
// Governance proposal, or the admin in Admin-managed mode
string[] memory links = new string[](1);
links[0] = "ipfs://<project-site>";

uint256 id = projectFactory.create(
    "ipfs://<project-description>",   // cid
    address(0),                       // no collection
    50_000e6,                         // informational goal in USDC units
    links,
    ProjectFactory.ProjectStatus.Draft
);

projectFactory.setProjectStatus(id, ProjectFactory.ProjectStatus.Active);
```

## 📈 What this registry is not

- It is not a funding vehicle: there is no deposit, no investor token minted here and no revenue sharing.
- It is not a guarantee of any outcome: a project's `goal` and `status` are data published by the community, not promises of return. Capital placed in cohorts is at risk.
