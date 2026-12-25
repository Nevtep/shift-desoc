// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";

contract VerificationLayerFactory {
    struct Deployment {
        address verifierPowerToken;
        address verifierElection;
        address verifierManager;
        address valuableActionRegistry;
        address valuableActionSBT;
        address engagements;
        address positionManager;
        address credentialManager;
    }

    struct CoreDeployment {
        address verifierPowerToken;
        address verifierElection;
        address verifierManager;
        address valuableActionRegistry;
    }

    mapping(address => Deployment) public lastDeploymentByCaller;

    event VerificationCoreDeployed(
        address indexed caller,
        uint256 indexed communityId,
        address verifierPowerToken,
        address verifierElection,
        address verifierManager,
        address valuableActionRegistry
    );

    event VerificationLayerDeployed(
        address indexed caller,
        uint256 indexed communityId,
        address verifierPowerToken,
        address verifierElection,
        address verifierManager,
        address valuableActionRegistry,
        address valuableActionSBT,
        address engagements,
        address positionManager,
        address credentialManager
    );

    /// @notice First transaction: verifier power, election, verifier manager and action registry.
    /// @dev The layer is split in two transactions so each stays well under the EIP-7825 per-transaction gas cap
    ///      (16,777,216). A Foundry test pins the gas budget of each one.
    function deployCore(
        uint256 communityId,
        address accessManager,
        address communityRegistry,
        address timelock,
        address paramController,
        string calldata vptMetadataURI,
        bytes calldata verifierPowerTokenCreationCode,
        bytes calldata verifierElectionCreationCode,
        bytes calldata verifierManagerCreationCode,
        bytes calldata valuableActionRegistryCreationCode
    ) external returns (CoreDeployment memory core) {
        if (communityId == 0) revert Errors.InvalidInput("communityId required");
        if (accessManager == address(0)) revert Errors.ZeroAddress();
        if (communityRegistry == address(0)) revert Errors.ZeroAddress();
        if (timelock == address(0)) revert Errors.ZeroAddress();
        if (paramController == address(0)) revert Errors.ZeroAddress();

        core.verifierPowerToken = _deployWithArgs(
            verifierPowerTokenCreationCode,
            abi.encode(accessManager, vptMetadataURI, communityId)
        );

        core.verifierElection = _deployWithArgs(
            verifierElectionCreationCode,
            abi.encode(accessManager, core.verifierPowerToken, communityId, paramController, communityRegistry)
        );

        core.verifierManager = _deployWithArgs(
            verifierManagerCreationCode,
            abi.encode(accessManager, core.verifierElection, paramController, communityId)
        );

        core.valuableActionRegistry = _deployWithArgs(
            valuableActionRegistryCreationCode,
            abi.encode(accessManager, communityRegistry, timelock, communityId)
        );

        emit VerificationCoreDeployed(
            msg.sender,
            communityId,
            core.verifierPowerToken,
            core.verifierElection,
            core.verifierManager,
            core.valuableActionRegistry
        );
    }

    /// @notice Second transaction: action SBT, engagements, positions and credentials on top of the core layer.
    /// @dev The SBT lives here (not in the core) to balance gas: the core carries the four largest verification modules.
    function deployOperations(
        uint256 communityId,
        address accessManager,
        address membershipToken,
        CoreDeployment calldata core,
        bytes calldata valuableActionSBTCreationCode,
        bytes calldata engagementsCreationCode,
        bytes calldata positionManagerCreationCode,
        bytes calldata credentialManagerCreationCode
    ) external returns (Deployment memory deployment) {
        if (communityId == 0) revert Errors.InvalidInput("communityId required");
        if (accessManager == address(0)) revert Errors.ZeroAddress();
        if (membershipToken == address(0)) revert Errors.ZeroAddress();
        if (core.verifierManager == address(0)) revert Errors.ZeroAddress();
        if (core.valuableActionRegistry == address(0)) revert Errors.ZeroAddress();

        deployment.verifierPowerToken = core.verifierPowerToken;
        deployment.verifierElection = core.verifierElection;
        deployment.verifierManager = core.verifierManager;
        deployment.valuableActionRegistry = core.valuableActionRegistry;
        deployment.valuableActionSBT = _deployWithArgs(
            valuableActionSBTCreationCode,
            abi.encode(accessManager, communityId)
        );

        deployment.engagements = _deployWithArgs(
            engagementsCreationCode,
            abi.encode(
                accessManager,
                core.valuableActionRegistry,
                core.verifierManager,
                deployment.valuableActionSBT,
                membershipToken,
                communityId
            )
        );

        deployment.positionManager = _deployWithArgs(
            positionManagerCreationCode,
            abi.encode(
                accessManager,
                core.valuableActionRegistry,
                deployment.valuableActionSBT,
                membershipToken,
                communityId
            )
        );

        deployment.credentialManager = _deployWithArgs(
            credentialManagerCreationCode,
            abi.encode(accessManager, core.valuableActionRegistry, deployment.valuableActionSBT, communityId)
        );

        lastDeploymentByCaller[msg.sender] = deployment;

        emit VerificationLayerDeployed(
            msg.sender,
            communityId,
            deployment.verifierPowerToken,
            deployment.verifierElection,
            deployment.verifierManager,
            deployment.valuableActionRegistry,
            deployment.valuableActionSBT,
            deployment.engagements,
            deployment.positionManager,
            deployment.credentialManager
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
