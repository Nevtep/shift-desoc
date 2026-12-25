// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";

contract CoordinationLayerFactory {
    struct Deployment {
        address requestHub;
        address draftsManager;
        address membershipInvites;
        address workOffers;
        address juryRandomness;
    }

    /// @param wrapper Chainlink VRF Wrapper of this network
    /// @param confirmations Blocks to wait before the jury number is revealed
    struct JuryRandomnessInput {
        bytes creationCode;
        address wrapper;
        uint16 confirmations;
    }

    mapping(address => Deployment) public lastDeploymentByCaller;

    event CoordinationLayerDeployed(
        address indexed caller,
        uint256 indexed communityId,
        address requestHub,
        address draftsManager,
        address membershipInvites,
        address workOffers,
        address juryRandomness
    );

    function deployLayer(
        uint256 communityId,
        address communityRegistry,
        address governor,
        address accessManager,
        address credentialManager,
        address paramController,
        address sbtPermissions,
        bytes calldata requestHubCreationCode,
        bytes calldata draftsManagerCreationCode,
        bytes calldata membershipInvitesCreationCode,
        bytes calldata workOffersCreationCode,
        JuryRandomnessInput calldata juryRandomness
    ) external returns (Deployment memory deployment) {
        if (communityId == 0) revert Errors.InvalidInput("communityId required");
        if (communityRegistry == address(0)) revert Errors.ZeroAddress();
        if (governor == address(0)) revert Errors.ZeroAddress();
        if (accessManager == address(0)) revert Errors.ZeroAddress();
        if (credentialManager == address(0)) revert Errors.ZeroAddress();
        if (paramController == address(0)) revert Errors.ZeroAddress();
        if (sbtPermissions == address(0)) revert Errors.ZeroAddress();
        if (juryRandomness.wrapper == address(0)) revert Errors.ZeroAddress();

        deployment.requestHub = _deployWithArgs(
            requestHubCreationCode,
            abi.encode(communityRegistry, communityId)
        );

        deployment.draftsManager = _deployWithArgs(
            draftsManagerCreationCode,
            abi.encode(communityRegistry, governor, accessManager, communityId)
        );

        deployment.membershipInvites = _deployWithArgs(
            membershipInvitesCreationCode,
            abi.encode(credentialManager, paramController, communityId)
        );

        deployment.workOffers = _deployWithArgs(
            workOffersCreationCode,
            abi.encode(accessManager, communityId, sbtPermissions, communityRegistry)
        );

        deployment.juryRandomness = _deployWithArgs(
            juryRandomness.creationCode,
            abi.encode(accessManager, juryRandomness.wrapper, juryRandomness.confirmations)
        );

        lastDeploymentByCaller[msg.sender] = deployment;

        emit CoordinationLayerDeployed(
            msg.sender,
            communityId,
            deployment.requestHub,
            deployment.draftsManager,
            deployment.membershipInvites,
            deployment.workOffers,
            deployment.juryRandomness
        );
    }

    function _deployWithArgs(bytes calldata creationCode, bytes memory encodedArgs) internal returns (address deployed) {
        bytes memory initCode = abi.encodePacked(creationCode, encodedArgs);
        deployed = _deploy(initCode);
    }

    function _deploy(bytes memory initCode) internal returns (address deployed) {
        if (initCode.length == 0) revert Errors.InvalidInput("empty init code");
        assembly ("memory-safe") {
            deployed := create(0, add(initCode, 0x20), mload(initCode))
        }
        if (deployed == address(0)) revert Errors.InvalidInput("create failed");
        if (deployed.code.length == 0) revert Errors.InvalidInput("no code deployed");
    }
}
