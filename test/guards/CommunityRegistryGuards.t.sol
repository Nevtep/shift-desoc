// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @dev The test contract registers the community, so it is its admin
contract CommunityRegistryGuardsTest is Test {
    CommunityRegistry internal registry;
    uint256 internal communityId;
    address internal user = makeAddr("user");

    event ModuleAddressUpdated(
        uint256 indexed communityId, bytes32 indexed moduleKey, address oldAddress, address newAddress
    );

    function setUp() public {
        ParamController params = new ParamController(address(this));
        registry = new CommunityRegistry(address(params));
        params.setCommunityRegistry(address(registry));
        communityId = registry.registerCommunity("c", "d", "ipfs://x", 0);
    }

    function testAnExtensionModuleNeedsAKey() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Missing module key"));
        registry.setExtensionModule(communityId, bytes32(0), address(this));
    }

    function testTheBatchSetsTheTimelock() public {
        CommunityRegistry.ModuleAddresses memory modules;
        modules.timelock = address(this); // any deployed contract

        vm.expectEmit(address(registry));
        emit ModuleAddressUpdated(communityId, keccak256("timelock"), address(0), address(this));
        registry.setModuleAddresses(communityId, modules);

        assertEq(registry.getTimelock(communityId), address(this));
    }

    function testRevokingACuratorRemovesTheRole() public {
        bytes32 curator = registry.CURATOR_ROLE();
        registry.grantCommunityRole(communityId, user, curator);
        assertTrue(registry.hasRole(communityId, user, curator));

        registry.revokeCommunityRole(communityId, user, curator);
        assertFalse(registry.hasRole(communityId, user, curator));
        assertFalse(registry.curators(communityId, user));
    }

    function testUnknownRolesCannotBeRevoked() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid role"));
        registry.revokeCommunityRole(communityId, user, keccak256("UNKNOWN_ROLE"));
    }
}
