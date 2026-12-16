# ValuableActionRegistry Contract

The ValuableActionRegistry serves as the central configuration hub for defining **Valuable Actions** - specific types of work that communities recognize as valuable and worth verifying within the Shift DeSoc ecosystem. It defines the parameters, requirements, and verification logic for different categories of community contributions.

## 🎯 Purpose & Role

The ValuableActionRegistry acts as a **democratic work definition system** that allows communities to define:

- What specific types of work can be submitted for verification
- How many peer verifiers are required for each Valuable Action
- What evidence standards prove legitimate completion
- Reward and verification parameters

**Core Concept**: Communities create "Valuable Actions" that define how specific types of contribution translate into governance weight (MembershipToken) and on-chain, publicly readable records (soulbound tokens). One registry instance serves one community: `communityId` is an immutable set at deployment, and the community admin (governance, or the deployer admin before handoff) controls it through the AccessManager.

## 🏗️ Core Architecture

### ValuableAction Structure

```solidity
struct ValuableAction {
    uint32 membershipTokenReward;   // MembershipToken amount minted on completion (must be > 0)
    uint32 communityTokenReward;    // stored but not consumed (see note)
    uint32 investorSBTReward;       // stored but not consumed
    ActionCategory category;        // ENGAGEMENT_ONE_SHOT, POSITION_ASSIGNMENT, INVESTMENT, CREDENTIAL
    bytes32 roleTypeId;             // default role/position type (POSITION_ASSIGNMENT)
    uint32 positionPoints;          // default points for position assignments
    VerifierPolicy verifierPolicy;  // NONE, FIXED, ROLE_BASED, JURY, MULTISIG
    bytes32 metadataSchemaId;       // metadata schema identifier
    uint32 jurorsMin;               // M in M-of-N (must be > 0 and <= panelSize)
    uint32 panelSize;               // N in M-of-N (must be > 0)
    uint32 verifyWindow;            // time limit for verification, seconds (must be > 0)
    uint32 verifierRewardWeight;    // stored but not consumed
    uint32 slashVerifierBps;        // stored but not consumed (validated <= 10000)
    uint32 cooldownPeriod;          // minimum time between approved engagements (must be > 0)
    uint32 maxConcurrent;           // maximum pending engagements per person
    bool revocable;                 // can governance revoke the resulting engagement
    uint32 evidenceTypes;           // bitmask of required evidence formats
    uint256 proposalThreshold;      // stored, not enforced here (member proposals check membership)
    address proposer;               // who proposed it
    string evidenceSpecCID;         // IPFS hash of evidence requirements (must be non-empty)
    string titleTemplate;           // template for engagement titles
    bytes32[] automationRules;      // integration hooks (stored)
    uint64 activationDelay;         // reserved, not enforced
    uint64 deprecationWarning;      // reserved, not enforced
}
```

There are no `requiresGovernanceApproval` or `founderVerified` fields: every action starts pending and becomes active only through `activateFromGovernance` (the authority path or governance).

**Which fields do something today.** Engagements reads `membershipTokenReward`, `jurorsMin`, `panelSize`, `verifyWindow`, `cooldownPeriod`, `maxConcurrent`, `revocable` and `category`. `communityTokenReward` (the community token is always 1:1 backed, so it cannot be a reward), `investorSBTReward`, `verifierRewardWeight` and `slashVerifierBps` are stored but not consumed: verifier credit comes from the "verify engagements" action (Engagements), and sanctions are governance decisions without staking.

> **Planned ([SHI-306](https://linear.app/phantom-cortex/issue/SHI-306)):** `activationDelay` and `deprecationWarning` are stored but not enforced; governance guards on activation timing and auto-deprecation are not implemented.

### Design Philosophy

The ValuableActionRegistry follows these key principles:

1. **Democratic Definition**: Communities decide what work is valuable through governance
2. **Reward Integration**: Each Valuable Action defines the MembershipToken reward and the verification parameters
3. **Bootstrap Path**: The authority path (founder whitelist plus BootstrapCoordinator) lets a new community seed its first actions without waiting for a governance vote
4. **Evidence Standards**: IPFS-based specifications ensure transparent work requirements

## ⚙️ Key Functions

### Valuable Action Management

#### `proposeValuableAction(Types.ValuableAction calldata params)`

**Purpose**: Any community member proposes a Valuable Action. The call only creates a **pending** action; governance then needs exactly one proposal that calls `activateFromGovernance` for it. One Valuable Action = one governance proposal.

**Who can call it**: any wallet holding the community member credential (SBT): `CredentialManager.isMember(msg.sender)`, with the CredentialManager read from the community's module addresses (checked in the contract; no AccessManager role). Membership is the SBT only: join = member SBT (bootstrap, invitations, join requests), governance power = MembershipToken. A MembershipToken balance neither grants nor is required for proposing, so an invited member with zero tokens can propose. A caller without the credential reverts with `NotAuthorized(msg.sender)`. If the credential is later revoked, the member cannot propose again, but their pending actions stay cancelable by them (and by anyone after expiry, or by governance rejection). It is no longer `restricted` and no longer `payable`.

**Spam bounds** (read from ParamController per community, defaults apply when the key is unset or 0; no deposit):

| ParamController key | Default | Meaning |
| --- | --- | --- |
| `VALUABLE_ACTION_PENDING_CAP` | 3 | Maximum pending actions per proposer |
| `VALUABLE_ACTION_PENDING_EXPIRY` | 30 days | Lifetime of a pending action before it can no longer be activated |

**Process**:

1. Checks the caller holds the member SBT and is under the pending cap
2. Validates all parameters
3. Assigns the next ID, derives the proposal ref as `keccak256(abi.encode(block.chainid, address(this), id))` (stored in `pendingValuableActions(id)` and marked used; the caller supplies no ref, so no member can pre-empt another proposer or an authority/bootstrap ref), stores the params (immutable until activation; `update` stays restricted) and records proposer and expiry
4. Emits `ValuableActionCreated` (unchanged event)

#### `proposeValuableActionByAuthority(Types.ValuableAction calldata params, bytes32 proposalRef)`

Read the derived ref back with `pendingValuableActions(id)` and pass it to `activateFromGovernance`.

**Restricted** path for the community authority (admin in admin-managed mode, timelock in governance-managed mode) and for `BootstrapCoordinator`. No member check, no cap and no expiry; used for bootstrap actions and when the authority itself proposes. This is the only path where the caller chooses an explicit, single-use `proposalRef`.

#### `cancelPendingValuableAction(uint256 id)` / `rejectPendingValuableAction(uint256 id)`

- The proposer can cancel their own pending action at any time; anyone can cancel it once it expired (`ValuableActionPendingCancelled`).
- Governance (restricted) can reject a pending action (`ValuableActionPendingRejected`).
- Both free the proposer's pending slot. The `proposalRef` stays used.
- `activateFromGovernance` reverts with `Pending action expired` once the expiry passed.

#### `update(uint256 id, Types.ValuableAction calldata params)`

**Purpose**: Modifies an active Valuable Action's parameters.

**Security**:

- Restricted through the AccessManager (`ADMIN`, i.e. governance); the registry's `isModerator` flag is recorded but not used as an authorization check
- Validates all parameters before applying changes
- Only active actions can be updated

### State Management

#### `deactivate(uint256 id)`

**Purpose**: Disable Valuable Actions without deletion, preventing new engagements.

**Use Cases**:

- Temporarily disable problematic work categories
- Seasonal work types (disable during off-seasons)
- Emergency response to discovered issues or exploitation

#### `activateFromGovernance(uint256 valuableActionId, bytes32 proposalRef)`

**Purpose**: Activate a pending Valuable Action after governance approval.

**Security**: Restricted (`ADMIN`). The `proposalRef` must match the one stored when the action was proposed, a zero ref is rejected, and an expired pending action reverts with `Pending action expired`.

## 🛡️ Security Features

### Input Validation

```solidity
function _validateValuableAction(Types.ValuableAction calldata params) internal pure {
    // Ensure meaningful rewards
    if (params.membershipTokenReward == 0) revert Errors.InvalidInput("MembershipToken reward cannot be zero");

    // M-of-N validation: M must be achievable with N
    if (params.jurorsMin > params.panelSize) {
        revert Errors.InvalidInput("Minimum jurors cannot exceed panel size");
    }

    // Time windows must be reasonable
    if (params.verifyWindow == 0) revert Errors.InvalidInput("Verify window cannot be zero");
    if (params.slashVerifierBps > 10000) revert Errors.InvalidInput("Slash rate cannot exceed 100%");

    // Panel and cooldown
    if (params.jurorsMin == 0) revert Errors.InvalidInput("Minimum jurors cannot be zero");
    if (params.panelSize == 0) revert Errors.InvalidInput("Panel size cannot be zero");
    if (params.cooldownPeriod == 0) revert Errors.InvalidInput("Cooldown period cannot be zero");

    // Evidence requirements
    if (bytes(params.evidenceSpecCID).length == 0) {
        revert Errors.InvalidInput("Evidence spec CID cannot be empty");
    }
}
```

### Access Control

- **AccessManager (`ADMIN`, governance)**: `update`, `deactivate`, `activateFromGovernance`, `rejectPendingValuableAction`, `proposeValuableActionByAuthority`, `addFounder`, `setValuableActionSBT`, `setIssuancePaused`, `setIssuanceModule`, community narrowing switches. `setModerator` is a separate restricted selector (`VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE`).
- **Issuer role (`VALUABLE_ACTION_REGISTRY_ISSUER_ROLE`)**: `issueEngagement`, `issueVerifiedEngagement`, `issuePosition`, `issueInvestment`, `closePositionToken`, `issueRoleFromPosition`; held by the issuing modules (Engagements, CredentialManager, PositionManager, investment modules).
- **Members**: `proposeValuableAction`; the proposer, or anyone after expiry, for `cancelPendingValuableAction`.
- **Public**: read-only access to all Valuable Action configurations

### Issuance Pause

`setIssuancePaused(true)` stops every registry issue function, including `issueVerifiedEngagement` used by Engagements (so approved engagements cannot mint SBTs while paused), and position closing.

### Bootstrap Path

- **Founder Whitelist**: `addFounder` records founders; BootstrapCoordinator checks `founderWhitelist(founder)` and `isIssuanceModule(requestHub)` before bootstrapping. The registry itself does not gate anything on the whitelist.
- **Community Scoped**: one registry per community; the founder list is that community's.

## 📊 Economic Model

### Rewards

Each approved engagement mints the action's `membershipTokenReward` (governance weight) and a typed soulbound record. The community token is never minted by actions: it is always 1:1 backed by USDC and cannot be a reward. Paying people money for ongoing roles goes through POSITIONS in PositionManager and the RevenueRouter waterfall.

### Verifier Incentives

`verifierRewardWeight` and `slashVerifierBps` are **not implemented behavior**. Verifier recognition is a governance-defined "verify engagements" ValuableAction claimed by jurors who matched the final outcome (see Engagements), and sanction without staking is removal or ban in VerifierElection.

> **Verifier accuracy reputation:** computed by the indexer and shown in the Manager; it is not stored on-chain.

## 🔄 Workflow Integration

### 1. Valuable Action Creation

```
Community Need → Governance Proposal → Vote → Timelock → ValuableAction Activated
Alternative: authority path (admin or BootstrapCoordinator) → proposeValuableActionByAuthority → activateFromGovernance
```

### 2. Work Submission Flow

```
Participant checks ValuableAction requirements → Submits engagement → Verification begins
```

### 3. Verification Parameter Usage

```
Engagements contract reads ValuableAction → Configures M-of-N verification → Selects jurors
```

### 4. Economic Integration

```
Approved Engagement → Mint MembershipToken reward → Mint typed ValuableActionSBT (via issueVerifiedEngagement)
```

## 📈 Advanced Features

### Evidence Specifications (IPFS)

Each Valuable Action references an IPFS document describing:

- Required proof of work completion
- Quality standards and acceptance criteria
- Submission format requirements
- Example evidence for clarity

### Bootstrap System

The founder whitelist supports community launch:

```solidity
function addFounder(address founder) external restricted;
function founderWhitelist(address founder) external view returns (bool);
function getCommunityFounders() external view returns (address[] memory);
```

### Governance Integration

**Pending System** for community-controlled Valuable Action approval:

```solidity
mapping(uint256 => bytes32) public pendingValuableActions; // valuableActionId => proposalRef
mapping(uint256 => address) public pendingProposer;       // member who proposed it (0 for authority proposals)
mapping(uint256 => uint64) public pendingExpiresAt;       // 0 = never expires
mapping(address => uint256) public pendingCountByProposer; // bounded by VALUABLE_ACTION_PENDING_CAP
```

### Query Functions

Essential getters for frontend integration:

- `getActiveValuableActions()` - All currently active Valuable Actions
- `getCommunityFounders()` - Founder list of this community
- `isValuableActionActive(uint256 id)` - Quick status check

## 🎛️ Configuration Examples

### Example parameter sets (illustrative only, not recommendations)

```solidity
// Code contribution: 3-of-5 panel, 3-day window, daily cooldown, revocable
membershipTokenReward: 2000, jurorsMin: 3, panelSize: 5, verifyWindow: 259200,
cooldownPeriod: 86400, maxConcurrent: 2, revocable: true, evidenceSpecCID: "Qm..."

// Moderation: 2-of-3 panel, 24-hour window, final decisions
membershipTokenReward: 300, jurorsMin: 2, panelSize: 3, verifyWindow: 86400,
cooldownPeriod: 3600, maxConcurrent: 5, revocable: false, evidenceSpecCID: "Qm..."
```

All other fields are set as in the struct above; `communityTokenReward`, `investorSBTReward`, `verifierRewardWeight` and `slashVerifierBps` can be 0 because nothing consumes them.

## 🔍 Frontend Integration

### Essential Getters

```solidity
// Check if a Valuable Action exists and is active
function isValuableActionActive(uint256 id) external view returns (bool)

// Get full configuration for UI display
function getValuableAction(uint256 id) external view returns (Types.ValuableAction memory)

// List all active Valuable Actions for selection UI
function getActiveValuableActions() external view returns (uint256[] memory)

// Community founder management
function getCommunityFounders() external view returns (address[] memory)
```

### Event Tracking

```solidity
event ValuableActionCreated(uint256 indexed id, Types.ValuableAction valuableAction, address indexed creator);
event ValuableActionActivated(uint256 indexed id, uint256 indexed proposalId);
event ValuableActionUpdated(uint256 indexed id, Types.ValuableAction valuableAction, address indexed updater);
event ValuableActionDeactivated(uint256 indexed id, address indexed deactivator);
event ValuableActionPendingCancelled(uint256 indexed id, address indexed caller);
event ValuableActionPendingRejected(uint256 indexed id, address indexed caller);
event ModeratorUpdated(address indexed account, bool isModerator, address indexed updater);
```

## � Usage Examples

### Bootstrap Valuable Action (authority path)

```solidity
// BootstrapCoordinator (or the admin) borrows the role for proposeValuableActionByAuthority and activateFromGovernance
proposeValuableActionByAuthority(params, bootstrapRef); // pending, no expiry
activateFromGovernance(id, bootstrapRef);               // active in the same transaction
```

### Member proposal and the single governance activation

```solidity
// Any member (holds the member SBT) proposes with their own wallet
uint256 id = proposeValuableAction(params); // pending, expires in 30 days by default
bytes32 proposalRef = pendingValuableActions(id); // derived on-chain

// Governance (timelock) activates it with ONE proposal
activateFromGovernance(id, proposalRef);

// Or the proposer withdraws it, or governance rejects it
cancelPendingValuableAction(id);
rejectPendingValuableAction(id); // restricted
```

ValuableActionRegistry lets each community define its own value system: members propose, governance activates, and issuance is gated and pausable.

---

_This documentation reflects the implemented contract (`contracts/modules/ValuableActionRegistry.sol`)._
