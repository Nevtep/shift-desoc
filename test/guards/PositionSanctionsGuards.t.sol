// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {PositionSanctions} from "contracts/modules/PositionSanctions.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Deployment guards of PositionSanctions
contract PositionSanctionsGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;

    AccessManager internal am;
    SBTPermissions internal permissions;

    function setUp() public {
        am = new AccessManager(address(this));
        permissions = new SBTPermissions(address(am), COMMUNITY_ID, makeAddr("sbt"));
    }

    function testNeedsARevenueRouter() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new PositionSanctions(address(am), COMMUNITY_ID, address(permissions), address(0));
    }

    function testRefusesThePermissionsOfAnotherCommunity() public {
        address router = makeAddr("router");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Permissions community"));
        new PositionSanctions(address(am), COMMUNITY_ID + 1, address(permissions), router);
    }
}
