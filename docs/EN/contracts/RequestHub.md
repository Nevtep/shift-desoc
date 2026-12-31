# RequestHub Contract

## 🎯 Purpose & Role

RequestHub is the **decentralized discussion entry point** for community coordination in the Shift DeSoc ecosystem. It serves as an on-chain forum where community members post needs, collaborate on solutions, and escalate discussions into actionable governance proposals. This contract implements the critical "Community Coordination Layer" that bridges informal discussion with formal governance processes.

**Key Functions:**

- Community discussion forum with hierarchical commenting
- Request lifecycle management (OPEN_DEBATE → FROZEN → ARCHIVED)
- Moderation system with role-based access control
- Rate limiting and spam prevention mechanisms

## 🏗️ Core Architecture

### Data Structures

```solidity
/// Main request entity containing discussion metadata and content
struct Request {
    uint256 communityId;      // Community ownership
    address author;           // Request creator
    string title;             // Human-readable title
    string cid;               // IPFS content hash
    Status status;            // OPEN_DEBATE | FROZEN | ARCHIVED
    uint64 createdAt;         // Creation timestamp
    uint64 lastActivity;      // Last comment time (activity tracking)
    string[] tags;            // Categorization for discovery
    uint256 commentCount;     // Discussion activity metrics
}

/// Comment structure supporting threaded discussions
struct Comment {
    uint256 requestId;        // Parent request reference
    address author;           // Comment author
    string cid;               // IPFS content hash
    uint256 parentCommentId;  // Hierarchical threading (0 for top-level)
    uint64 createdAt;         // Creation timestamp
    bool isModerated;         // Hidden by moderator flag
}
```

### State Management

**Request Storage:**

```solidity
mapping(uint256 => Request) public requests;              // All requests by ID
uint256[] internal localRequests;                         // Request IDs of this hub's community
uint256 public nextRequestId = 1;                         // Auto-incrementing IDs
uint256 public immutable communityId;                     // Community of this hub, set in the constructor
```

Each RequestHub serves one community, the `communityId` of its constructor, and nobody can change it. `createRequest` for another community reverts with `Community mismatch`.

The hub is deployed before its community is registered, with the id the registry will assign next. It stays closed until `CommunityRegistry` lists it as the `requestHub` of that community: before the registration a request reverts with `Community does not exist`, and between the registration and the listing with `RequestHub not registered for community`. A hub that was replaced in the registry takes no new requests; its existing discussions can still be commented on and moderated.

**Comment Storage:**

```solidity
mapping(uint256 => Comment) public comments;              // All comments by ID
mapping(uint256 => uint256[]) public requestComments;     // Request → comment IDs
uint256 public nextCommentId = 1;                         // Auto-incrementing IDs
```

**Rate Limiting Storage:**

```solidity
mapping(address => uint256) public userRequestCount;  // user → requests created today
mapping(address => uint256) public userLastPostTime;  // user → timestamp of last request or comment
```

## ⚙️ Key Functions & Logic

### Request Management

#### `createRequest(_communityId, title, cid, tags) → requestId`

Creates new community discussion with validation and rate limiting:

```solidity
function createRequest(
    uint256 _communityId,
    string calldata title,
    string calldata cid,
    string[] calldata tags
) external returns (uint256 requestId) {
    _requireOwnCommunity(_communityId);   // Only this hub's community, once the registry lists this hub
    // The daily counter resets when the user's last post is from a previous day
    _requireNotRateLimited(msg.sender);   // Anti-spam protection

    // Input validation
    if (bytes(title).length == 0) revert Errors.InvalidInput("Title cannot be empty");
    if (bytes(cid).length == 0) revert Errors.InvalidInput("Content CID cannot be empty");

    // Create request with initial OPEN_DEBATE status
    requestId = nextRequestId++;
    Request storage request = requests[requestId];
    request.communityId = communityId;
    request.author = msg.sender;
    request.title = title;
    request.cid = cid;
    request.status = Status.OPEN_DEBATE;
    request.createdAt = uint64(block.timestamp);
    request.lastActivity = uint64(block.timestamp);
    request.tags = tags;

    // Update community index and rate limiting
    localRequests.push(requestId);
    userRequestCount[msg.sender]++;
    userLastPostTime[msg.sender] = block.timestamp;
    emit RequestCreated(requestId, communityId, msg.sender, title, cid, tags);
}
```

### Comment System

#### `postComment(requestId, parentCommentId, cid) → commentId`

Supports threaded discussions with validation:

```solidity
function postComment(
    uint256 requestId,
    uint256 parentCommentId,
    string calldata cid
) external returns (uint256 commentId) {
    Request storage request = requests[requestId];
    if (request.author == address(0)) revert Errors.InvalidInput("Request does not exist");
    if (request.status == Status.FROZEN || request.status == Status.ARCHIVED) {
        revert Errors.InvalidInput("Request is not open for comments");
    }

    _requireNotRateLimited(msg.sender);
    if (bytes(cid).length == 0) revert Errors.InvalidInput("Content CID cannot be empty");

    // Validate parent comment hierarchy
    if (parentCommentId != 0) {
        Comment storage parentComment = comments[parentCommentId];
        if (parentComment.requestId != requestId) {
            revert Errors.InvalidInput("Parent comment not in this request");
        }
    }

    // Create comment and update activity tracking
    commentId = nextCommentId++;
    Comment storage comment = comments[commentId];
    comment.requestId = requestId;
    comment.author = msg.sender;
    comment.cid = cid;
    comment.parentCommentId = parentCommentId;
    comment.createdAt = uint64(block.timestamp);

    // Update request metadata and indexes
    requestComments[requestId].push(commentId);
    request.lastActivity = uint64(block.timestamp);
    request.commentCount++;
    userLastPostTime[msg.sender] = block.timestamp;  // comments move the timestamp but never the daily counter
}
```

### Moderation System

#### Role-Based Moderation

```solidity
function _requireModerator(address user) internal view {
    if (!communityRegistry.hasCommunityRole(communityId, Roles.COMMUNITY_MODERATOR_ROLE, user) &&
        !communityRegistry.hasCommunityRole(communityId, Roles.ADMIN_ROLE, user)) {
        revert Errors.NotAuthorized(user);
    }
}
```

A moderator is a holder of `COMMUNITY_MODERATOR_ROLE` (25) or `ADMIN_ROLE` (0) in the AccessManager of the community. There is no global-admin override.

**Moderation Powers:**

- `setRequestStatus(requestId, newStatus)` - Change request status (FROZEN to stop new comments). Any status can be set from any other; the contract does not enforce the OPEN_DEBATE → FROZEN → ARCHIVED order
- `moderateComment(commentId, hide)` - Hide/unhide individual comments
- Moderation decisions can be reversed by governance acting through the community admin/role setup

### Rate Limiting System

#### Anti-Spam Protection

```solidity
function _requireNotRateLimited(address user) internal view {
    uint256 lastPost = userLastPostTime[user];

    // Skip rate limiting for the first post (lastPost == 0)
    if (lastPost == 0) return;

    // Daily limit: max 10 requests per day
    uint256 dayStart = (block.timestamp / 1 days) * 1 days;
    if (lastPost >= dayStart && userRequestCount[user] >= 10) {
        revert Errors.InvalidInput("Rate limit exceeded");
    }

    // Minimum time between posts: 1 minute
    if (block.timestamp - lastPost < 60) {
        revert Errors.InvalidInput("Post too soon after previous post");
    }
}
```

The limits are per user, not per community: a RequestHub serves a single community, so the counters are keyed by user only. Only `createRequest` increments the daily counter (and resets it on a new day). Comments are subject to the 1-minute spacing and are blocked while the user is at the daily request limit, but they do not count towards the 10-per-day cap.

## 🛡️ Security Features

### Access Control Integration

- **Community Validation:** every `createRequest` must name this hub's community, and `CommunityRegistry` must list this hub as its `requestHub`. There is no member-credential or token-holder gate on posting: any address can create requests and comments, limited only by the rate limits below
- **Role-Based Moderation:** Moderator and admin roles defined by community governance

### Rate Limiting & Spam Prevention

- **Time-based throttling:** 60-second minimum between any two posts (requests or comments) of one user
- **Daily limits:** Maximum 10 requests per user per day (comments do not count towards the cap)
- **First-post exception:** New users not penalized for lack of history
- **Per user on this hub:** the hub serves one community, so limits are keyed by user only
- **Not pausable:** RequestHub has no pause switch; the fund-handling pause applies to the treasury and commerce modules

### Input Validation

```solidity
// Content validation
if (bytes(title).length == 0) revert Errors.InvalidInput("Title cannot be empty");
if (bytes(cid).length == 0) revert Errors.InvalidInput("Content CID cannot be empty");

// Hierarchy validation
if (parentCommentId != 0) {
    Comment storage parentComment = comments[parentCommentId];
    if (parentComment.requestId != requestId) {
        revert Errors.InvalidInput("Parent comment not in this request");
    }
}

// Community validation (getCommunityModules reverts with "Community does not exist" before the registration)
if (_communityId != communityId) revert Errors.InvalidInput("Community mismatch");
if (communityRegistry.getCommunityModules(_communityId).requestHub != address(this)) {
    revert Errors.InvalidInput("RequestHub not registered for community");
}
```

### Moderation Safeguards

- **Status Protection:** Frozen/archived requests prevent new comments
- **Governance oversight:** the community can change who holds the moderator and admin roles in its AccessManager through governance
- **Audit Trail:** All status changes and comment moderation logged via events

## 🔗 Integration Points

### CommunityRegistry Integration

```solidity
// Community validation and metadata
CommunityRegistry public immutable communityRegistry;

// Role checking for moderation
function _requireModerator(address user) internal view {
    if (!communityRegistry.hasCommunityRole(communityId, Roles.COMMUNITY_MODERATOR_ROLE, user) &&
        !communityRegistry.hasCommunityRole(communityId, Roles.ADMIN_ROLE, user)) {
        revert Errors.NotAuthorized(user);
    }
}
```

### Event System for Off-chain Integration

```solidity
event RequestCreated(uint256 indexed requestId, uint256 indexed communityId, address indexed author, string title, string cid, string[] tags);
event CommentPosted(uint256 indexed requestId, uint256 indexed commentId, address indexed author, string cid, uint256 parentCommentId);
event RequestStatusChanged(uint256 indexed requestId, Status indexed newStatus, address indexed moderator);
event CommentModerated(uint256 indexed requestId, uint256 indexed commentId, address indexed moderator, bool hidden);
```

## 📊 Economic Model

### Rate Limiting Economics

- **Free First Posts:** No barriers for new community members
- **Quality Over Quantity:** Daily request limits encourage thoughtful contributions
- **One hub per community:** participation in several communities uses one hub per community

## 🎛️ Configuration Examples

### Deployment Configuration

```solidity
// Deploy with the id the registry will assign next
RequestHub requestHub = new RequestHub(address(communityRegistry), communityId);
// The hub opens when a community admin lists it (bootstrapCommunity does it in the transaction that registers the community)
communityRegistry.setModuleAddress(communityId, keccak256("requestHub"), address(requestHub));
```

### Rate Limiting Parameters

```solidity
// Hardcoded in _requireNotRateLimited (not configurable through ParamController)
// 10 requests per user per UTC day (the counter resets on the user's first request of a new day)
// 60 seconds minimum between any two posts of a user
```

### Moderation Workflow

```solidity
// 1. Grant the moderator role on the AccessManager of the community
accessManager.grantRole(Roles.COMMUNITY_MODERATOR_ROLE, moderatorAddress, 0);

// 2. Moderator can manage content
requestHub.setRequestStatus(spamRequestId, Status.FROZEN);     // Stop new comments
requestHub.moderateComment(inappropriateCommentId, true);     // Hide comment

// 3. Governance can change who holds the moderator role (grant/revoke on the AccessManager)
```

## 🚀 Advanced Features

### Tag-Based Discovery

```solidity
// Efficient tag-based filtering for content discovery
function getRequestsByTag(uint256 communityId, string calldata tag) external view returns (uint256[] memory)
function getRequestsByTag(string calldata tag) external view returns (uint256[] memory)  // this hub's community
// Filters on-chain (gas-intensive, off-chain indexing recommended). Returns matching request IDs.
```

### Activity Tracking

```solidity
// Request activity metrics for community health analysis
struct Request {
    uint64 createdAt;         // Creation time
    uint64 lastActivity;      // Last comment time
    uint256 commentCount;     // Discussion engagement level
    // ... other fields
}
```

### Hierarchical Comment Threading

```solidity
// Support for nested comment discussions
struct Comment {
    uint256 parentCommentId;  // 0 for top-level, commentId for replies
    // Enables building comment trees off-chain
}
```

### Not implemented

These ideas are not built and have no tracked issue yet: automatic draft/proposal escalation from a request, consensus-signaling polls, reputation-weighted moderation, stake-to-post, and cross-community request sharing. Do not rely on them.

Paid one-shot work from a request is planned and tracked in SHI-337.

## 📈 Usage Patterns

### Community Discussion Lifecycle

1. **Request Creation:** Community member identifies need/opportunity
2. **Discussion Phase:** Open debate and solution development
3. **Escalation:** Members take well-supported requests to DraftsManager and ShiftGovernor by hand (there is no automatic escalation)
4. **Resolution:** a moderator archives the request

### Moderation Workflows

1. **Proactive Moderation:** Moderators freeze problematic requests
2. **Reactive Moderation:** Comment-level content management
3. **Governance review:** the community can change moderators and admins through governance
4. **Policy Evolution:** Community-driven moderation guideline updates

### Integration Workflows

1. **Discussion → Proposals:** discussion happens here; drafts and proposals are created in DraftsManager and ShiftGovernor (no automatic escalation)

This RequestHub implementation provides the foundational discussion layer for decentralized community coordination, enabling structured community needs identification, collaborative solution development, with a manual path to formal governance processes.
