// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {BootstrapCoordinator} from "contracts/core/BootstrapCoordinator.sol";
import {CredentialManager} from "contracts/modules/CredentialManager.sol";
import {MembershipInvites} from "contracts/modules/MembershipInvites.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {CommunityRegistryMock} from "./CredentialManager.t.sol";
import {ParamsMock} from "./MembershipInvites.t.sol";

/// @notice SHI-210: the coordinator defines the member course, wires MembershipInvites and admits the founder.
contract MembershipBootstrapTest is Test {
    uint256 constant COMMUNITY_ID = 1;

    ShiftAccessManager accessManager;
    BootstrapCoordinator coordinator;
    CommunityRegistryMock communityRegistry;
    ValuableActionRegistry registry;
    ValuableActionSBT sbt;
    CredentialManager credentials;
    MembershipInvites invites;
    ParamsMock params;

    address operator = makeAddr("operator");
    address founder = makeAddr("founder");
    address stranger = makeAddr("stranger");

    function setUp() public {
        accessManager = new ShiftAccessManager(address(this));
        coordinator = new BootstrapCoordinator();
        communityRegistry = new CommunityRegistryMock();
        registry = new ValuableActionRegistry(address(accessManager), address(communityRegistry), address(this), COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        credentials = new CredentialManager(address(accessManager), address(registry), address(sbt), COMMUNITY_ID);
        params = new ParamsMock();
        invites = new MembershipInvites(address(credentials), address(params), COMMUNITY_ID);

        CommunityRegistryMock.ModuleAddresses memory m;
        m.governor = address(0xBEEF);
        m.timelock = address(this);
        m.valuableActionRegistry = address(registry);
        communityRegistry.setModuleAddresses(COMMUNITY_ID, m);

        uint64 adminRole = accessManager.ADMIN_ROLE();
        accessManager.grantRole(adminRole, operator, 0);
        accessManager.grantRole(adminRole, address(coordinator), 0);

        registry.setValuableActionSBT(address(sbt));
        registry.setIssuanceModule(address(credentials), true);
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
        bytes4[] memory adminSel = new bytes4[](1);
        adminSel[0] = credentials.defineCourse.selector;
        accessManager.setTargetFunctionRole(address(credentials), adminSel, adminRole);
    }

    function _config() internal view returns (BootstrapCoordinator.MembershipBootstrapConfig memory) {
        return BootstrapCoordinator.MembershipBootstrapConfig({
            credentialManager: address(credentials),
            membershipInvites: address(invites),
            founder: founder,
            approverRole: Roles.CREDENTIAL_MANAGER_APPROVER_ROLE
        });
    }

    function testBootstrapMembershipAdmitsTheFounderAndAuthorizesInvites() public {
        // The coordinator borrows the approver role to admit the founder and does not keep it.
        vm.prank(operator);
        coordinator.bootstrapMembership(address(accessManager), _config());

        assertTrue(credentials.isMember(founder), "founder is a member");
        (bool invitesApprover,) = accessManager.hasRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, address(invites));
        assertTrue(invitesApprover, "invites can admit");
        (bool coordinatorApprover,) = accessManager.hasRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, address(coordinator));
        assertFalse(coordinatorApprover, "coordinator keeps no approver role");

        vm.prank(founder);
        invites.invite(stranger);
        vm.prank(stranger);
        invites.accept();
        assertTrue(credentials.isMember(stranger), "invited wallet became a member");
    }

    function testMemberCourseVerifierIsTheInvitesContractNotTheFounder() public {
        vm.prank(operator);
        coordinator.bootstrapMembership(address(accessManager), _config());
        (address verifier,,) = credentials.courses(credentials.MEMBER_COURSE());
        assertEq(verifier, address(invites), "no personal verifier survives the authority handoff");
        assertTrue(verifier != founder);
    }

    function testBootstrapMembershipIsIdempotent() public {
        vm.startPrank(operator);
        coordinator.bootstrapMembership(address(accessManager), _config());
        coordinator.bootstrapMembership(address(accessManager), _config());
        vm.stopPrank();
        assertTrue(credentials.isMember(founder));
    }

    function testBootstrapMembershipRequiresAdminCaller() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        vm.prank(stranger);
        coordinator.bootstrapMembership(address(accessManager), _config());
    }
}
