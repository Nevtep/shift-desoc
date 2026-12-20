# PositionManager Contract

The PositionManager contract manages position definitions, applications, assignments, and closures for ongoing community roles. It coordinates with RevenueRouter for revenue participation and mints ROLE SBTs when positions close successfully.

## 🎯 Purpose & Role

The PositionManager serves as the **position lifecycle coordinator** that:

- Lets governance (through the AccessManager) define position types with point values
- Lets any wallet apply for a position, and lets applicants withdraw while pending; governance approves or rejects
- Coordinates position assignments with revenue participation registration
- Manages position closure with three possible outcomes (SUCCESS, NEUTRAL, NEGATIVE)
- Mints ROLE Engagement SBTs for successfully completed positions

Unlike one-shot Engagements, positions represent **ongoing operational roles** with continuous responsibilities and revenue participation.

## 🏗️ Core Architecture

### Position Type Definition

Position types define available roles within a community:

```solidity
struct PositionType {
    bytes32 roleTypeId;     // Unique identifier for this role type
    uint32 points;          // Contribution points (affects revenue share)
    bool active;            // Whether new applications accepted
}
```

**Key Properties**:
- Points determine relative weight in revenue distribution
- Role type IDs are unique identifiers (hash of role name)
- Community scope is the contract's immutable `communityId`
- Governance controls activation status by calling `definePositionType` again with the same id (it overwrites)

### Position Application

Applications track the assignment workflow:

```solidity
struct PositionApplication {
    address applicant;          // Person requesting position
    bytes32 roleTypeId;         // Which position type
    bytes evidence;             // Supporting documentation
    uint8 status;               // 1=pending, 2=approved, 3=rejected, 4=withdrawn
    uint256 positionTokenId;    // POSITION SBT (after approval)
}
```

Position approval is separate from credential approval: a credential course verifier has no power over positions, and positions have no pending-application de-duplication (a wallet can hold several pending applications).

### Close Outcomes

When a position ends, it must be closed with an explicit outcome:

```solidity
enum CloseOutcome {
    SUCCESS,    // Successful completion → ROLE SBT minted
    NEUTRAL,    // Mutual agreement → No automatic SBT
    NEGATIVE    // Misconduct/removal → No SBT
}
```

| Outcome | Examples | Result |
|---------|----------|--------|
| `SUCCESS` | End of contract, voluntary exit, role expiration | ROLE Engagement SBT minted |
| `NEUTRAL` | Reorganization, scope change, mutual agreement | No automatic SBT |
| `NEGATIVE` | Misconduct, emergency removal, slashing | No SBT (revocation only) |

## ⚙️ Key Functions & Logic

### Position Type Management

#### `definePositionType(bytes32 roleTypeId, uint32 points, bool active, uint256 membershipGrant)`

**Purpose**: Create (or overwrite) a position type for the community.

**Access**: Restricted (AccessManager `ADMIN`, i.e. governance).

**Validations**: `roleTypeId` is not empty; `points` is not zero. Emits `PositionTypeDefined(roleTypeId, communityId, points, active)`.

**Membership grant**: `membershipGrant` is how many MembershipTokens the holder receives when a position of this type is assigned (`0` = none), in units with 18 decimals: `10e18` is 10 tokens, the same as an action with a reward of `10`. The points set the position's share of revenue; the grant sets its voting weight. The two are independent. Redefining a type replaces the grant.

**On assignment**: `approveApplication` and `appoint` mint the grant to the holder through the MembershipToken. A mint the token refuses (holdings cap, supply cap) never blocks the assignment: the position is still issued and the event `PositionMembershipSkipped` records it. A successful mint emits `PositionMembershipGranted`. Closing a position takes nothing back. The PositionManager holds `MEMBERSHIP_TOKEN_MINTER_ROLE` for this.

### Holder cap

`setPositionTypeCap(roleTypeId, cap)` (restricted, AccessManager `ADMIN`) limits how many open positions of a type may exist; `0` means no limit, and lowering it closes none. While a type is full, `applyForPosition`, `approveApplication` and `appoint` revert with `Position type full`. Applications filed before it filled stay pending: they can be approved once a position closes, rejected or withdrawn.

### Application Flow

#### `applyForPosition(bytes32 roleTypeId, bytes calldata evidence)`

**Purpose**: Submit an application for a position.

**Returns**: `appId` - Application identifier

**Access**: Open to any wallet. The position type must exist, be active and not be full (see `setPositionTypeCap`). Emits `PositionApplied(appId, applicant, roleTypeId, communityId)`.

#### `approveApplication(uint256 appId, bytes calldata metadata)`

**Purpose**: Approve application, mint the POSITION SBT, and register it with the RevenueRouter.

**Returns**: `positionTokenId` - Minted POSITION SBT token ID

**Access**: Restricted (AccessManager `ADMIN`, i.e. governance). Not available to credential course verifiers.

**Process**: the application must be pending and its position type must exist, be active and not be full; `valuableActionRegistry.issuePosition(applicant, roleTypeId, points, metadata)` mints the token; `revenueRouter.registerPosition(positionTokenId)` is called (the RevenueRouter must be set or the call reverts); status becomes approved; emits `PositionAssigned`.

#### `rejectApplication(uint256 appId, bytes calldata reason)`

**Purpose**: Reject a pending application (status 3). Emits `PositionRejected(appId, applicant, roleTypeId, reason)`.

**Access**: Restricted, same gate as `approveApplication` (`ADMIN`).

#### `withdrawApplication(uint256 appId)`

**Purpose**: The applicant withdraws their own pending application (status 4). Emits `PositionWithdrawn(appId, applicant, roleTypeId)`.

**Access**: Applicant only, only while pending.

### Position Closure

#### `closePosition(uint256 positionTokenId, CloseOutcome outcome, bytes calldata evidenceOrMetadata)`

**Purpose**: End a position and optionally mint ROLE SBT for successful completion.

**Returns**: `roleTokenId` - Minted ROLE SBT token ID (only for SUCCESS outcome)

**Access**: Restricted (AccessManager `ADMIN`, i.e. governance).

**Process**: the token must be a POSITION token that is not yet closed; the registry closes it (`closePositionToken`); `revenueRouter.unregisterPosition(positionTokenId)` ends revenue participation (the RevenueRouter must be set); only on `SUCCESS` does the registry issue a ROLE SBT (`issueRoleFromPosition`). Emits `PositionClosed`.

## 🛡️ Security Features

### Access Control

| Function | Access |
|----------|--------|
| `definePositionType` | AccessManager `ADMIN` (governance) |
| `applyForPosition` | Any wallet |
| `approveApplication` | AccessManager `ADMIN` |
| `rejectApplication` | AccessManager `ADMIN` |
| `withdrawApplication` | The applicant, while pending |
| `closePosition` | AccessManager `ADMIN` |
| `setRevenueRouter` | AccessManager `ADMIN` |

There is no moderator list and no `updateGovernance` here; authority comes from the AccessManager. A position exists only after governance calls `approveApplication`.

### Position Lifecycle Integrity

- Positions can only be closed once (`endedAt != 0` check)
- Revenue participation automatically starts on approval
- Revenue participation automatically ends on closure
- ROLE SBT only minted for SUCCESS outcome (reputation earned, not automatic)

### Revenue Router Integration

- `registerPosition()` called on approval — starts revenue participation
- `unregisterPosition()` called on closure — ends revenue participation
- RevenueRouter must be set before positions can be approved

## 🔗 Integration Points

### ValuableActionRegistry

- Issues POSITION SBTs via `issuePosition()`
- Closes position tokens via `closePositionToken()`
- Issues ROLE SBTs via `issueRoleFromPosition()` (SUCCESS only)

### ValuableActionSBT

- Queries token data for position validation
- Provides owner lookup for closed positions

### RevenueRouter

- Registers positions for revenue participation
- Unregisters positions on closure
- Accounts revenue to active positions pro rata to their points (pull-based claims; see RevenueRouter)

## 📊 Events

```solidity
event PositionTypeDefined(
    bytes32 indexed roleTypeId, 
    uint256 indexed communityId,
    uint32 points, 
    bool active,
    uint256 membershipGrant
);

event PositionApplied(
    uint256 indexed appId, 
    address indexed applicant, 
    bytes32 indexed roleTypeId, 
    uint256 communityId
);

event PositionAssigned(
    uint256 indexed appId, 
    address indexed applicant, 
    uint256 indexed positionTokenId
);

event PositionClosed(
    uint256 indexed positionTokenId,
    address indexed holder,
    CloseOutcome outcome,
    uint64 endedAt,
    uint256 roleTokenId  // 0 if not SUCCESS
);

event RevenueRouterUpdated(address indexed router);
event PositionRejected(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId, bytes reason);
event PositionWithdrawn(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId);
```

## 📈 Economic Model

### Revenue Participation

While a position is active:
1. The position's points are registered in the RevenueRouter
2. Revenue allocated to positions is shared pro rata, `position.points / totalActivePositionPoints`
3. Holders claim their accounted amount from the RevenueRouter (pull-based accounting, not automatic push distribution)

Amounts depend on the community's revenue; nothing here guarantees any payout.

### Points System

- Points assigned when position type is defined
- Higher points = larger revenue share
- Points also recorded in ROLE SBT for historical reputation

### Position Value

```
Active Position:
  - POSITION SBT (non-transferable credential)
  - Revenue participation (pro rata to points, claimed from the RevenueRouter)
  - Community responsibilities

After SUCCESS Closure:
  - ROLE SBT (permanent reputation record)
  - No more revenue participation
  - Historical contribution documented
```

## 🎛️ Configuration & Governance

### Admin Functions

- `setRevenueRouter(address router)` — Configure revenue integration (restricted, reverts on zero address)

### Querying

- `positionTypes[roleTypeId]` — Get position type configuration
- `applications[appId]` — Get application details

---

The PositionManager provides complete lifecycle management for ongoing community roles, ensuring that active contributions are rewarded through revenue participation while successful completions are permanently recorded as verifiable credentials via ROLE SBTs.
