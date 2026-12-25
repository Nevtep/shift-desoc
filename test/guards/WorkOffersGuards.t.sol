// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {WorkOffers} from "contracts/modules/WorkOffers.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {WorkOffersStack} from "test/mocks/WorkOffersStack.sol";

contract WorkOffersGuardsTest is WorkOffersStack {
    function setUp() public {
        _deploy();
    }

    function testConstructorRefusesMissingModules() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new WorkOffers(address(0), COMMUNITY_ID, address(permissions), address(registry));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new WorkOffers(address(am), COMMUNITY_ID, address(0), address(registry));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new WorkOffers(address(am), COMMUNITY_ID, address(permissions), address(0));
    }

    function testConstructorRefusesThePermissionsOfAnotherCommunity() public {
        SBTPermissions other = new SBTPermissions(address(am), COMMUNITY_ID + 1, address(sbt));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Permissions of another community"));
        new WorkOffers(address(am), COMMUNITY_ID, address(other), address(registry));
    }

    function testOnlyTheAuthorityConfiguresAndPauses() public {
        bytes memory unauthorized =
            abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, outsider);
        vm.startPrank(outsider);
        vm.expectRevert(unauthorized);
        offers.setArbitrator(outsider, "");
        vm.expectRevert(unauthorized);
        offers.pause();
        vm.expectRevert(unauthorized);
        offers.unpause();
        vm.stopPrank();
    }
}
