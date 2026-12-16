# CredentialManager Contract

The CredentialManager contract handles course-scoped credential applications with per-course verifier approval and governance-only revocation. One instance serves one community (`communityId` is an immutable set at deployment). It manages the complete lifecycle from credential type definition through issuance, rejection, withdrawal and revocation.

## 🎯 Purpose & Role

The CredentialManager serves as the **credential issuance engine** that:

- Lets governance define credential types and training programs (`defineCourse`, restricted through the AccessManager)
- Lets any wallet apply for a credential of an active credential type
- Lets the credential type's designated verifier (for example an instructor, or a contract that auto-grades a test) approve, reject or directly grant credentials **for its own credential type only**, with the general approver role as fallback
- Issues CREDENTIAL subtype SBTs via ValuableActionRegistry
- Supports governance-only revocation for misconduct

Unlike Engagements (which uses M-of-N juror panels), CredentialManager uses a **single designated verifier** per credential type. These verifiers are per-course data stored in the contract; they are not part of the VerifierManager/VerifierPowerToken1155 roster, which seats engagement verifiers and marketplace dispute jurors and is never used for credential or position approvals.

## 🏗️ Core Architecture

### Credential type Definition

Credential types represent certifiable programs that can issue credentials:

```solidity
struct Course {
    address verifier;       // Designated approver (instructor/certifier or auto-grading contract)
    bool active;            // Whether new applications accepted
    bool exists;            // Course has been defined
}
```

**Key Properties**:
- Each credential type has exactly one designated verifier at a time
- Credential types are identified by `bytes32 courseId` (hash of credential type name/identifier)
- Community scope comes from the contract's immutable `communityId`, not from the struct
- Governance (through the AccessManager) can activate/deactivate credential types and hand a credential type to a new verifier with `setCourseVerifier`
- The credential type id and existence cannot be redefined; only `active` and `verifier` can change afterwards

### Credential Application

Applications track the credential issuance workflow:

```solidity
struct CredentialApplication {
    address applicant;      // Person requesting credential
    bytes32 courseId;       // Which course
    uint8 status;           // 1=pending, 2=approved, 3=revoked, 4=rejected, 5=withdrawn
    uint256 tokenId;        // SBT token ID (after approval)
}
```

**Status Values**:
| Status | Value | Meaning |
|--------|-------|---------|
| `STATUS_PENDING` | 1 | Application submitted, awaiting approval |
| `STATUS_APPROVED` | 2 | Credential issued, SBT minted |
| `STATUS_REVOKED` | 3 | Credential revoked by governance after issuance (the application is marked REVOKED; the audit trail stays) |
| `STATUS_REJECTED` | 4 | Pending application rejected by the verifier or approver; the applicant may re-apply |
| `STATUS_WITHDRAWN` | 5 | Pending application withdrawn by the applicant; the applicant may re-apply |

## ⚙️ Key Functions & Logic

All "restricted" functions are gated by the community AccessManager (`restricted` modifier): they succeed only for the role mapped to the function selector (see `apps/web/lib/deploy/access-matrix.json`). Governance (or the deployer admin before handoff) holds `ADMIN`.

### Credential type Management

#### `defineCourse(bytes32 courseId, address verifier, bool active)`

**Purpose**: Create a new credential type that can issue credentials.

**Access**: Restricted (AccessManager `ADMIN`, i.e. governance).

**Process**:
1. Validate credential typeId is not empty
2. Validate verifier address is not zero
3. Ensure credential type doesn't already exist
4. Store credential type configuration and emit `CourseDefined(courseId, communityId, verifier, active)`

#### `setCourseActive(bytes32 courseId, bool active)`

**Purpose**: Enable or disable new applications for a credential type. Emits `CourseActivationUpdated`.

**Access**: Restricted (`ADMIN`).

#### `setCourseVerifier(bytes32 courseId, address newVerifier)`

**Purpose**: Hand a credential type to a new verifier (a teacher or an auto-grading contract). Reverts on unknown course or zero address. Emits `CourseVerifierUpdated(courseId, oldVerifier, newVerifier)`. A verifier cannot change its own address; governance does it.

**Access**: Restricted (`ADMIN`).

### Application Flow

#### `applyForCredential(bytes32 courseId, bytes calldata evidence)`

**Purpose**: Submit an application for a credential of an active credential type. Evidence is verified off-chain; an empty payload is permitted and the argument is not stored.

**Returns**: `appId` - Application identifier

**Access**: Open to any wallet (no membership check in this function).

**Validations**:
- Credential type must exist and be active
- Applicant must not already have this credential
- Applicant must not have a pending application for the same credential type

Emits `CredentialApplied(appId, applicant, courseId, communityId)`.

#### `approveApplication(uint256 appId)`

**Purpose**: Approve a pending application and mint the CREDENTIAL SBT.

**Returns**: `tokenId` - Minted SBT token ID

**Access**: The course verifier of the application's own credential type, **or** a caller the AccessManager allows for this selector (`CREDENTIAL_MANAGER_APPROVER_ROLE`, role 16) as fallback. In the default wiring this selector is bound to role 16, so `ADMIN` alone is not enough: an admin must first obtain role 16. A verifier of another credential type is not authorized. If the AccessManager target is closed (emergency closure) the course verifier is stopped too.

The internal `_approve` follows checks-effects-interactions: status, `hasCredential`, and the pending pointer are written before the call to `valuableActionRegistry.issueEngagement(...)`, so a contract verifier cannot re-enter into a second issuance. Position approval is separate and is not available to a course verifier (see PositionManager).

#### `rejectApplication(uint256 appId, bytes calldata reason)`

**Purpose**: Reject a pending application. Sets status `REJECTED`, clears the pending pointer so the applicant can apply again, and emits `CredentialRejected(appId, courseId, applicant, reason)`.

**Access**: The course verifier of that credential type, or a caller the AccessManager allows for this selector. By default only `ADMIN` is allowed: role 16 is not bound to `rejectApplication`.

#### `withdrawApplication(uint256 appId)`

**Purpose**: The applicant withdraws their own pending application. Sets status `WITHDRAWN`, clears the pending pointer and emits `CredentialWithdrawn(appId, courseId, applicant)`.

**Access**: Applicant only, only while pending.

#### `grantCredential(bytes32 courseId, address applicant)`

**Purpose**: Issue a credential without a prior application (invitations, bootstrap admission). If the applicant already has a pending application for the credential type it is resolved instead of leaving a dangling request.

**Access**: Same rule as `approveApplication`, evaluated against the given `courseId`.

### Revocation

#### `revokeCredential(uint256 tokenId, bytes32 courseId, bytes calldata reason)`

**Purpose**: Governance revokes a credential for misconduct.

**Access**: Restricted (`ADMIN`). A course verifier cannot revoke.

**Process**:
1. Validate the token belongs to this community and is a CREDENTIAL type
2. Validate token matches the specified credential type
3. Validate token hasn't already been closed
4. Mark token as ended via the SBT contract (`setEndedAt`)
5. Update the application status to REVOKED (the application record is kept)
6. Clear the holder's active credential for that type, so `isMember` becomes false when it is the member credential and the wallet can apply again
7. Store revocation metadata and emit `CredentialRevoked`

> **Planned ([SHI-307](https://linear.app/phantom-cortex/issue/SHI-307)):** credential validity windows/expiry and position terms or slots do not exist today. A credential stays active until governance revokes it.

## 👥 Community Membership

Membership in a community is holding an **active Community Member credential** (credential type id `community-member`, `CredentialManager.MEMBER_COURSE`). It carries no voting power: governance power is still earned through verified work.

- `isMember(address)` / `memberTokenId(address)`: on-chain membership check for apps. Revoking the credential makes `isMember` false and lets the wallet apply again.
- `grantCredential(courseId, applicant)` (that credential type's verifier, or the approver role): issues a credential without a prior application, resolving any pending one. Used by invitations and bootstrap admission.
- **Join by request**: the wallet calls `applyForCredential("community-member")` and the `community-member` credential type's verifier (or an approver) calls `approveApplication`. Whoever verifies that credential type controls membership, so governance chooses that verifier deliberately with `defineCourse`/`setCourseVerifier`.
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
| `defineCourse` | AccessManager `ADMIN` (governance) |
| `setCourseActive` | AccessManager `ADMIN` |
| `setCourseVerifier` | AccessManager `ADMIN` |
| `applyForCredential` | Any wallet |
| `approveApplication` | Course verifier of that credential type, or `CREDENTIAL_MANAGER_APPROVER_ROLE` (role id 16) as fallback; the selector is bound to role 16, so `ADMIN` alone does not pass |
| `grantCredential` | Course verifier of that credential type, or role 16 as fallback; `ADMIN` alone does not pass |
| `rejectApplication` | Course verifier of that credential type; the fallback is `ADMIN`, because the default wiring (`apps/web/lib/deploy/access-matrix.json`) binds role 16 only to `approveApplication` and `grantCredential` |
| `withdrawApplication` | The applicant, while pending |
| `revokeCredential` | AccessManager `ADMIN` (governance) |

There is no moderator list and no `updateGovernance` in this contract; authority comes from the AccessManager.

**Approver role 16.** `CREDENTIAL_MANAGER_APPROVER_ROLE` is AccessManager role id 16 (`contracts/libs/Roles.sol`). It is the general fallback approver for credentials and is not a sub-role of a course. In Admin-managed communities the deploy flow leaves it on the admin wallet; the handoff to governance revokes it. An admin who needs to approve or grant credentials must first hold role 16 (in Admin-managed communities the deploy flow already leaves it on the admin wallet). It never approves positions: `PositionManager.approveApplication` needs `ADMIN`.

### Duplicate Prevention

- Cannot apply if already holding the credential
- Cannot apply if an application is already pending (reject or withdraw clears it)
- Cannot define a credential type if the credential type id already exists

### Immutability

- A credential type's id cannot be redefined; `active` and `verifier` are changeable by governance
- Issued credentials stay until governance revokes them; revocation marks the token ended and the application REVOKED, it does not delete anything
- Application history is preserved for audit trail

## 🔗 Integration Points

### ValuableActionRegistry

- Issues CREDENTIAL SBTs via `issueEngagement(recipient, subtype, actionTypeId, metadata)`; the community comes from the registry instance

### ValuableActionSBT

- Queries token data for revocation validation
- Sets `endedAt` timestamp on revocation

### MembershipInvites

- Holds the approver role and calls `grantCredential` when an invitee accepts

## 📊 Events

```solidity
event CourseDefined(bytes32 indexed courseId, uint256 indexed communityId, address indexed verifier, bool active);
event CourseActivationUpdated(bytes32 indexed courseId, bool active);
event CourseVerifierUpdated(bytes32 indexed courseId, address indexed oldVerifier, address indexed newVerifier);
event CredentialApplied(uint256 indexed appId, address indexed applicant, bytes32 indexed courseId, uint256 communityId);
event CredentialIssued(uint256 indexed appId, uint256 indexed tokenId, address indexed applicant, bytes32 courseId, uint256 communityId);
event CredentialRejected(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant, bytes reason);
event CredentialWithdrawn(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant);
event CredentialRevoked(uint256 indexed tokenId, bytes32 indexed courseId, address indexed applicant, bytes metadata);
```

## 🎛️ Configuration & Governance

### Querying

- `getCourse(bytes32 courseId)` — Get credential type configuration
- `getApplication(uint256 appId)` — Get application details
- `hasCredential[courseId][user]` / `credentialTokenId[courseId][user]` — Check if user holds an active credential
- `pendingApplicationId[courseId][user]` — Check for pending application
- `isMember(account)` / `memberTokenId(account)` — Community Member credential check

---

The CredentialManager provides a path from credential type completion to verifiable on-chain credentials: each credential type is approved by its own designated verifier, with the approver role as fallback and governance-only revocation, and a full audit trail.
