// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {CredentialManager} from "contracts/modules/CredentialManager.sol";
import {MembershipInvites} from "contracts/modules/MembershipInvites.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {CommunityRegistryMock} from "./CredentialManager.t.sol";

contract ParamsMock {
    mapping(bytes32 => uint256) public values;

    function set(bytes32 key, uint256 value) external {
        values[key] = value;
    }

    function getUint256(uint256, bytes32 key) external view returns (uint256) {
        return values[key];
    }
}

contract MembershipInvitesTest is Test {
    ValuableActionRegistry registry;
    ValuableActionSBT sbt;
    CredentialManager credentials;
    MembershipInvites invites;
    AccessManager accessManager;
    CommunityRegistryMock communityRegistry;
    ParamsMock params;

    address governance = makeAddr("governance");
    address founder = makeAddr("founder");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");

    uint256 constant COMMUNITY_ID = 1;
    bytes32 memberCourse;

    function setUp() public {
        communityRegistry = new CommunityRegistryMock();
        accessManager = new AccessManager(governance);
        registry = new ValuableActionRegistry(address(accessManager), address(communityRegistry), governance, COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        credentials = new CredentialManager(address(accessManager), address(registry), address(sbt), COMMUNITY_ID);
        params = new ParamsMock();
        invites = new MembershipInvites(address(credentials), address(params), COMMUNITY_ID);
        memberCourse = credentials.MEMBER_COURSE();

        CommunityRegistryMock.ModuleAddresses memory m;
        m.governor = address(0xBEEF);
        m.timelock = governance;
        m.valuableActionRegistry = address(registry);
        communityRegistry.setModuleAddresses(COMMUNITY_ID, m);

        vm.startPrank(governance);
        registry.setValuableActionSBT(address(sbt));
        bytes4[] memory sbtSel = new bytes4[](2);
        sbtSel[0] = sbt.mintEngagement.selector;
        sbtSel[1] = sbt.setEndedAt.selector;
        accessManager.setTargetFunctionRole(address(sbt), sbtSel, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        bytes4[] memory regSel = new bytes4[](1);
        regSel[0] = registry.issueEngagement.selector;
        accessManager.setTargetFunctionRole(address(registry), regSel, Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(registry), 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(credentials), 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, address(credentials), 0);
        bytes4[] memory credSel = new bytes4[](2);
        credSel[0] = credentials.approveApplication.selector;
        credSel[1] = credentials.grantCredential.selector;
        accessManager.setTargetFunctionRole(address(credentials), credSel, Roles.CREDENTIAL_MANAGER_APPROVER_ROLE);
        accessManager.grantRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, address(invites), 0);
        accessManager.grantRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, governance, 0);
        registry.setIssuanceModule(address(credentials), true);
        credentials.defineCourse(memberCourse, governance, true);
        credentials.grantCredential(memberCourse, founder);
        vm.stopPrank();
    }

    function testMemberInvitesAndInviteeAcceptsBecomingMember() public {
        vm.expectEmit(true, true, true, false);
        emit MembershipInvites.InviteSent(alice, founder, 0, COMMUNITY_ID);
        vm.prank(founder);
        invites.invite(alice);

        assertFalse(credentials.isMember(alice));
        vm.prank(alice);
        uint256 tokenId = invites.accept();

        assertTrue(credentials.isMember(alice));
        assertEq(credentials.memberTokenId(alice), tokenId);
        (address inviter,) = invites.invites(alice);
        assertEq(inviter, address(0));
        assertEq(invites.pendingInvites(founder), 0);
    }

    function testNonMemberCannotInvite() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, alice));
        vm.prank(alice);
        invites.invite(bob);
    }

    function testCannotInviteMemberZeroOrDuplicate() public {
        vm.prank(founder);
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        invites.invite(address(0));

        vm.prank(founder);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already a member"));
        invites.invite(founder);

        vm.prank(founder);
        invites.invite(alice);
        vm.prank(founder);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invite already open"));
        invites.invite(alice);
    }

    function testExpiredInviteCannotBeAcceptedButCanBeReissued() public {
        vm.prank(founder);
        invites.invite(alice);

        vm.warp(block.timestamp + 7 days + 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invite expired"));
        vm.prank(alice);
        invites.accept();

        vm.prank(founder);
        invites.invite(alice);
        assertEq(invites.pendingInvites(founder), 1, "replaced invite does not double count");
        vm.prank(alice);
        invites.accept();
        assertTrue(credentials.isMember(alice));
    }

    function testTtlAndPendingLimitComeFromParameters() public {
        params.set(invites.INVITE_TTL(), 1 days);
        params.set(invites.MAX_PENDING_INVITES(), 2);

        vm.startPrank(founder);
        invites.invite(alice);
        invites.invite(bob);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Too many pending invites"));
        invites.invite(carol);
        vm.stopPrank();

        vm.warp(block.timestamp + 1 days + 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invite expired"));
        vm.prank(alice);
        invites.accept();
    }

    function testInviterCanCancelOthersCannot() public {
        vm.prank(founder);
        invites.invite(alice);

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, bob));
        vm.prank(bob);
        invites.cancelInvite(alice);

        vm.prank(founder);
        invites.cancelInvite(alice);
        assertEq(invites.pendingInvites(founder), 0);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No invite"));
        vm.prank(alice);
        invites.accept();
    }

    function testAcceptWithoutInviteReverts() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No invite"));
        vm.prank(alice);
        invites.accept();
    }

    function testInviteDiesWithTheInvitersMembership() public {
        vm.prank(founder);
        invites.invite(alice);

        uint256 founderToken = credentials.memberTokenId(founder);
        vm.prank(governance);
        credentials.revokeCredential(founderToken, memberCourse, "left");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Inviter is no longer a member"));
        vm.prank(alice);
        invites.accept();
        assertFalse(credentials.isMember(alice));
    }

    function testRevokedMemberCanBeInvitedAgain() public {
        vm.prank(founder);
        invites.invite(alice);
        vm.prank(alice);
        invites.accept();

        uint256 aliceToken = credentials.memberTokenId(alice);
        vm.prank(governance);
        credentials.revokeCredential(aliceToken, memberCourse, "left");

        vm.prank(founder);
        invites.invite(alice);
        vm.prank(alice);
        invites.accept();
        assertTrue(credentials.isMember(alice));
    }

    function testInvitesContractHasNoPowerOutsideMembership() public {
        // Granting the approver role to MembershipInvites does not let anyone use it to mint other courses.
        bytes32 other = bytes32("course:other");
        vm.prank(governance);
        credentials.defineCourse(other, governance, true);
        vm.expectRevert();
        vm.prank(alice);
        credentials.grantCredential(other, alice);
    }
}
