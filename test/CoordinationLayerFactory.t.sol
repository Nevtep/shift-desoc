// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {CoordinationLayerFactory} from "contracts/modules/factories/CoordinationLayerFactory.sol";
import {RequestHub} from "contracts/modules/RequestHub.sol";
import {DraftsManager} from "contracts/modules/DraftsManager.sol";
import {MembershipInvites} from "contracts/modules/MembershipInvites.sol";
import {WorkOffers} from "contracts/modules/WorkOffers.sol";
import {JuryRandomness} from "contracts/modules/JuryRandomness.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockVRFWrapper} from "test/mocks/MockVRFWrapper.sol";

contract CoordinationLayerFactoryTest is Test {
    address internal constant REGISTRY = address(0xA1);
    address internal constant GOVERNOR = address(0xA3);
    address internal constant MANAGER = address(0xA4);
    address internal constant CREDENTIALS = address(0xA5);
    address internal constant PARAMS = address(0xA6);
    address internal constant PERMISSIONS = address(0xA7);

    uint16 internal constant CONFIRMATIONS = 10;

    CoordinationLayerFactory internal factory = new CoordinationLayerFactory();
    address internal wrapper = address(new MockVRFWrapper());

    function _jury(address wrapper_) internal pure returns (CoordinationLayerFactory.JuryRandomnessInput memory) {
        return CoordinationLayerFactory.JuryRandomnessInput({
            creationCode: type(JuryRandomness).creationCode,
            wrapper: wrapper_,
            confirmations: CONFIRMATIONS
        });
    }

    function _deploy() internal returns (CoordinationLayerFactory.Deployment memory) {
        vm.mockCall(PERMISSIONS, abi.encodeCall(ISBTPermissions.communityId, ()), abi.encode(uint256(7)));
        return factory.deployLayer(
            7,
            REGISTRY,
            GOVERNOR,
            MANAGER,
            CREDENTIALS,
            PARAMS,
            PERMISSIONS,
            type(RequestHub).creationCode,
            type(DraftsManager).creationCode,
            type(MembershipInvites).creationCode,
            type(WorkOffers).creationCode,
            _jury(wrapper)
        );
    }

    /// @dev The wizard sends the layer in one transaction, and EIP-7825 caps each at 16,777,216 gas
    function testEachTransactionStaysUnderBudget() public {
        uint256 before = gasleft();
        _deploy();
        uint256 used = before - gasleft();
        emit log_named_uint("deployLayer gas", used);
        assertLt(used, 12_500_000);
    }

    function testDeploysRequestHubBoundToTheCommunity() public {
        RequestHub hub = RequestHub(_deploy().requestHub);
        assertEq(hub.communityId(), 7, "community id");
        assertEq(address(hub.communityRegistry()), REGISTRY, "registry");
    }

    function testDeploysMembershipInvitesBoundToTheCommunity() public {
        CoordinationLayerFactory.Deployment memory d = _deploy();

        MembershipInvites invites = MembershipInvites(d.membershipInvites);
        assertEq(address(invites.credentials()), CREDENTIALS, "credential manager");
        assertEq(address(invites.params()), PARAMS, "param controller");
        assertEq(invites.communityId(), 7, "community id");
        (address hub,, address inv,,) = factory.lastDeploymentByCaller(address(this));
        assertEq(hub, d.requestHub);
        assertEq(inv, d.membershipInvites, "stored for readback");
    }

    function testDeploysWorkOffersBoundToTheCommunity() public {
        vm.recordLogs();
        CoordinationLayerFactory.Deployment memory d = _deploy();

        WorkOffers offers = WorkOffers(d.workOffers);
        assertEq(offers.authority(), MANAGER, "access manager");
        assertEq(offers.communityId(), 7, "community id");
        assertEq(address(offers.permissions()), PERMISSIONS, "permissions");
        assertEq(address(offers.communityRegistry()), REGISTRY, "registry");
        assertEq(offers.arbitrator(), address(0), "no arbitrator until the deploy sets one");
        (,,, address stored,) = factory.lastDeploymentByCaller(address(this));
        assertEq(stored, d.workOffers, "stored for readback");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        Vm.Log memory last = logs[logs.length - 1];
        assertEq(last.topics[0], CoordinationLayerFactory.CoordinationLayerDeployed.selector, "last event");
        (,,, address emitted,) = abi.decode(last.data, (address, address, address, address, address));
        assertEq(emitted, d.workOffers, "emitted for receipt recovery");
    }

    function testDeploysJuryRandomnessOverTheWrapperOfTheNetwork() public {
        vm.recordLogs();
        CoordinationLayerFactory.Deployment memory d = _deploy();

        JuryRandomness randomness = JuryRandomness(d.juryRandomness);
        assertEq(randomness.authority(), MANAGER, "access manager");
        assertEq(address(randomness.wrapper()), wrapper, "wrapper");
        assertEq(randomness.confirmations(), CONFIRMATIONS, "confirmations");
        (,,,, address stored) = factory.lastDeploymentByCaller(address(this));
        assertEq(stored, d.juryRandomness, "stored for readback");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        (,,,, address emitted) =
            abi.decode(logs[logs.length - 1].data, (address, address, address, address, address));
        assertEq(emitted, d.juryRandomness, "emitted for receipt recovery");
    }

    /// @dev A wrapper address with no contract would leave every submission without a jury
    function testRejectsAWrapperWithoutCode() public {
        wrapper = address(0xDEAD);
        vm.mockCall(PERMISSIONS, abi.encodeCall(ISBTPermissions.communityId, ()), abi.encode(uint256(7)));
        bytes[4] memory codes = [
            type(RequestHub).creationCode,
            type(DraftsManager).creationCode,
            type(MembershipInvites).creationCode,
            type(WorkOffers).creationCode
        ];
        CoordinationLayerFactory.JuryRandomnessInput memory jury = _jury(wrapper);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "create failed"));
        factory.deployLayer(
            7, REGISTRY, GOVERNOR, MANAGER, CREDENTIALS, PARAMS, PERMISSIONS, codes[0], codes[1], codes[2], codes[3], jury
        );
    }

    /// @dev Positions of another community would open this community's offers
    function testRejectsPermissionsOfAnotherCommunity() public {
        vm.mockCall(PERMISSIONS, abi.encodeCall(ISBTPermissions.communityId, ()), abi.encode(uint256(8)));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "create failed"));
        factory.deployLayer(
            7,
            REGISTRY,
            GOVERNOR,
            MANAGER,
            CREDENTIALS,
            PARAMS,
            PERMISSIONS,
            type(RequestHub).creationCode,
            type(DraftsManager).creationCode,
            type(MembershipInvites).creationCode,
            type(WorkOffers).creationCode,
            _jury(wrapper)
        );
    }
}
