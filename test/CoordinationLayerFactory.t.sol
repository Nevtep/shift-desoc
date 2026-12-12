// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CoordinationLayerFactory} from "contracts/modules/factories/CoordinationLayerFactory.sol";
import {RequestHub} from "contracts/modules/RequestHub.sol";
import {DraftsManager} from "contracts/modules/DraftsManager.sol";
import {MembershipInvites} from "contracts/modules/MembershipInvites.sol";

contract CoordinationLayerFactoryTest is Test {
    function testDeploysMembershipInvitesBoundToTheCommunity() public {
        CoordinationLayerFactory factory = new CoordinationLayerFactory();
        CoordinationLayerFactory.Deployment memory d = factory.deployLayer(
            7,
            address(0xA1),
            address(0xA2),
            address(0xA3),
            address(0xA4),
            address(0xA5),
            address(0xA6),
            type(RequestHub).creationCode,
            type(DraftsManager).creationCode,
            type(MembershipInvites).creationCode
        );

        MembershipInvites invites = MembershipInvites(d.membershipInvites);
        assertEq(address(invites.credentials()), address(0xA5), "credential manager");
        assertEq(address(invites.params()), address(0xA6), "param controller");
        assertEq(invites.communityId(), 7, "community id");
        (address hub,, address inv) = _read(factory);
        assertEq(hub, d.requestHub);
        assertEq(inv, d.membershipInvites, "stored for readback");
    }

    function _read(CoordinationLayerFactory factory) internal view returns (address, address, address) {
        return factory.lastDeploymentByCaller(address(this));
    }
}
