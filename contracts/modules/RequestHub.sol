// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "../libs/Errors.sol";
import {CommunityRegistry} from "./CommunityRegistry.sol";

/// @title RequestHub
/// @notice Decentralized discussion forum for community needs and collaborative solution development
/// @dev On-chain discussion entry point where community members post needs/ideas and collaborate on solutions
contract RequestHub {
    /*//////////////////////////////////////////////////////////////
                                ENUMS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Status of a request
    enum Status { 
        OPEN_DEBATE,  // Active discussion
        FROZEN,       // Locked by moderators, no new posts
        ARCHIVED      // Permanently archived
    }
    
    /*//////////////////////////////////////////////////////////////
                                STRUCTS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Request metadata and content
    struct Request {
        uint256 communityId;      // Community this request belongs to
        address author;           // Request creator
        string title;             // Request title
        string cid;               // IPFS content hash
        Status status;            // Current status
        uint64 createdAt;         // Creation timestamp
        uint64 lastActivity;      // Last comment timestamp
        string[] tags;            // Categorization tags
        uint256 commentCount;     // Number of comments
    }
    
    /// @notice Comment on a request
    struct Comment {
        uint256 requestId;        // Parent request
        address author;           // Comment author
        string cid;               // IPFS content hash
        uint256 parentCommentId;  // Parent comment (0 for top-level)
        uint64 createdAt;         // Creation timestamp
        bool isModerated;         // Hidden by moderators
    }
    
    /*//////////////////////////////////////////////////////////////
                            STATE VARIABLES
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Community registry for access control and community data
    CommunityRegistry public immutable communityRegistry;

    /// @notice Next request ID
    uint256 public nextRequestId = 1;
    
    /// @notice Next comment ID  
    uint256 public nextCommentId = 1;

    /// @notice Bound community for this local deployment unit (set on first request)
    uint256 public boundCommunityId;

    /// @notice True once the hub has been bound to a community
    bool public communityBound;
    
    /// @notice All requests by ID
    mapping(uint256 => Request) public requests;
    
    /// @notice All comments by ID
    mapping(uint256 => Comment) public comments;
    
    /// @notice Request IDs for the single bound community
    uint256[] internal localRequests;
    
    /// @notice Comments by request: requestId => commentIds[]
    mapping(uint256 => uint256[]) public requestComments;
    
    /// @notice User request count for rate limiting
    mapping(address => uint256) public userRequestCount;
    
    /// @notice User last post time for rate limiting
    mapping(address => uint256) public userLastPostTime;
    
    /*//////////////////////////////////////////////////////////////
                                EVENTS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Emitted when a new request is created
    event RequestCreated(
        uint256 indexed requestId,
        uint256 indexed communityId, 
        address indexed author,
        string title,
        string cid,
        string[] tags
    );
    
    /// @notice Emitted when a comment is posted
    event CommentPosted(
        uint256 indexed requestId,
        uint256 indexed commentId,
        address indexed author,
        string cid,
        uint256 parentCommentId
    );
    
    /// @notice Emitted when request status changes
    event RequestStatusChanged(
        uint256 indexed requestId,
        Status indexed newStatus,
        address indexed moderator
    );

    /// @notice Emitted when a comment is moderated
    /// @param requestId Parent request
    /// @param commentId Comment being moderated
    /// @param moderator Address performing moderation
    /// @param hidden Whether the comment is now hidden
    event CommentModerated(
        uint256 indexed requestId,
        uint256 indexed commentId,
        address indexed moderator,
        bool hidden
    );
    
    /*//////////////////////////////////////////////////////////////
                               CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/
    
    /// @param _communityRegistry Address of the community registry
    constructor(address _communityRegistry) {
        if (_communityRegistry == address(0)) revert Errors.ZeroAddress();
        communityRegistry = CommunityRegistry(_communityRegistry);
    }
    
    /*//////////////////////////////////////////////////////////////
                            REQUEST MANAGEMENT
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Create a new community request
    /// @param communityId Community to post in
    /// @param title Request title
    /// @param cid IPFS content hash
    /// @param tags Categorization tags
    /// @return requestId The created request ID
    function createRequest(
        uint256 communityId,
        string calldata title,
        string calldata cid,
        string[] calldata tags
    ) external returns (uint256 requestId) {
        _bindOrRequireCommunity(communityId);
        
        uint256 dayStart = (block.timestamp / 1 days) * 1 days;
        if (userLastPostTime[msg.sender] < dayStart) {
            userRequestCount[msg.sender] = 0;
        }
        _requireNotRateLimited(msg.sender);
        
        if (bytes(title).length == 0) revert Errors.InvalidInput("Title cannot be empty");
        if (bytes(cid).length == 0) revert Errors.InvalidInput("Content CID cannot be empty");
        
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
        
        // Track requests locally for the bound community
        localRequests.push(requestId);
        
        // Update rate limiting
        userRequestCount[msg.sender]++;
        userLastPostTime[msg.sender] = block.timestamp;
        
        emit RequestCreated(requestId, communityId, msg.sender, title, cid, tags);
    }
    
    /// @notice Post a comment on a request
    /// @param requestId Request to comment on
    /// @param parentCommentId Parent comment ID (0 for top-level)
    /// @param cid IPFS content hash
    /// @return commentId The created comment ID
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
        
        // Validate parent comment if specified
        if (parentCommentId != 0) {
            Comment storage parentComment = comments[parentCommentId];
            if (parentComment.requestId != requestId) {
                revert Errors.InvalidInput("Parent comment not in this request");
            }
        }
        
        commentId = nextCommentId++;
        
        Comment storage comment = comments[commentId];
        comment.requestId = requestId;
        comment.author = msg.sender;
        comment.cid = cid;
        comment.parentCommentId = parentCommentId;
        comment.createdAt = uint64(block.timestamp);
        
        // Add to request comments list
        requestComments[requestId].push(commentId);
        
        // Update request activity
        request.lastActivity = uint64(block.timestamp);
        request.commentCount++;
        
        // Update rate limiting
        userLastPostTime[msg.sender] = block.timestamp;
        
        emit CommentPosted(requestId, commentId, msg.sender, cid, parentCommentId);
    }
    
    /*//////////////////////////////////////////////////////////////
                             MODERATION
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Change request status (moderator only)
    /// @param requestId Request to update
    /// @param newStatus New status
    function setRequestStatus(uint256 requestId, Status newStatus) external {
        Request storage request = requests[requestId];
        if (request.author == address(0)) revert Errors.InvalidInput("Request does not exist");
        
        _requireModerator(request.communityId, msg.sender);
        
        request.status = newStatus;
        emit RequestStatusChanged(requestId, newStatus, msg.sender);
    }
    
    /// @notice Moderate a comment (hide/unhide)
    /// @param commentId Comment to moderate
    /// @param hide Whether to hide the comment
    function moderateComment(uint256 commentId, bool hide) external {
        Comment storage comment = comments[commentId];
        if (comment.author == address(0)) revert Errors.InvalidInput("Comment does not exist");
        
        Request storage request = requests[comment.requestId];
        _requireModerator(request.communityId, msg.sender);
        
        comment.isModerated = hide;

        emit CommentModerated(comment.requestId, commentId, msg.sender, hide);
    }
    
    /*//////////////////////////////////////////////////////////////
                              VIEW FUNCTIONS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Get request details
    /// @param requestId Request ID
    /// @return request Request data
    function getRequest(uint256 requestId) external view returns (Request memory request) {
        request = requests[requestId];
        if (request.author == address(0)) revert Errors.InvalidInput("Request does not exist");
    }
    
    /// @notice Get comment details
    /// @param commentId Comment ID
    /// @return comment Comment data
    function getComment(uint256 commentId) external view returns (Comment memory comment) {
        comment = comments[commentId];
        if (comment.author == address(0)) revert Errors.InvalidInput("Comment does not exist");
    }
    
    /// @notice Get all requests for a community
    /// @param communityId Community ID
    /// @return requestIds Array of request IDs
    function getCommunityRequests(uint256 communityId) external view returns (uint256[] memory) {
        if (!communityBound || communityId != boundCommunityId) {
            return new uint256[](0);
        }
        return localRequests;
    }
    
    /// @notice Get all comments for a request
    /// @param requestId Request ID
    /// @return commentIds Array of comment IDs
    function getRequestComments(uint256 requestId) external view returns (uint256[] memory) {
        return requestComments[requestId];
    }
    
    /// @notice Get requests by tag (view helper - off-chain filtering recommended for gas efficiency)
    /// @param communityId Community ID
    /// @param tag Tag to filter by
    /// @return requestIds Matching request IDs
    function getRequestsByTag(uint256 communityId, string calldata tag) 
        external 
        view 
        returns (uint256[] memory requestIds) 
    {
        if (!communityBound || communityId != boundCommunityId) {
            return new uint256[](0);
        }

        return _getRequestsByTag(tag);
    }

    /// @notice Get requests by tag for the bound immutable community context
    function getRequestsByTag(string calldata tag)
        external
        view
        returns (uint256[] memory requestIds)
    {
        if (!communityBound) {
            return new uint256[](0);
        }

        return _getRequestsByTag(tag);
    }

    function _getRequestsByTag(string calldata tag)
        internal
        view
        returns (uint256[] memory requestIds)
    {

        uint256[] memory allRequests = localRequests;
        uint256[] memory matching = new uint256[](allRequests.length);
        uint256 matchCount = 0;
        
        for (uint256 i = 0; i < allRequests.length; i++) {
            Request storage request = requests[allRequests[i]];
            for (uint256 j = 0; j < request.tags.length; j++) {
                if (keccak256(bytes(request.tags[j])) == keccak256(bytes(tag))) {
                    matching[matchCount++] = allRequests[i];
                    break;
                }
            }
        }
        
        // Resize array to actual match count
        requestIds = new uint256[](matchCount);
        for (uint256 i = 0; i < matchCount; i++) {
            requestIds[i] = matching[i];
        }
    }
    
    /*//////////////////////////////////////////////////////////////
                            INTERNAL HELPERS
    //////////////////////////////////////////////////////////////*/
    
    /// @notice Bind hub to a single community on first request, then enforce it
    function _bindOrRequireCommunity(uint256 communityId) internal {
        if (!communityBound) {
            try communityRegistry.getCommunity(communityId) returns (CommunityRegistry.Community memory) {
                boundCommunityId = communityId;
                communityBound = true;
                return;
            } catch {
                revert Errors.InvalidInput("Community does not exist");
            }
        }

        if (communityId != boundCommunityId) {
            revert Errors.InvalidInput("Community mismatch");
        }
    }
    
    /// @notice Require community moderator privileges
    /// @param communityId Community ID
    /// @param user User to check
    function _requireModerator(uint256 communityId, address user) internal view {
        if (!communityRegistry.hasRole(communityId, user, communityRegistry.MODERATOR_ROLE()) &&
            !communityRegistry.communityAdmins(communityId, user)) {
            revert Errors.NotAuthorized(user);
        }
    }
    
    /// @notice Require community admin privileges
    /// @param communityId Community ID
    /// @param user User to check
    function _requireCommunityAdmin(uint256 communityId, address user) internal view {
        if (!communityRegistry.communityAdmins(communityId, user)) {
            revert Errors.NotAuthorized(user);
        }
    }
    
    /// @notice Check rate limiting for user posts
    /// @param user User to check
    function _requireNotRateLimited(address user) internal view {
        uint256 lastPost = userLastPostTime[user];
        
        // Skip rate limiting for first post (lastPost == 0)
        if (lastPost == 0) {
            return;
        }
        
        // Basic rate limiting: max 10 posts per day
        uint256 dayStart = (block.timestamp / 1 days) * 1 days;
        if (lastPost >= dayStart) {
            if (userRequestCount[user] >= 10) {
                revert Errors.InvalidInput("Rate limit exceeded");
            }
        }
        
        // Minimum time between posts: 1 minute
        if (block.timestamp - lastPost < 60) {
            revert Errors.InvalidInput("Post too soon after previous post");
        }
    }
}
