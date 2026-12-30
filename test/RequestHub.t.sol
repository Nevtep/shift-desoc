// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import "contracts/modules/RequestHub.sol";
import "contracts/modules/CommunityRegistry.sol";
import "contracts/modules/ParamController.sol";
import "contracts/libs/Errors.sol";
import "contracts/libs/Roles.sol";
import "contracts/core/ShiftAccessManager.sol";
import "contracts/libs/Types.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";

contract RequestHubTest is Test {
    RequestHub requestHub;
    CommunityRegistry communityRegistry;
    ShiftAccessManager manager;
    
    // Test accounts
    address admin = makeAddr("admin");
    address user1 = makeAddr("user1");
    address user2 = makeAddr("user2");
    address moderator = makeAddr("moderator");
    
    // Test data
    uint256 communityId;
    uint256 secondaryCommunityId;
    string constant TITLE = "Test Request";
    string constant CID = "QmTestContentHash";
    string[] tags = ["development", "urgent"];
    string constant COMMENT_CID = "QmCommentHash";
    
    event RequestCreated(
        uint256 indexed requestId,
        uint256 indexed communityId, 
        address indexed author,
        string title,
        string cid,
        string[] tags
    );
    
    event CommentPosted(
        uint256 indexed requestId,
        uint256 indexed commentId,
        address indexed author,
        string cid,
        uint256 parentCommentId
    );
    
    event RequestStatusChanged(
        uint256 indexed requestId,
        RequestHub.Status indexed newStatus,
        address indexed moderator
    );
    
    function setUp() public {
        vm.startPrank(admin);
        
        // Deploy contracts
        ParamController paramController = new ParamController(admin);
        communityRegistry = new CommunityRegistry(address(paramController));
        paramController.setCommunityRegistry(address(communityRegistry));

        manager = new ShiftAccessManager(admin);

        // Create test community
        communityId = communityRegistry.registerCommunity(
            "Test Community",
            "A test community",
            "ipfs://test",
            0, // no parent community
            address(manager)
        );

        secondaryCommunityId = communityRegistry.registerCommunity(
            "Secondary Community",
            "Another test community",
            "ipfs://test-secondary",
            0,
            address(new ShiftAccessManager(admin))
        );


        requestHub = new RequestHub(address(communityRegistry), communityId);
        communityRegistry.setModuleAddress(communityId, keccak256("requestHub"), address(requestHub));

        // Grant moderator role
        manager.grantRole(Roles.COMMUNITY_MODERATOR_ROLE, moderator, 0);
        
        vm.stopPrank();
    }
    
    /*//////////////////////////////////////////////////////////////
                           REQUEST CREATION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testCreateRequest() public {
        vm.startPrank(user1);
        
        // Should emit RequestCreated event
        vm.expectEmit(true, true, true, true);
        emit RequestCreated(1, communityId, user1, TITLE, CID, tags);
        
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        assertEq(requestId, 1);
        
        // Verify request data
        RequestHub.Request memory request = requestHub.getRequest(requestId);
        assertEq(request.communityId, communityId);
        assertEq(request.author, user1);
        assertEq(request.title, TITLE);
        assertEq(request.cid, CID);
        assertEq(uint8(request.status), uint8(RequestHub.Status.OPEN_DEBATE));
        assertEq(request.createdAt, block.timestamp);
        assertEq(request.lastActivity, block.timestamp);
        assertEq(request.tags.length, 2);
        assertEq(request.tags[0], "development");
        assertEq(request.tags[1], "urgent");
        assertEq(request.commentCount, 0);
        
        vm.stopPrank();
    }
    
    function testCreateRequestInvalidCommunity() public {
        vm.startPrank(user1);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community mismatch"));
        requestHub.createRequest(999, TITLE, CID, tags);
        
        vm.stopPrank();
    }

    function testCreateRequestForAnotherCommunityReverts() public {
        vm.startPrank(user1);

        // Before the first request of the hub
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community mismatch"));
        requestHub.createRequest(secondaryCommunityId, "Wrong community request", CID, tags);

        requestHub.createRequest(communityId, TITLE, CID, tags);
        vm.warp(block.timestamp + 61);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community mismatch"));
        requestHub.createRequest(secondaryCommunityId, "Wrong community request", CID, tags);

        vm.stopPrank();
    }
    
    function testCreateRequestEmptyTitle() public {
        vm.startPrank(user1);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Title cannot be empty"));
        requestHub.createRequest(communityId, "", CID, tags);
        
        vm.stopPrank();
    }
    
    function testCreateRequestEmptyCid() public {
        vm.startPrank(user1);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Content CID cannot be empty"));
        requestHub.createRequest(communityId, TITLE, "", tags);
        
        vm.stopPrank();
    }
    
    function testCreateMultipleRequests() public {
        vm.startPrank(user1);
        
        uint256 requestId1 = requestHub.createRequest(communityId, "Request 1", "cid1", tags);
        
        // Wait 1 minute to avoid rate limiting
        vm.warp(block.timestamp + 61);
        
        uint256 requestId2 = requestHub.createRequest(communityId, "Request 2", "cid2", tags);
        
        assertEq(requestId1, 1);
        assertEq(requestId2, 2);
        
        uint256[] memory communityRequests = requestHub.getCommunityRequests(communityId);
        assertEq(communityRequests.length, 2);
        assertEq(communityRequests[0], 1);
        assertEq(communityRequests[1], 2);
        
        vm.stopPrank();
    }
    
    /*//////////////////////////////////////////////////////////////
                           COMMENT TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testPostComment() public {
        // Create request first
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.startPrank(user2);
        vm.warp(block.timestamp + 61); // Avoid rate limiting
        
        // Should emit CommentPosted event
        vm.expectEmit(true, true, true, true);
        emit CommentPosted(requestId, 1, user2, COMMENT_CID, 0);
        
        uint256 commentId = requestHub.postComment(requestId, 0, COMMENT_CID);
        
        assertEq(commentId, 1);
        
        // Verify comment data
        RequestHub.Comment memory comment = requestHub.getComment(commentId);
        assertEq(comment.requestId, requestId);
        assertEq(comment.author, user2);
        assertEq(comment.cid, COMMENT_CID);
        assertEq(comment.parentCommentId, 0);
        assertEq(comment.createdAt, block.timestamp);
        assertEq(comment.isModerated, false);
        
        // Verify request was updated
        RequestHub.Request memory request = requestHub.getRequest(requestId);
        assertEq(request.commentCount, 1);
        assertEq(request.lastActivity, block.timestamp);
        
        uint256[] memory comments = requestHub.getRequestComments(requestId);
        assertEq(comments.length, 1);
        assertEq(comments[0], 1);
        
        vm.stopPrank();
    }
    
    function testPostReplyComment() public {
        // Create request and parent comment
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.prank(user2);
        vm.warp(block.timestamp + 61);
        uint256 parentCommentId = requestHub.postComment(requestId, 0, "parent comment");
        
        // Post reply
        vm.startPrank(user1);
        vm.warp(block.timestamp + 61);
        
        uint256 replyId = requestHub.postComment(requestId, parentCommentId, "reply comment");
        
        RequestHub.Comment memory reply = requestHub.getComment(replyId);
        assertEq(reply.parentCommentId, parentCommentId);
        
        vm.stopPrank();
    }
    
    function testPostCommentNonexistentRequest() public {
        vm.startPrank(user1);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Request does not exist"));
        requestHub.postComment(999, 0, COMMENT_CID);
        
        vm.stopPrank();
    }
    
    function testPostCommentInvalidParent() public {
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.startPrank(user2);
        vm.warp(block.timestamp + 61);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Parent comment not in this request"));
        requestHub.postComment(requestId, 999, COMMENT_CID);
        
        vm.stopPrank();
    }
    
    function testPostCommentEmptyCid() public {
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.startPrank(user2);
        vm.warp(block.timestamp + 61);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Content CID cannot be empty"));
        requestHub.postComment(requestId, 0, "");
        
        vm.stopPrank();
    }
    
    /*//////////////////////////////////////////////////////////////
                           MODERATION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testSetRequestStatus() public {
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.startPrank(moderator);
        
        // Should emit RequestStatusChanged event
        vm.expectEmit(true, true, true, true);
        emit RequestStatusChanged(requestId, RequestHub.Status.FROZEN, moderator);
        
        requestHub.setRequestStatus(requestId, RequestHub.Status.FROZEN);
        
        RequestHub.Request memory request = requestHub.getRequest(requestId);
        assertEq(uint8(request.status), uint8(RequestHub.Status.FROZEN));
        
        vm.stopPrank();
    }
    
    function testSetRequestStatusUnauthorized() public {
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.startPrank(user2);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user2));
        requestHub.setRequestStatus(requestId, RequestHub.Status.FROZEN);
        
        vm.stopPrank();
    }
    
    function testSetRequestStatusNonexistentRequest() public {
        vm.startPrank(moderator);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Request does not exist"));
        requestHub.setRequestStatus(999, RequestHub.Status.FROZEN);
        
        vm.stopPrank();
    }
    
    function testPostCommentOnFrozenRequest() public {
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        // Freeze the request
        vm.prank(moderator);
        requestHub.setRequestStatus(requestId, RequestHub.Status.FROZEN);
        
        vm.startPrank(user2);
        vm.warp(block.timestamp + 61);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Request is not open for comments"));
        requestHub.postComment(requestId, 0, COMMENT_CID);
        
        vm.stopPrank();
    }
    
    function testModerateComment() public {
        // Create request and comment
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.prank(user2);
        vm.warp(block.timestamp + 61);
        uint256 commentId = requestHub.postComment(requestId, 0, COMMENT_CID);
        
        // Moderate comment
        vm.prank(moderator);
        requestHub.moderateComment(commentId, true);
        
        RequestHub.Comment memory comment = requestHub.getComment(commentId);
        assertEq(comment.isModerated, true);
        
        // Unmoderate
        vm.prank(moderator);
        requestHub.moderateComment(commentId, false);
        
        comment = requestHub.getComment(commentId);
        assertEq(comment.isModerated, false);
    }
    
    function testModerateCommentUnauthorized() public {
        // Create request and comment
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.prank(user2);
        vm.warp(block.timestamp + 61);
        uint256 commentId = requestHub.postComment(requestId, 0, COMMENT_CID);
        
        vm.startPrank(user1);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user1));
        requestHub.moderateComment(commentId, true);
        
        vm.stopPrank();
    }
    
    /*//////////////////////////////////////////////////////////////
                           RATE LIMITING TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testRateLimitingMinimumTime() public {
        vm.startPrank(user1);
        
        requestHub.createRequest(communityId, TITLE, CID, tags);
        
        // Try to post immediately - should fail
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Post too soon after previous post"));
        requestHub.createRequest(communityId, "Second Request", CID, tags);
        
        // Wait 1 minute - should succeed
        vm.warp(block.timestamp + 61);
        requestHub.createRequest(communityId, "Second Request", CID, tags);
        
        vm.stopPrank();
    }
    
    function testRateLimitingComments() public {
        vm.prank(user1);
        uint256 requestId = requestHub.createRequest(communityId, TITLE, CID, tags);
        
        vm.startPrank(user2);
        vm.warp(block.timestamp + 61);
        
        requestHub.postComment(requestId, 0, "Comment 1");
        
        // Try to comment immediately - should fail
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Post too soon after previous post"));
        requestHub.postComment(requestId, 0, "Comment 2");
        
        // Wait 1 minute - should succeed
        vm.warp(123); // 62 + 61 = 123
        requestHub.postComment(requestId, 0, "Comment 2");
        
        vm.stopPrank();
    }

    function testRateLimitResetsNextDay() public {
        vm.startPrank(user1);

        for (uint256 i = 0; i < 10; i++) {
            requestHub.createRequest(communityId, string(abi.encodePacked("Request ", vm.toString(i))), CID, tags);
            if (i < 9) {
                vm.warp(block.timestamp + 61);
            }
        }

        vm.warp(block.timestamp + 61);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Rate limit exceeded"));
        requestHub.createRequest(communityId, "Blocked same day", CID, tags);

        vm.warp(block.timestamp + 1 days);
        uint256 requestId = requestHub.createRequest(communityId, "Allowed next day", CID, tags);
        assertGt(requestId, 0);

        vm.stopPrank();
    }
    
    /*//////////////////////////////////////////////////////////////
                           VIEW FUNCTION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testGetRequestsByTag() public {
        vm.startPrank(user1);
        
        // Create requests with different tags
        string[] memory tags1 = new string[](1);
        tags1[0] = "development";
        uint256 req1 = requestHub.createRequest(communityId, "Dev Request 1", "cid1", tags1);
        
        vm.warp(block.timestamp + 61);
        string[] memory tags2 = new string[](2);
        tags2[0] = "development";
        tags2[1] = "urgent";
        uint256 req2 = requestHub.createRequest(communityId, "Dev Request 2", "cid2", tags2);
        
        vm.warp(block.timestamp + 61);
        string[] memory tags3 = new string[](1);
        tags3[0] = "marketing";
        requestHub.createRequest(communityId, "Marketing Request", "cid3", tags3);
        
        // Search by tag
        uint256[] memory devRequests = requestHub.getRequestsByTag(communityId, "development");
        assertEq(devRequests.length, 2);
        assertEq(devRequests[0], req1);
        assertEq(devRequests[1], req2);
        
        uint256[] memory urgentRequests = requestHub.getRequestsByTag(communityId, "urgent");
        assertEq(urgentRequests.length, 1);
        assertEq(urgentRequests[0], req2);
        
        uint256[] memory marketingRequests = requestHub.getRequestsByTag(communityId, "marketing");
        assertEq(marketingRequests.length, 1);
        
        uint256[] memory nonexistentRequests = requestHub.getRequestsByTag(communityId, "nonexistent");
        assertEq(nonexistentRequests.length, 0);
        
        vm.stopPrank();
    }
    
    function testGetNonexistentRequest() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Request does not exist"));
        requestHub.getRequest(999);
    }
    
    function testGetNonexistentComment() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Comment does not exist"));
        requestHub.getComment(999);
    }
}

/// @dev SHI-351: the hub is deployed with the id the registry will assign next, like every module of a community. The
///      registration comes later, and the registry lists the hub in the same transaction (wizard) or a later one (scripts).
contract RequestHubDeploymentTest is Test {
    bytes32 internal constant HUB_KEY = keccak256("requestHub");

    CommunityRegistry internal registry;
    RequestHub internal hub;
    address internal deployer = makeAddr("deployer");
    address internal stranger = makeAddr("stranger");
    uint256 internal otherId;
    uint256 internal ownId;
    string[] internal tags;

    function setUp() public {
        ParamController params = new ParamController(address(this));
        registry = new CommunityRegistry(address(params));
        params.setCommunityRegistry(address(registry));
        otherId = _register(stranger);
        ownId = registry.nextCommunityId();
        hub = new RequestHub(address(registry), ownId);
    }

    function _register(address creator) internal returns (uint256 id) {
        address manager = address(new ShiftAccessManager(creator));
        vm.prank(creator);
        id = registry.registerCommunity("New", "", "ipfs://new", 0, manager);
    }

    function _list(address creator, uint256 id, address requestHub) internal {
        vm.prank(creator);
        registry.setModuleAddress(id, HUB_KEY, requestHub);
    }

    function _expectRefused(uint256 id, string memory reason) internal {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, reason));
        hub.createRequest(id, "title", "cid", tags);
    }

    function testAStrangerCannotUseOrMoveTheHubWhileItIsDeployed() public {
        // Deployed, not registered
        assertEq(hub.communityId(), ownId);
        _expectRefused(otherId, "Community mismatch");
        _expectRefused(ownId, "Community does not exist");

        // Registered, not listed yet
        assertEq(_register(deployer), ownId);
        _expectRefused(otherId, "Community mismatch");
        _expectRefused(ownId, "RequestHub not registered for community");

        // A stranger who lists it in a community of their own gains nothing
        _list(stranger, otherId, address(hub));
        _expectRefused(otherId, "Community mismatch");
        _expectRefused(ownId, "RequestHub not registered for community");
        assertEq(hub.nextRequestId(), 1, "nothing was created");

        // Listed by its community: it opens
        _list(deployer, ownId, address(hub));
        vm.prank(stranger);
        assertEq(hub.createRequest(ownId, "title", "cid", tags), 1);
        assertEq(hub.communityId(), ownId);
        _expectRefused(otherId, "Community mismatch");
    }

    /// @dev Anyone can register the id first. The deploy stops then: the hub keeps its id and never serves the community
    ///      the deployer gets.
    function testTakingTheIdDoesNotChangeTheCommunityOfTheHub() public {
        assertEq(_register(stranger), ownId);
        uint256 deployedId = _register(deployer);
        _list(deployer, deployedId, address(hub));

        assertEq(hub.communityId(), ownId);
        _expectRefused(deployedId, "Community mismatch");
        _expectRefused(ownId, "RequestHub not registered for community");
    }

    function testAReplacedHubTakesNoNewRequestsButKeepsItsDiscussions() public {
        _register(deployer);
        _list(deployer, ownId, address(hub));
        vm.prank(deployer);
        uint256 requestId = hub.createRequest(ownId, "title", "cid", tags);

        _list(deployer, ownId, address(new RequestHub(address(registry), ownId)));

        _expectRefused(ownId, "RequestHub not registered for community");
        vm.prank(stranger);
        assertEq(hub.postComment(requestId, 0, "comment"), 1);
        vm.prank(deployer);
        hub.setRequestStatus(requestId, RequestHub.Status.ARCHIVED);
    }
}
