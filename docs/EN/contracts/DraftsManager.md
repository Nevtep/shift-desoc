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
- **Action Definition**: Specifies exact governance actions to execute
- **Version Tracking**: Immutable IPFS content versioning

**Validation**:
- Fetches module addresses via `CommunityRegistry.getCommunityModules(communityId)`, reverting if the configured community does not exist or RequestHub is unset.
- If `requestId > 0`, requires the RequestHub to recognize the request (bubbling `Request does not exist`).
- Recomputes `actionsHash` to guard against tampering.

### Collaborative Features

```solidity
function addContributor(uint256 draftId, address contributor) external
function removeContributor(uint256 draftId, address contributor) external
function snapshotVersion(uint256 draftId, string calldata newVersionCID) external
```

**Multi-contributor collaboration** enabling:

- **Permission Management**: Author and contributors can modify drafts
- **Version Control**: Immutable snapshots with IPFS content
- **Collaborative Editing**: Multiple community members can contribute
- **Change Tracking**: Complete audit trail of modifications

### Review & Consensus System

```solidity
function submitReview(
    uint256 draftId,
    ReviewType reviewType,    // SUPPORT, OPPOSE, NEUTRAL, REQUEST_CHANGES
    string calldata reasonCID // Detailed feedback (IPFS)
) external

function finalizeForProposal(uint256 draftId) external
```

**Community consensus building** through:

- **Review Types**: Support, oppose, neutral, or request changes
- **Feedback System**: Detailed reasoning via IPFS content
- **Consensus Thresholds**: Configurable support requirements (default 60%)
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

- **Author Control**: Original creator maintains full control
- **Contributor Rights**: Added contributors can modify and version
- **Review Restrictions**: Contributors cannot review their own drafts
- **Status Gates**: Operations restricted by current workflow stage

**Timelock governance control**:

- **Outcome updates**: `updateProposalOutcome()` allows the author, contributors, or the community timelock fetched from `CommunityRegistry`; reverts if the timelock is unset or caller is unauthorized.
- **Admin mutators**: `updateGovernor()` and `updateConfiguration()` are gated by a contract-level `timelock` address to ensure governance-only updates.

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

- **Non-empty Content**: All IPFS CIDs validated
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
- **Context Preservation**: Maintains discussion history
- **Bounty Integration**: Can implement bounty-driven development
- **Community Continuity**: Same community context throughout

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

**Outcome authorization**: Proposal outcomes can only be updated by the draft author, a contributor, or the community timelock, ensuring governance-controlled final states.

### CommunityRegistry Integration

**Community context**:

- **Parameter Compliance**: Follows community governance rules
- **Permission Inheritance**: Uses community role system
- **Configuration Binding**: Community-specific thresholds
- **Cross-Community Coordination**: Supports alliance workflows
**Validation**: Community existence and RequestHub configuration are enforced via `CommunityRegistry.getCommunityModules(communityId)`, and optional request linkage is validated via `RequestHub.getRequest`.

## 📊 Economic Model

### Incentive Alignment

The DraftsManager creates economic incentives for **quality proposal development**:

- **Contributor Recognition**: Public attribution for all contributors
- **Reputation Building**: Quality drafts enhance community standing
- **Outcome Tracking**: Success rates visible for continuous improvement
- **Integration Rewards**: Can link to WorkerSBT point awards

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
uint256 requestId = requestHub.createRequest("Treasury Upgrade", cid, tags);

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
- **Admin Controls** gated by contract-level timelock with `GovernorUpdated` and `ConfigurationUpdated` events

### Pending / Future Enhancements 🔄

- **Analytics & Insights** for review quality and contributor impact
- **Automation Hooks** (e.g., simulations, off-chain scoring) to assist finalization decisions
- **Extended Integrations** with cross-community coordination workflows

## �🚀 Advanced Features

### Version Control System

**Git-like versioning** for proposals:

- **Immutable History**: All versions permanently stored
- **Content Addressing**: IPFS ensures content integrity
- **Branching Support**: Multiple contributors can work simultaneously
- **Merge Workflow**: Review process acts as merge gate

### Multi-Community Coordination

**Cross-community proposals**:

- **Alliance Support**: Drafts can span allied communities
- **Parent-Child Relations**: Hierarchical community governance
- **Federation Models**: Coordinated governance across communities
- **Resource Sharing**: Shared development costs and benefits

### Governance Innovation

**Advanced voting patterns**:

- **Multi-Choice Proposals**: Complex decision trees
- **Conditional Execution**: Dependent action sequences
- **Parametric Governance**: Dynamic parameter adjustment
- **Experimental Features**: A/B testing for governance changes

### Analytics & Insights

**Data-driven governance**:

- **Success Tracking**: Proposal outcome analytics
- **Contributor Metrics**: Development participation rates
- **Review Quality**: Feedback effectiveness measurement
- **Community Health**: Engagement and consensus indicators

### Administrative Functions (Governance-Gated)

**Timelock-controlled updates:**

```solidity
modifier onlyTimelock() {
    if (msg.sender != timelock) revert NotAuthorized(msg.sender);
    _;
}

function updateGovernor(address newGovernor) external onlyTimelock {
    if (newGovernor == address(0)) revert Errors.ZeroAddress();
    address oldGovernor = governor;
    governor = newGovernor;
    emit GovernorUpdated(oldGovernor, newGovernor);
}

function updateConfiguration(
    uint256 newReviewPeriod,
    uint256 newMinReviews,
    uint256 newSupportThreshold
) external onlyTimelock {
    if (newSupportThreshold > 10000) revert Errors.InvalidInput("Support threshold cannot exceed 100%");
    reviewPeriod = newReviewPeriod;
    minReviewsForEscalation = newMinReviews;
    supportThresholdBps = newSupportThreshold;
    emit ConfigurationUpdated(newReviewPeriod, newMinReviews, newSupportThreshold);
}
```

**Security Properties**:

- Timelock (via governance) is the sole authority for admin mutations
- Emits events for traceability of governance/control changes
- Input validation prevents invalid configuration states

### Future Enhancements

**Planned improvements**:

- **Authorization System**: Proper governance-gated admin functions
- **AI-Assisted Drafting**: Content suggestions and optimization
- **Automated Testing**: Proposal simulation before voting
- **Cross-Chain Coordination**: Multi-network governance
- **Reputation Integration**: Weighted reviews based on contribution history
- **Economic Incentives**: Token rewards for quality contributions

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
