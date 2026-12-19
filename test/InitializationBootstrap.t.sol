// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCapParams} from "test/mocks/MockCapParams.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Types} from "contracts/libs/Types.sol";
import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {BootstrapCoordinator} from "contracts/core/BootstrapCoordinator.sol";
import {MembershipTokenERC20Votes} from "contracts/tokens/MembershipTokenERC20Votes.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {CommunityRegistryMock} from "./CredentialManager.t.sol";

/// @notice SHI-203: the coordinator seeds voting power, verifiers and valuable actions in one call.
contract InitializationBootstrapTest is Test {
    uint256 constant COMMUNITY_ID = 1;

    ShiftAccessManager accessManager;
    BootstrapCoordinator coordinator;
    CommunityRegistryMock communityRegistry;
    MembershipTokenERC20Votes membership;
    VerifierPowerToken1155 vpt;
    VerifierElection election;
    ValuableActionRegistry registry;

    address operator = makeAddr("operator");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address v1 = makeAddr("v1");
    address v2 = makeAddr("v2");
    address v3 = makeAddr("v3");

    function setUp() public {
        accessManager = new ShiftAccessManager(address(this));
        coordinator = new BootstrapCoordinator();
        communityRegistry = new CommunityRegistryMock();
        membership = new MembershipTokenERC20Votes("Member", "MEM", COMMUNITY_ID, address(accessManager), address(new MockCapParams()));
        vpt = new VerifierPowerToken1155(address(accessManager), "ipfs://vpt", COMMUNITY_ID);
        election = new VerifierElection(address(accessManager), address(vpt), COMMUNITY_ID, address(0xE1EC), address(0xE1EC1));
        registry = new ValuableActionRegistry(address(accessManager), address(communityRegistry), address(this), COMMUNITY_ID);

        CommunityRegistryMock.ModuleAddresses memory m;
        m.governor = address(0xBEEF);
        m.timelock = address(this);
        m.valuableActionRegistry = address(registry);
        communityRegistry.setModuleAddresses(COMMUNITY_ID, m);

        uint64 adminRole = accessManager.ADMIN_ROLE();
        accessManager.grantRole(adminRole, operator, 0);
        accessManager.grantRole(adminRole, address(coordinator), 0);

        // The minter selector needs a dedicated role the coordinator does not hold: it must be borrowed.
        bytes4[] memory mintSel = new bytes4[](1);
        mintSel[0] = membership.batchMint.selector;
        accessManager.setTargetFunctionRole(address(membership), mintSel, Roles.MEMBERSHIP_TOKEN_MINTER_ROLE);

        bytes4[] memory vptSel = new bytes4[](2);
        vptSel[0] = vpt.initializeCommunity.selector;
        vptSel[1] = bytes4(keccak256("batchMint(address[],uint256[],string)"));
        accessManager.setTargetFunctionRole(address(vpt), vptSel, adminRole);
        accessManager.grantRole(adminRole, address(election), 0);
        vpt.initializeCommunity("ipfs://vpt");
    }

    function _action() internal pure returns (Types.ValuableAction memory a) {
        a.membershipTokenReward = 10;
        a.jurorsMin = 1;
        a.panelSize = 3;
        a.verifyWindow = 1 days;
        a.cooldownPeriod = 1 days;
        a.evidenceSpecCID = "ipfs://spec";
    }

    function _config() internal view returns (BootstrapCoordinator.InitializationConfig memory cfg) {
        cfg.communityId = COMMUNITY_ID;
        cfg.membershipToken = address(membership);
        cfg.members = new address[](2);
        cfg.members[0] = alice;
        cfg.members[1] = bob;
        cfg.memberAmounts = new uint256[](2);
        cfg.memberAmounts[0] = 100e18;
        cfg.memberAmounts[1] = 50e18;
        cfg.memberReason = "bootstrap";
        cfg.verifierElection = address(election);
        cfg.verifiers = new address[](3);
        cfg.verifiers[0] = v1;
        cfg.verifiers[1] = v2;
        cfg.verifiers[2] = v3;
        cfg.verifierWeights = new uint256[](3);
        cfg.verifierWeights[0] = 1;
        cfg.verifierWeights[1] = 1;
        cfg.verifierWeights[2] = 1;
        cfg.verifierReason = "bootstrap";
        cfg.valuableActionRegistry = address(registry);
        cfg.actions = new Types.ValuableAction[](1);
        cfg.actions[0] = _action();
    }

    function testInitializesMembersVerifiersAndActionsInOneCall() public {
        vm.prank(operator);
        coordinator.bootstrapInitialization(address(accessManager), _config());

        assertEq(membership.balanceOf(alice), 100e18);
        assertEq(membership.balanceOf(bob), 50e18);
        assertEq(membership.getVotes(alice), 100e18, "minted members vote immediately");
        assertEq(membership.getVotes(bob), 50e18);

        (address[] memory verifiers,,,,) = election.getVerifierSet();
        assertEq(verifiers.length, 3);

        assertEq(registry.lastId(), 1);
        assertEq(registry.getValuableAction(1).membershipTokenReward, 10);
        assertTrue(registry.isValuableActionActive(1), "action is active");

        (bool minterLeft,) = accessManager.hasRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, address(coordinator));
        assertFalse(minterLeft, "borrowed role is returned");
    }

    function testIsIdempotent() public {
        vm.startPrank(operator);
        coordinator.bootstrapInitialization(address(accessManager), _config());
        coordinator.bootstrapInitialization(address(accessManager), _config());
        vm.stopPrank();

        assertEq(membership.balanceOf(alice), 100e18, "not minted twice");
        assertEq(registry.lastId(), 1, "action not proposed twice");
    }

    function testEmptySectionsAreSkipped() public {
        BootstrapCoordinator.InitializationConfig memory cfg;
        cfg.communityId = COMMUNITY_ID;
        vm.prank(operator);
        coordinator.bootstrapInitialization(address(accessManager), cfg);
        assertEq(membership.totalSupply(), 0);
        assertEq(registry.lastId(), 0);
    }

    function testRejectsLengthMismatch() public {
        BootstrapCoordinator.InitializationConfig memory cfg = _config();
        cfg.memberAmounts = new uint256[](1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Array length mismatch"));
        vm.prank(operator);
        coordinator.bootstrapInitialization(address(accessManager), cfg);
    }

    function testRequiresAdminCaller() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, alice));
        vm.prank(alice);
        coordinator.bootstrapInitialization(address(accessManager), _config());
    }

    function testTransferToFreshHolderAutoDelegates() public {
        vm.prank(operator);
        coordinator.bootstrapInitialization(address(accessManager), _config());
        address carol = makeAddr("carol");
        vm.prank(alice);
        membership.transfer(carol, 10e18);
        assertEq(membership.getVotes(carol), 10e18);
        assertEq(membership.getVotes(alice), 90e18);
    }
}
