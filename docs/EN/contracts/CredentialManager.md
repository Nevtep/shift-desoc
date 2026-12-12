# CredentialManager Contract

The CredentialManager contract handles credential type-scoped credential applications with designated verifier approval and governance-only revocation. It manages the complete lifecycle from credential type definition through credential issuance.

## 🎯 Purpose & Role

The CredentialManager serves as the **credential issuance engine** that:

- Allows governance/moderators to define credential types and training programs
- Enables community members to apply for credentials upon credential type completion
- Coordinates with designated verifiers (e.g., instructors) for approval
- Issues CREDENTIAL subtype SBTs via ValuableActionRegistry
- Supports governance-only revocation for misconduct

Unlike Engagements (which uses M-of-N juror panels), CredentialManager uses **single designated verifiers** per credential type—typically the instructor or certifying authority.

## 🏗️ Core Architecture

### Credential type Definition

Credential types represent certifiable programs that can issue credentials:

```solidity
struct Course {
    uint256 communityId;    // Community scope
    address verifier;       // Designated approver (instructor/certifier)
    bool active;            // Whether new applications accepted
    bool exists;            // Course has been defined
}
```

**Key Properties**:
- Each credential type has exactly one designated verifier
- Credential types are identified by `bytes32 courseId` (hash of credential type name/identifier)
- Governance or moderators can activate/deactivate credential types
- Credential type parameters are immutable after creation

### Credential Application

Applications track the credential issuance workflow:

```solidity
struct CredentialApplication {
    address applicant;      // Person requesting credential
    bytes32 courseId;       // Which course
    uint256 communityId;    // Community scope
    uint8 status;           // 1=pending, 2=approved, 3=revoked
    uint256 tokenId;        // SBT token ID (after approval)
}
```

**Status Values**:
| Status | Value | Meaning |
|--------|-------|---------|
| `STATUS_PENDING` | 1 | Application submitted, awaiting approval |
| `STATUS_APPROVED` | 2 | Credential issued, SBT minted |
| `STATUS_REVOKED` | 3 | Credential revoked by governance |

## ⚙️ Key Functions & Logic

### Credential type Management

#### `defineCourse(bytes32 courseId, uint256 communityId, address verifier, bool active)`

**Purpose**: Create a new credential type that can issue credentials.

**Access**: Governance or moderators only.

**Process**:
1. Validate credential typeId is not empty
2. Validate communityId is valid
3. Validate verifier address is not zero
4. Ensure credential type doesn't already exist
5. Store credential type configuration

```solidity
function defineCourse(bytes32 courseId, uint256 communityId, address verifier, bool active)
    external onlyGovOrModerator
{
    if (courseId == bytes32(0)) revert Errors.InvalidInput("Missing courseId");
    if (communityId == 0) revert Errors.InvalidInput("Invalid communityId");
    if (verifier == address(0)) revert Errors.ZeroAddress();
    if (courses[courseId].exists) revert Errors.InvalidInput("Course already exists");

    courses[courseId] = Course({
        communityId: communityId,
        verifier: verifier,
        active: active,
        exists: true
    });

    emit CourseDefined(courseId, communityId, verifier, active);
}
```

#### `setCourseActive(bytes32 courseId, bool active)`

**Purpose**: Enable or disable new applications for a credential type.

**Access**: Governance or moderators only.

### Application Flow

#### `applyForCredential(bytes32 courseId, bytes calldata evidence)`

**Purpose**: Submit an application for credential type credential.

**Returns**: `appId` - Application identifier

**Validations**:
- Credential type must exist and be active
- Applicant must not already have this credential
- Applicant must not have a pending application

```solidity
function applyForCredential(bytes32 courseId, bytes calldata evidence) 
    external returns (uint256 appId) 
{
    Course memory course = courses[courseId];
    if (!course.exists) revert Errors.InvalidInput("Unknown courseId");
    if (!course.active) revert Errors.InvalidInput("Course inactive");
    if (hasCredential[courseId][msg.sender]) 
        revert Errors.InvalidInput("Credential already issued");
    if (pendingApplicationId[courseId][msg.sender] != 0) 
        revert Errors.InvalidInput("Application already pending");

    appId = nextAppId++;
    applications[appId] = CredentialApplication({
        applicant: msg.sender,
        courseId: courseId,
        communityId: course.communityId,
        status: STATUS_PENDING,
        tokenId: 0
    });

    pendingApplicationId[courseId][msg.sender] = appId;
    emit CredentialApplied(appId, msg.sender, courseId, course.communityId);
}
```

#### `approveApplication(uint256 appId)`

**Purpose**: Verifier approves application and mints CREDENTIAL SBT.

**Returns**: `tokenId` - Minted SBT token ID

**Access**: Credential type verifier or governance only.

```solidity
function approveApplication(uint256 appId) external returns (uint256 tokenId) {
    CredentialApplication storage application = applications[appId];
    if (application.status != STATUS_PENDING) 
        revert Errors.InvalidInput("Application not pending");
    
    Course memory course = courses[application.courseId];
    if (msg.sender != course.verifier && msg.sender != governance) {
        revert Errors.NotAuthorized(msg.sender);
    }
    
    // Issue CREDENTIAL SBT via ValuableActionRegistry
    bytes memory metadata = abi.encode(application.courseId, appId);
    tokenId = valuableActionRegistry.issueEngagement(
        course.communityId,
        application.applicant,
        Types.EngagementSubtype.CREDENTIAL,
        application.courseId,
        metadata
    );

    application.status = STATUS_APPROVED;
    application.tokenId = tokenId;
    hasCredential[application.courseId][application.applicant] = true;
    pendingApplicationId[application.courseId][application.applicant] = 0;
    
    emit CredentialIssued(appId, tokenId, application.applicant, 
        application.courseId, course.communityId);
}
```

### Revocation

#### `revokeCredential(uint256 tokenId, bytes32 courseId, bytes calldata reason)`

**Purpose**: Governance revokes a credential for misconduct.

**Access**: Governance only.

**Process**:
1. Validate token is a CREDENTIAL type
2. Validate token matches the specified credential type
3. Validate token hasn't already been closed
4. Mark token as ended via SBT contract
5. Update application status to REVOKED
6. Store revocation metadata

```solidity
function revokeCredential(uint256 tokenId, bytes32 courseId, bytes calldata reason) 
    external onlyGovernance 
{
    ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
    if (data.kind != ValuableActionSBT.TokenKind.CREDENTIAL) 
        revert Errors.InvalidInput("Not a credential token");
    if (data.actionTypeId != courseId) 
        revert Errors.InvalidInput("Course mismatch");
    if (data.endedAt != 0) 
        revert Errors.InvalidInput("Credential already closed");

    sbt.setEndedAt(tokenId, uint64(block.timestamp));
    revocationMetadata[tokenId] = abi.encode(courseId, reason);

    uint256 appId = applicationIdByToken[tokenId];
    if (appId != 0) {
        applications[appId].status = STATUS_REVOKED;
    }

    emit CredentialRevoked(tokenId, courseId, sbt.ownerOf(tokenId), reason);
}
```

## 👥 Community Membership

Membership in a community is holding an **active Community Member credential** (credential type id `community-member`, `CredentialManager.MEMBER_COURSE`). It carries no voting power: governance power is still earned through verified work.

- `isMember(address)` / `memberTokenId(address)`: on-chain membership check for apps. Revoking the credential makes `isMember` false and lets the wallet apply again.
- `grantCredential(courseId, applicant)` (approver role): issues a credential without a prior application, resolving any pending one. Used by invitations and bootstrap admission.
- **Join by request**: the wallet calls `applyForCredential("community-member")` and a moderator calls `approveApplication`.
- **Join by invitation**: `MembershipInvites.invite(wallet)` by a member, then `accept()` by the invitee. Invites expire (`MEMBER_INVITE_TTL`, default 7 days), each member has a pending-invite limit (`MEMBER_MAX_PENDING_INVITES`, default 5), both read from ParamController, and an invite dies if the inviter loses membership.

### Member bootstrap at deploy time (SHI-236)

A freshly deployed community must already have its first members. While the deployer still holds AccessManager `ADMIN_ROLE` (before any governance handoff, in both authority modes) the deploy flow:

1. defines the `community-member` credential type (`defineCourse`, verifier = founder),
2. borrows `CREDENTIAL_MANAGER_APPROVER_ROLE`, calls `grantCredential` for the deployer and for every founder wallet, and gives the role back.

Scripts do it in `ensureCommunityMembers` (`scripts/hardhat/community-deploy-lib.ts`); the wizard does it through `BootstrapCoordinator.bootstrapMembership` (one call per wallet, idempotent). Verification asserts that the type exists and the deployer is a member.

**Fixing a community deployed before SHI-236**: run `scripts/hardhat/backfill-community-members.ts` (`MEMBERS=0xA,0xB`). If the signer still holds ADMIN it sends the transactions; if the community is governance-managed it only prints a Governor proposal payload (define the type, grant the approver role to the timelock, `grantCredential` per wallet, revoke the role).

> Naming: the UI and docs say **credential type**. On-chain identifiers keep the original `course` naming (`defineCourse`, `courseId`, `MEMBER_COURSE`, `setCourseActive`).

## 🛡️ Security Features

### Access Control

| Function | Access |
|----------|--------|
| `defineCourse` | Governance or moderators |
| `setCourseActive` | Governance or moderators |
| `applyForCredential` | Any community member |
| `approveApplication` | Designated verifier or governance |
| `revokeCredential` | Governance only |
| `setModerator` | Governance only |

### Duplicate Prevention

- Cannot apply if already holding the credential
- Cannot apply if application already pending
- Cannot define credential type if credential typeId already exists

### Immutability

- Credential type parameters cannot be changed after creation
- Issued credentials are permanent (revocation marks end, doesn't delete)
- Application history preserved for audit trail

## 🔗 Integration Points

### ValuableActionRegistry

- Issues CREDENTIAL SBTs via `issueEngagement()`
- Passes community ID, recipient, subtype, action type ID, and metadata

### ValuableActionSBT

- Queries token data for revocation validation
- Sets `endedAt` timestamp on revocation

### CommunityRegistry

- Validates community IDs
- Provides community context for credentials

## 📊 Events

```solidity
event CourseDefined(
    bytes32 indexed courseId, 
    uint256 indexed communityId, 
    address indexed verifier, 
    bool active
);

event CourseActivationUpdated(bytes32 indexed courseId, bool active);

event CredentialApplied(
    uint256 indexed appId, 
    address indexed applicant, 
    bytes32 indexed courseId, 
    uint256 communityId
);

event CredentialIssued(
    uint256 indexed appId,
    uint256 indexed tokenId,
    address indexed applicant,
    bytes32 courseId,
    uint256 communityId
);

event CredentialRevoked(
    uint256 indexed tokenId, 
    bytes32 indexed courseId, 
    address indexed applicant, 
    bytes metadata
);
```

## 🎛️ Configuration & Governance

### Admin Functions

- `setModerator(address account, bool status)` — Grant/revoke moderator role
- `updateGovernance(address newGovernance)` — Transfer governance control

### Querying

- `getCourse(bytes32 courseId)` — Get credential type configuration
- `getApplication(uint256 appId)` — Get application details
- `hasCredential[courseId][user]` — Check if user holds credential
- `pendingApplicationId[courseId][user]` — Check for pending application

---

The CredentialManager provides a streamlined path from credential type completion to verifiable on-chain credentials, enabling communities to certify training, skills, and achievements with designated authority approval and full audit trails.
