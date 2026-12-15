# DraftsManager Contract

## 🎯 Purpose & Role

DraftsManager enables **collaborative proposal development** within the Shift DeSoc ecosystem, providing a structured workflow for communities to develop governance proposals through multi-contributor collaboration, version control, and consensus-building before formal escalation to on-chain voting.

The contract serves as the bridge between RequestHub discussions and formal governance proposals, ensuring that community ideas are thoroughly developed, reviewed, and refined through collaborative processes before reaching the voting stage.

## 🏗️ Core Architecture

### Data Structures

```solidity
struct Draft {
    uint256 communityId;           // Source community
    uint256 requestId;             // Optional source request
    address author;                // Original creator
    address[] contributors;        // All contributors
    ActionBundle actions;          // Governance actions to execute
    string[] versionCIDs;         // Version history (IPFS)
    DraftStatus status;           // Current workflow stage
    uint64 createdAt;             // Creation timestamp
    uint64 reviewStartedAt;       // Review phase start
    uint64 finalizedAt;           // Finalization timestamp
    uint256 proposalId;           // Linked governance proposal
    ReviewState reviews;          // Community feedback
    mapping(address => bool) isContributor;
    ActionBundle[] options;        // multi-choice drafts: one bundle per option
    bytes32 optionsHash;           // commitment to all options, 0 if binary
}

// Storage: Dynamic array of drafts
Draft[] internal _drafts;

struct ActionBundle {
    address[] targets;      // Contract addresses to call
    uint256[] values;       // ETH values for each call
    bytes[] calldatas;      // Function call data
    bytes32 actionsHash;    // Hash for verification
}

struct ReviewState {
    uint256 supportCount;        // Positive reviews
    uint256 opposeCount;         // Negative reviews
    uint256 neutralCount;        // Neutral feedback
    uint256 requestChangesCount; // Change requests
    uint256 totalReviews;        // Total review count
    mapping(address => Review) reviews;
}
```

### Status Workflow

```
DRAFTING → REVIEW → FINALIZED → ESCALATED → [WON/LOST]
    ↓         ↓         ↓           ↓
Collab    Community  Ready for   In Governance
Dev       Feedback   Proposal    Voting
```

## ⚙️ Key Functions & Logic

### Draft Creation & Management

```solidity
function createDraft(
    uint256 requestId,      // Optional: 0 if standalone
    ActionBundle calldata actions,
    string calldata versionCID
) external returns (uint256 draftId)
```

**Creates new collaborative draft** with initial version and governance actions.

- **Community Integration**: Uses immutable `communityId` set at deployment
- **Request Linking**: Optional connection to RequestHub discussions
- **No membership gate**: any address can create a draft; control passes to the author and contributors
- **Action Definition**: Specifies exact governance actions to execute
- **Version Tracking**: Immutable IPFS content versioning

**Validation**:
- Fetches module addresses via `CommunityRegistry.getCommunityModules(communityId)`, reverting if the configured community does not exist or RequestHub is unset.
- If `requestId > 0`, requires the RequestHub to recognize the request (bubbling `Request does not exist`).
- If `requestId > 0`, the request must belong to the same community (`Community mismatch` otherwise).
- Rejects mismatched `targets`/`values`/`calldatas` lengths and recomputes `actionsHash` to guard against tampering. The action bundle is fixed at creation; later versions only add content CIDs.

### Collaborative Features

```solidity
function addContributor(uint256 draftId, address contributor) external
function removeContributor(uint256 draftId, address contributor) external
function snapshotVersion(uint256 draftId, string calldata newVersionCID) external
```

**Multi-contributor collaboration** enabling:

- **Permission Management**: The author and contributors have the same rights; contributors and snapshots can only change while the draft is in `DRAFTING`
- **Version Control**: Append-only snapshots of IPFS content (`versionCIDs`); the on-chain action bundle does not change
- **Collaborative Editing**: Multiple community members can be added as contributors
- **Change Tracking**: Complete audit trail of modifications

### Review & Consensus System

```solidity
function submitReview(
    uint256 draftId,
    ReviewType reviewType,    // SUPPORT, OPPOSE, NEUTRAL, REQUEST_CHANGES
    string calldata reasonCID // Detailed feedback (IPFS)
) external

function retractReview(uint256 draftId) external        // reviewer withdraws an active review

function submitForReview(uint256 draftId) external      // author or contributor: DRAFTING -> REVIEW
function finalizeForProposal(uint256 draftId) external  // author or contributor: REVIEW -> FINALIZED
```

**Community consensus building** through:

- **Review Types**: Support, oppose, neutral, or request changes
- **Feedback System**: Detailed reasoning via IPFS content
- **Consensus Thresholds**: Configurable support requirements (default 60%), computed as `supportCount / totalReviews`, so oppose, neutral and change-request reviews all count in the denominator
- **One review per address**: a retracted review cannot be resubmitted by the same address (`AlreadyReviewed`)
- **Time Requirements**: Minimum review periods (default 3 days)
- **Quality Gates**: Minimum review count requirements (default 3)

### Governance Escalation

```solidity
function escalateToProposal(
    uint256 draftId,
    bool multiChoice,   // must match the draft kind
    string calldata description
) external returns (uint256 proposalId)

// Multi-choice drafts carry one complete action bundle per option (2..10)
function createMultiChoiceDraft(
    uint256 requestId,
    ActionBundle[] calldata options,
    string calldata versionCID
) external returns (uint256 draftId)
```

**Seamless governance integration**:

- **Binary Proposals**: Standard yes/no governance votes
- **Multi-Choice Voting**: Complex decisions with multiple options
- **Governor Integration**: Direct submission to ShiftGovernor
- **Proposal Tracking**: Bidirectional linking with governance system

`escalateToProposal` is callable by the author or a contributor and requires `FINALIZED`. The proposer on the Governor is the DraftsManager contract itself, which holds no voting power, so with a proposal threshold above 0 escalation works only if the DraftsManager address has enough delegated voting power (`MembershipTokenERC20Votes` lets a holder delegate to any address). With the deployment default threshold of 0 no delegation is needed.

## 🛡️ Security Features

### Access Control

```solidity
modifier onlyAuthorOrContributor(uint256 draftId) {
    Draft storage draft = _drafts[draftId];
    if (msg.sender != draft.author && !draft.isContributor[msg.sender]) {
        revert NotAuthorized(msg.sender);
    }
    _;
}
```

**Collaborative permissions**:

- **Author and contributors**: both can add or remove contributors, snapshot versions, submit for review, finalize and escalate; only the author is fixed (the author cannot be removed)
- **Review Restrictions**: Contributors cannot review their own drafts
- **Status Gates**: Operations restricted by current workflow stage

**Timelock governance control**:

- **Outcome updates**: `updateProposalOutcome()` allows the author, contributors, or the community timelock fetched from `CommunityRegistry`; reverts if the timelock is unset or caller is unauthorized.
- **Admin mutators**: `updateGovernor()` and `updateConfiguration()` are `restricted` through the community AccessManager (there is no contract-level `timelock` address). The deploy flow does not wire DraftsManager selectors to a dedicated role (`unwired` in `access-matrix.json`), so they fall back to the AccessManager `ADMIN_ROLE`: the deployer during Admin-managed bootstrap, the community timelock once governance-managed.

### Consensus Validation

```solidity
// Minimum review period enforcement
if (timeElapsed < reviewPeriod) {
    revert ReviewPeriodNotMet(reviewPeriod - timeElapsed);
}

// Support threshold validation
uint256 supportBps = (reviewState.supportCount * 10000) / reviewState.totalReviews;
if (supportBps < supportThresholdBps) {
    revert InsufficientSupport(supportBps, supportThresholdBps);
}
```

**Quality assurance**:

- **Time Gates**: Prevents rushed proposals
- **Consensus Requirements**: Ensures community support
- **Review Minimums**: Guarantees adequate feedback
- **Status Validation**: Enforces proper workflow progression

### Input Validation

- **Non-empty Content**: Version CIDs are validated (the review `reasonCID` is not)
- **Zero Address Checks**: Prevents invalid contributor addresses
- **Status Transitions**: Enforces valid workflow progression
- **Parameter Bounds**: Support thresholds ≤ 100%

## 🔗 Integration Points

### RequestHub Integration

```solidity
// Direct link from community discussions
uint256 draftId = draftsManager.createDraft(
    requestId,    // Links to specific RequestHub discussion
    actions,
    versionCID
);
```

**Seamless discussion → proposal workflow**:

- **Request Linking**: Optional connection to community discussions
- **Context Preservation**: Stores only the `requestId` link; the discussion itself stays in RequestHub
- **Same community**: the request must belong to the draft's community
- **No bounty coupling**: bounties live in RequestHub and are not read by DraftsManager

### ShiftGovernor Integration

```solidity
// Direct proposal creation: options are forwarded as nested arrays
if (multiChoice) {
    proposalId = IGovernorLike(governor).proposeMultiChoice(targets, values, calldatas, description);
}
```

**Governance workflow**:

- **Action Execution**: Direct translation to governance calls
- **Multi-Choice Support**: Complex voting scenarios
- **Proposal Tracking**: Bidirectional ID linking
- **Outcome Updates**: Success/failure status tracking

**Outcome authorization**: `updateProposalOutcome` (only from `ESCALATED`, outcome `WON` or `LOST`) can be called by the draft author, a contributor, or the community timelock. The contract does not read the Governor's proposal state, so the recorded outcome is a manual bookkeeping value, not a verified result.

### CommunityRegistry Integration

**Community context**:

- **Module lookup**: resolves RequestHub and the community timelock through `getCommunityModules`
- **Configuration**: `reviewPeriod`, `minReviewsForEscalation` and `supportThresholdBps` are stored in DraftsManager (not in ParamController) and changed through AccessManager-restricted `updateConfiguration`
- **One community per deployment**: `communityId` is immutable; there is no cross-community or alliance workflow

**Validation**: Community existence and RequestHub configuration are enforced via `CommunityRegistry.getCommunityModules(communityId)`, and optional request linkage is validated via `RequestHub.getRequest`.

## 📊 Economic Model

### Incentive Alignment

The DraftsManager creates economic incentives for **quality proposal development**:

- **Contributor Recognition**: Public attribution for all contributors (author and contributor lists, indexed events)
- **Outcome Tracking**: `WON`/`LOST` statuses are recorded manually (see Governor Integration)
- **No on-chain rewards**: the contract pays and mints nothing; there is no reputation or points integration

### Resource Management

**Gas Optimization**:

- **Efficient Storage**: Mappings for O(1) lookups
- **Event-Driven**: Off-chain indexing for complex queries
- **Minimal On-Chain**: IPFS for large content storage
- **Batch Operations**: Combined actions for efficiency

## 🎛️ Configuration Examples

### Community Governance Parameters

```solidity
// Conservative community (high consensus requirements)
reviewPeriod = 7 days;
minReviewsForEscalation = 5;
supportThresholdBps = 7500; // 75% support required

// Agile community (faster iteration)
reviewPeriod = 1 days;
minReviewsForEscalation = 3;
supportThresholdBps = 6000; // 60% support required
```

### Integration Scenarios

**RequestHub → DraftsManager → Governance**:

```solidity
// 1. Community discusses need in RequestHub
uint256 requestId = requestHub.createRequest(communityId, "Treasury Upgrade", cid, tags);

// 2. Developer creates draft proposal
uint256 draftId = draftsManager.createDraft(requestId, actions, "v1.0");

// 3. Collaborative development
draftsManager.addContributor(draftId, contributor1);
draftsManager.snapshotVersion(draftId, "v2.0");

// 4. Community review
draftsManager.submitForReview(draftId);
// Multiple community members review...

// 5. Governance escalation
draftsManager.finalizeForProposal(draftId);
uint256 proposalId = draftsManager.escalateToProposal(draftId, false, description);

// 6. Outcome tracking
draftsManager.updateProposalOutcome(draftId, DraftStatus.WON);
```

## Current Implementation Status

### Completed Features ✅

- **Draft Creation & Management** with community/request validation via `CommunityRegistry` and `RequestHub`
- **Version Control** using IPFS-backed snapshots
- **Review System** with configurable support thresholds and minimum reviews
- **Governance Escalation** to ShiftGovernor (binary and multi-choice)
- **Outcome Authorization** restricted to author/contributors or community timelock
- **Admin Controls** restricted through the AccessManager, with `GovernorUpdated` and `ConfigurationUpdated` events

### Not Implemented (ideas, no tracked issue)

None of the following exists in the contract, the indexer or the Manager, and no Linear issue tracks it today. It is listed so nobody assumes it is available:

- **Analytics and insights** for review quality and contributor impact
- **Automation hooks** (simulations, off-chain scoring) to assist finalization decisions
- **Cross-community coordination workflows**

## 🚀 Advanced Features

### Version Control System

**Linear versioning** for proposals (no branches or merges):

- **Immutable History**: All version CIDs are permanently stored in order
- **Content Addressing**: IPFS ensures content integrity
- **Shared workspace**: Multiple contributors append snapshots to the same history
- **Review gate**: only the draft as it stands when review starts is reviewed; snapshots are blocked after `submitForReview`

### Not implemented

Cross-community drafts, conditional or parametric proposal execution, and on-chain analytics (success tracking, contributor metrics, review quality) are ideas, not features of this contract. Multi-choice proposals are implemented (see Governance Escalation); analytics are derived off-chain by the indexer.

### Administrative Functions (Governance-Gated)

**AccessManager-controlled updates (governance):**

```solidity
function updateGovernor(address newGovernor) external restricted {
    if (newGovernor == address(0)) revert Errors.ZeroAddress();
    address oldGovernor = governor;
    governor = newGovernor;
    emit GovernorUpdated(oldGovernor, newGovernor);
}

function updateConfiguration(
    uint256 newReviewPeriod,
    uint256 newMinReviews,
    uint256 newSupportThreshold
) external restricted {
    if (newSupportThreshold > 10000) revert Errors.InvalidInput("Support threshold cannot exceed 100%");
    reviewPeriod = newReviewPeriod;
    minReviewsForEscalation = newMinReviews;
    supportThresholdBps = newSupportThreshold;
    emit ConfigurationUpdated(newReviewPeriod, newMinReviews, newSupportThreshold);
}
```

**Security Properties**:

- The AccessManager is the sole authority for admin mutations (governance once the timelock holds `ADMIN_ROLE`)
- Emits events for traceability of governance/control changes
- Input validation prevents invalid configuration states

### Other Ideas (not implemented, no tracked issue)

AI-assisted drafting, proposal simulation before voting, cross-chain governance coordination, review weighting by contribution history, and token rewards for quality contributions are not part of the current contract and are not tracked in Linear. Verifier and engagement-worker reputation are separate systems and do not feed DraftsManager reviews.

### Integration Workflows

**DraftsManager serves as the critical link** in the complete Shift DeSoc governance pipeline:

RequestHub (Discussion) → DraftsManager (Development) → ShiftGovernor (Voting) → TimelockController (Execution)

This creates a **comprehensive governance system** where:

1. **Community needs** are identified and discussed
2. **Collaborative solutions** are developed and refined
3. **Consensus building** occurs before formal voting
4. **Quality proposals** reach the governance stage
5. **Successful execution** of community decisions

The result is **higher quality governance** with better community engagement and more thoughtful decision-making processes.
