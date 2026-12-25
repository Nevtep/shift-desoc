// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {PositionSanctions} from "contracts/modules/PositionSanctions.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Deployment guard of SBTPermissioned, seen through a module that inherits it
contract SBTPermissionedGuardsTest is Test {
    function testAModuleNeedsItsPermissions() public {
        address manager = makeAddr("manager");
        address router = makeAddr("router");
        vm.expectRevert(Errors.ZeroAddress.selector);
        new PositionSanctions(manager, 1, address(0), router);
    }
}
