// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {MembershipInvites} from "contracts/modules/MembershipInvites.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Failure paths of MembershipInvites that are decided before it calls any other module
contract MembershipInvitesGuardsTest is Test {
    address internal credentials = makeAddr("credentials");
    address internal params = makeAddr("params");

    function testConstructorNeedsItsModulesAndCommunity() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MembershipInvites(address(0), params, 1);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MembershipInvites(credentials, address(0), 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
        new MembershipInvites(credentials, params, 0);
    }

    function testCannotCancelAnInviteThatDoesNotExist() public {
        MembershipInvites invites = new MembershipInvites(credentials, params, 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No invite"));
        invites.cancelInvite(makeAddr("nobody"));
    }
}
