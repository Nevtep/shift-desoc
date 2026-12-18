// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {PositionManager} from "contracts/modules/PositionManager.sol";
import {Roles} from "contracts/libs/Roles.sol";

contract CommunityRegistryMock {
    struct ModuleAddresses {
        address accessManager;
        address membershipToken;
        address governor;
        address timelock;
        address countingMultiChoice;
        address requestHub;
        address draftsManager;
        address engagementsManager;
        address valuableActionRegistry;
        address verifierPowerToken;
        address verifierElection;
        address verifierManager;
        address valuableActionSBT;
        address positionManager;
        address credentialManager;
        address cohortRegistry;
        address investmentCohortManager;
        address revenueRouter;
        address treasuryVault;
        address treasuryAdapter;
        address paramController;
        address commerceDisputes;
        address marketplace;
        address storeCatalog;
        address sbtPermissions;
        address positionSanctions;
        address housingManager;
        address projectFactory;
    }

    mapping(uint256 => ModuleAddresses) internal modulesByCommunity;

    function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external {
        modulesByCommunity[communityId] = modules;
    }

    function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory) {
        return modulesByCommunity[communityId];
    }
}

contract RevenueRouterMock {
    uint256 public lastRegistered;
    uint256 public lastUnregistered;

    function registerPosition(uint256 tokenId) external {
        lastRegistered = tokenId;
    }

    function unregisterPosition(uint256 tokenId) external {
        lastUnregistered = tokenId;
    }
}

contract MembershipTokenMock {
    mapping(address => uint256) public balanceOf;
    bool public failing;

    function setFailing(bool value) external {
        failing = value;
    }

    function mint(address to, uint256 amount, string calldata) external {
        if (failing) revert("holdings cap");
        balanceOf[to] += amount;
    }
}

contract PositionManagerTest is Test {
    ValuableActionRegistry registry;
    ValuableActionSBT sbt;
    PositionManager manager;
    AccessManager accessManager;
    CommunityRegistryMock communityRegistry;
    RevenueRouterMock router;
    MembershipTokenMock token;

    address governance = makeAddr("governance");
    address moderator = makeAddr("moderator");
    address user = makeAddr("user");

    uint256 constant COMMUNITY_ID = 1;
    bytes32 constant ROLE_TYPE = bytes32("role:ops");
    uint64 constant MOD_ROLE = 1;

    function setUp() public {
        communityRegistry = new CommunityRegistryMock();
        accessManager = new AccessManager(governance);
        registry = new ValuableActionRegistry(address(accessManager), address(communityRegistry), governance, COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        token = new MembershipTokenMock();
        manager = new PositionManager(
            address(accessManager), address(registry), address(sbt), address(token), COMMUNITY_ID
        );
        router = new RevenueRouterMock();

        communityRegistry.setModuleAddresses(
            COMMUNITY_ID,
            CommunityRegistryMock.ModuleAddresses({
                accessManager: address(accessManager),
                membershipToken: address(0),
                governor: address(0xBEEF),
                timelock: governance,
                countingMultiChoice: address(0),
                requestHub: address(0),
                draftsManager: address(0),
                engagementsManager: address(0),
                valuableActionRegistry: address(registry),
                verifierPowerToken: address(0),
                verifierElection: address(0),
                verifierManager: address(0),
                valuableActionSBT: address(0),
                positionManager: address(manager),
                credentialManager: address(0),
                cohortRegistry: address(0),
                investmentCohortManager: address(0),
                revenueRouter: address(router),
                treasuryVault: address(0),
                treasuryAdapter: address(0),
                paramController: address(0),
                commerceDisputes: address(0),
                marketplace: address(0),
                storeCatalog: address(0),
                sbtPermissions: address(0),
                positionSanctions: address(0),
                housingManager: address(0),
                projectFactory: address(0)
            })
        );

        vm.startPrank(governance, governance);
        bytes4[] memory sbtSelectors = new bytes4[](6);
        sbtSelectors[0] = sbt.mintEngagement.selector;
        sbtSelectors[1] = sbt.mintPosition.selector;
        sbtSelectors[2] = sbt.mintInvestment.selector;
        sbtSelectors[3] = sbt.setEndedAt.selector;
        sbtSelectors[4] = sbt.closePositionToken.selector;
        sbtSelectors[5] = sbt.mintRoleFromPosition.selector;
        accessManager.setTargetFunctionRole(address(sbt), sbtSelectors, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);

        bytes4[] memory registryIssuerSelectors = new bytes4[](3);
        registryIssuerSelectors[0] = registry.issuePosition.selector;
        registryIssuerSelectors[1] = registry.closePositionToken.selector;
        registryIssuerSelectors[2] = registry.issueRoleFromPosition.selector;
        accessManager.setTargetFunctionRole(
            address(registry),
            registryIssuerSelectors,
            Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE
        );

        registry.setValuableActionSBT(address(sbt));
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(registry), 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, address(manager), 0);
        registry.setIssuanceModule(address(manager), true);
        manager.setRevenueRouter(address(router));
        manager.definePositionType(ROLE_TYPE, 10, true, 0);
        vm.stopPrank();

        vm.startPrank(governance, governance);
        accessManager.grantRole(MOD_ROLE, moderator, 0);
        accessManager.grantRole(MOD_ROLE, governance, 0);
        bytes4[] memory selectors = new bytes4[](4);
        selectors[0] = manager.definePositionType.selector;
        selectors[1] = manager.approveApplication.selector;
        selectors[2] = manager.closePosition.selector;
        selectors[3] = manager.rejectApplication.selector;
        accessManager.setTargetFunctionRole(address(manager), selectors, MOD_ROLE);
        vm.stopPrank();
    }

    function testDefinePositionTypeByModerator() public {
        bytes32 newRole = bytes32("role:new");
        vm.prank(moderator);
        manager.definePositionType(newRole, 5, true, 0);

        (, uint32 points, bool active) = manager.positionTypes(newRole);
        assertEq(points, 5);
        assertTrue(active);
    }

    // ---- Membership grant per position type (positions carry governance weight) ----

    function testNoGrantMintsNothing() public {
        assertEq(manager.membershipGrant(ROLE_TYPE), 0);
        vm.prank(governance);
        manager.appoint(user, ROLE_TYPE, "");
        assertEq(token.balanceOf(user), 0);
    }

    function testDefiningATypeSetsItsGrantInTheSameCall() public {
        vm.startPrank(governance);
        vm.expectEmit(true, true, false, true, address(manager));
        emit PositionManager.PositionTypeDefined(ROLE_TYPE, COMMUNITY_ID, 10, true, 7 ether);
        manager.definePositionType(ROLE_TYPE, 10, true, 7 ether);
        uint256 tokenId = manager.appoint(user, ROLE_TYPE, "");
        vm.stopPrank();

        assertEq(manager.membershipGrant(ROLE_TYPE), 7 ether);
        assertEq(token.balanceOf(user), 7 ether);
        assertEq(sbt.ownerOf(tokenId), user);
    }

    function testRedefiningATypeReplacesItsGrant() public {
        vm.startPrank(governance);
        manager.definePositionType(ROLE_TYPE, 10, true, 7 ether);
        manager.definePositionType(ROLE_TYPE, 10, true, 0);
        manager.appoint(user, ROLE_TYPE, "");
        vm.stopPrank();

        assertEq(token.balanceOf(user), 0);
    }

    function testApprovedApplicationMintsTheGrant() public {
        vm.prank(governance);
        manager.definePositionType(ROLE_TYPE, 10, true, 3 ether);

        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, bytes("evidence"));
        assertEq(token.balanceOf(user), 0, "an application alone grants nothing");

        vm.prank(moderator);
        manager.approveApplication(appId, bytes("metadata"));
        assertEq(token.balanceOf(user), 3 ether);
    }

    function testARefusedMintNeverBlocksTheAssignment() public {
        vm.startPrank(governance);
        manager.definePositionType(ROLE_TYPE, 10, true, 5 ether);
        token.setFailing(true);
        vm.expectEmit(true, true, false, true, address(manager));
        emit PositionManager.PositionMembershipSkipped(user, ROLE_TYPE, 5 ether);
        uint256 tokenId = manager.appoint(user, ROLE_TYPE, "");
        vm.stopPrank();

        assertEq(sbt.ownerOf(tokenId), user, "the position is still issued");
        assertEq(router.lastRegistered(), tokenId, "and still shares revenue");
        assertEq(token.balanceOf(user), 0);
    }

    function testConstructorRejectsAZeroMembershipToken() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        new PositionManager(address(accessManager), address(registry), address(sbt), address(0), COMMUNITY_ID);
    }

    function testAppointMintsAndRegistersLikeAnApproval() public {
        vm.prank(governance);
        uint256 tokenId = manager.appoint(user, ROLE_TYPE, bytes("metadata"));

        assertEq(sbt.ownerOf(tokenId), user);
        assertEq(router.lastRegistered(), tokenId);
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertEq(uint256(data.kind), uint256(ValuableActionSBT.TokenKind.POSITION));
        assertEq(data.roleTypeId, ROLE_TYPE);
        assertEq(data.points, 10);
    }

    function testAppointRespectsAuthorityCapAndActiveType() public {
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        manager.appoint(user, ROLE_TYPE, "");

        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        manager.appoint(address(0), ROLE_TYPE, "");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown roleTypeId"));
        manager.appoint(user, bytes32("role:none"), "");
        accessManager.setTargetFunctionRole(address(manager), _capSelector(), accessManager.ADMIN_ROLE());
        manager.setPositionTypeCap(ROLE_TYPE, 1);
        manager.appoint(user, ROLE_TYPE, "");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Position type full"));
        manager.appoint(address(0x2222), ROLE_TYPE, "");
        vm.stopPrank();

        vm.prank(governance);
        manager.definePositionType(ROLE_TYPE, 10, false, 0);
        vm.prank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Position type inactive"));
        manager.appoint(user, ROLE_TYPE, "");
    }

    function _capSelector() internal view returns (bytes4[] memory s) {
        s = new bytes4[](1);
        s[0] = manager.setPositionTypeCap.selector;
    }

    function testApplyAndApproveFlow() public {
        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, bytes("evidence"));
        assertEq(appId, 1);

        vm.prank(governance);
        uint256 positionTokenId = manager.approveApplication(appId, bytes("metadata"));
        assertEq(positionTokenId, 1);
        assertEq(router.lastRegistered(), positionTokenId);

        ValuableActionSBT.TokenData memory data = sbt.getTokenData(positionTokenId);
        assertEq(uint256(data.kind), uint256(ValuableActionSBT.TokenKind.POSITION));
        assertEq(data.communityId, COMMUNITY_ID);
        assertEq(data.roleTypeId, ROLE_TYPE);
        assertEq(data.points, 10);
        assertEq(data.endedAt, 0);
    }

    function testCloseSuccessMintsRole() public {
        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, bytes("evidence"));

        vm.prank(governance);
        uint256 positionTokenId = manager.approveApplication(appId, bytes("metadata"));
        ValuableActionSBT.TokenData memory beforeClose = sbt.getTokenData(positionTokenId);

        vm.warp(1000);
        vm.prank(governance);
        uint256 roleTokenId = manager.closePosition(positionTokenId, PositionManager.CloseOutcome.SUCCESS, bytes("role"));

        assertGt(roleTokenId, 0);

        ValuableActionSBT.TokenData memory posData = sbt.getTokenData(positionTokenId);
        ValuableActionSBT.TokenData memory roleData = sbt.getTokenData(roleTokenId);

        assertEq(posData.endedAt, block.timestamp);
        assertEq(posData.closeOutcome, uint8(PositionManager.CloseOutcome.SUCCESS));
        assertEq(uint256(roleData.kind), uint256(ValuableActionSBT.TokenKind.ROLE));
        assertEq(roleData.roleTypeId, ROLE_TYPE);
        assertEq(roleData.communityId, COMMUNITY_ID);
        assertEq(roleData.points, beforeClose.points);
        assertEq(roleData.issuedAt, beforeClose.issuedAt);
        assertEq(roleData.endedAt, posData.endedAt);
        assertEq(router.lastUnregistered(), positionTokenId);
    }

    function testCloseNeutralNoRole() public {
        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, bytes("evidence"));

        vm.prank(governance);
        uint256 positionTokenId = manager.approveApplication(appId, bytes("metadata"));

        uint256 nextBefore = sbt.nextTokenId();

        vm.prank(governance);
        uint256 roleTokenId = manager.closePosition(positionTokenId, PositionManager.CloseOutcome.NEUTRAL, "");

        assertEq(roleTokenId, 0);
        assertEq(sbt.nextTokenId(), nextBefore); // no new token minted

        ValuableActionSBT.TokenData memory posData = sbt.getTokenData(positionTokenId);
        assertEq(posData.closeOutcome, uint8(PositionManager.CloseOutcome.NEUTRAL));
        assertGt(posData.endedAt, 0);
    }

    function testCannotCloseTwice() public {
        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, bytes("evidence"));
        vm.prank(governance);
        uint256 positionTokenId = manager.approveApplication(appId, bytes("metadata"));

        vm.prank(governance);
        manager.closePosition(positionTokenId, PositionManager.CloseOutcome.NEGATIVE, "");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Position already closed"));
        vm.prank(governance);
        manager.closePosition(positionTokenId, PositionManager.CloseOutcome.NEUTRAL, "");
    }

    function testUnauthorizedActionsRevert() public {
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.definePositionType(bytes32("x"), 1, true, 0);

        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, bytes("evidence"));
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.approveApplication(appId, "");

        vm.prank(governance);
        uint256 positionTokenId = manager.approveApplication(appId, "meta");
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.closePosition(positionTokenId, PositionManager.CloseOutcome.SUCCESS, "");
    }

    /*//////////////////////////////////////////////////////////////
                 SHI-282 T3: reject and withdraw positions
    //////////////////////////////////////////////////////////////*/

    event PositionRejected(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId, bytes reason);
    event PositionWithdrawn(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId);

    function testRoleHolderRejectsPendingPositionApplication() public {
        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, "evidence");

        vm.expectEmit(true, true, true, true);
        emit PositionRejected(appId, user, ROLE_TYPE, bytes("not now"));
        vm.prank(moderator);
        manager.rejectApplication(appId, bytes("not now"));

        (, , , uint8 status, ) = manager.applications(appId);
        assertEq(status, 3);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(moderator);
        manager.approveApplication(appId, "");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(moderator);
        manager.rejectApplication(appId, "");
    }

    function testStrangerCannotRejectPosition() public {
        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, "evidence");
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.rejectApplication(appId, "");
    }

    function testApplicantWithdrawsPositionApplication() public {
        vm.prank(user);
        uint256 appId = manager.applyForPosition(ROLE_TYPE, "evidence");

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, moderator));
        vm.prank(moderator);
        manager.withdrawApplication(appId);

        vm.expectEmit(true, true, true, true);
        emit PositionWithdrawn(appId, user, ROLE_TYPE);
        vm.prank(user);
        manager.withdrawApplication(appId);
        (, , , uint8 status, ) = manager.applications(appId);
        assertEq(status, 4);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(moderator);
        manager.approveApplication(appId, "");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(user);
        manager.withdrawApplication(appId);
    }

    /*//////////////////////////////////////////////////////////////
                        S23: holder cap per position type
    //////////////////////////////////////////////////////////////*/
    function _apply(address who) internal returns (uint256 appId) {
        vm.prank(who);
        appId = manager.applyForPosition(ROLE_TYPE, "");
    }

    function testHolderCapBlocksApprovalWhenFullAndZeroMeansNoLimit() public {
        vm.prank(governance);
        manager.setPositionTypeCap(ROLE_TYPE, 1);
        uint256 first = _apply(user);
        uint256 second = _apply(makeAddr("second"));
        vm.prank(governance);
        manager.approveApplication(first, "");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Position type full"));
        vm.prank(governance);
        manager.approveApplication(second, "");

        vm.prank(governance);
        manager.setPositionTypeCap(ROLE_TYPE, 0);
        vm.prank(governance);
        manager.approveApplication(second, "");
        assertEq(manager.activeHolders(ROLE_TYPE), 2);
    }

    function testFullPositionTypeRejectsNewApplications() public {
        vm.prank(governance);
        manager.setPositionTypeCap(ROLE_TYPE, 1);
        uint256 first = _apply(user);
        uint256 second = _apply(makeAddr("second"));
        vm.prank(governance);
        uint256 tokenId = manager.approveApplication(first, "");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Position type full"));
        vm.prank(makeAddr("third"));
        manager.applyForPosition(ROLE_TYPE, "");
        assertEq(manager.nextAppId(), 3);

        // an application filed before the type filled stays pending and can still be rejected
        vm.prank(governance);
        manager.rejectApplication(second, "");

        // a freed slot opens applications again
        vm.prank(governance);
        manager.closePosition(tokenId, PositionManager.CloseOutcome.NEUTRAL, "");
        assertEq(_apply(makeAddr("third")), 3);
    }

    function testOnlyAuthorityChangesCapAndTypeMustExist() public {
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.setPositionTypeCap(ROLE_TYPE, 1);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown roleTypeId"));
        vm.prank(governance);
        manager.setPositionTypeCap(bytes32("role:none"), 1);
    }

    function testPositionEndedOutsideTheManagerFreesTheSlot() public {
        vm.prank(governance);
        manager.setPositionTypeCap(ROLE_TYPE, 1);
        uint256 first = _apply(user);
        uint256 second = _apply(makeAddr("second"));
        vm.prank(governance);
        uint256 tokenId = manager.approveApplication(first, "");

        vm.prank(governance, governance);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, governance, 0);
        vm.prank(governance);
        sbt.setEndedAt(tokenId, uint64(block.timestamp));
        assertEq(manager.activeHolders(ROLE_TYPE), 0);

        // re-stamping an ended token changes nothing
        vm.prank(governance);
        sbt.setEndedAt(tokenId, uint64(block.timestamp));
        assertEq(manager.activeHolders(ROLE_TYPE), 0);

        vm.prank(governance);
        uint256 nextToken = manager.approveApplication(second, "");
        assertEq(manager.activeHolders(ROLE_TYPE), 1);

        vm.prank(governance);
        sbt.closePositionToken(nextToken, 1);
        assertEq(manager.activeHolders(ROLE_TYPE), 0);

        // clearing the end stamp reopens the position and is counted again
        vm.prank(governance);
        sbt.setEndedAt(nextToken, 0);
        assertEq(manager.activeHolders(ROLE_TYPE), 1);
    }
}
