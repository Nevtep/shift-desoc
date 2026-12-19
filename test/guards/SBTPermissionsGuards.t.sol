// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Failure paths of SBTPermissions. This contract is the AccessManager admin
contract SBTPermissionsGuardsTest is Test {
    AccessManager internal am;
    address internal sbt = makeAddr("sbt");

    function setUp() public {
        am = new AccessManager(address(this));
    }

    function testConstructorNeedsACommunityAndAnSbt() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community ID cannot be zero"));
        new SBTPermissions(address(am), 0, sbt);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new SBTPermissions(address(am), 1, address(0));
    }

    function testRequirementNeedsATarget() public {
        SBTPermissions permissions = new SBTPermissions(address(am), 1, sbt);
        vm.expectRevert(Errors.ZeroAddress.selector);
        permissions.setRequirements(
            address(0), new bytes4[](1), ISBTPermissions.RequirementKind.POSITION, bytes32("role")
        );
    }
}
