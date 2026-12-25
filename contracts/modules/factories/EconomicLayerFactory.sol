// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";

contract EconomicLayerFactory {
    struct Deployment {
        address cohortRegistry;
        address investmentCohortManager;
        address revenueRouter;
        address treasuryAdapter;
        address investorApproval;
    }

    mapping(address => Deployment) public lastDeploymentByCaller;

    event EconomicLayerDeployed(
        address indexed caller,
        uint256 indexed communityId,
        address cohortRegistry,
        address investmentCohortManager,
        address revenueRouter,
        address treasuryAdapter,
        address investorApproval
    );

    function deployLayer(
        uint256 communityId,
        address accessManager,
        address paramController,
        address communityRegistry,
        address valuableActionRegistry,
        address valuableActionSBT,
        address treasuryStableToken,
        address treasuryVault,
        bytes calldata cohortRegistryCreationCode,
        bytes calldata investmentCohortManagerCreationCode,
        bytes calldata revenueRouterCreationCode,
        bytes calldata treasuryAdapterCreationCode,
        bytes calldata investorApprovalCreationCode
    ) external returns (Deployment memory deployment) {
        if (communityId == 0) revert Errors.InvalidInput("communityId required");
        if (accessManager == address(0)) revert Errors.ZeroAddress();
        if (paramController == address(0)) revert Errors.ZeroAddress();
        if (communityRegistry == address(0)) revert Errors.ZeroAddress();
        if (valuableActionRegistry == address(0)) revert Errors.ZeroAddress();
        if (valuableActionSBT == address(0)) revert Errors.ZeroAddress();
        // Investors pay in this stablecoin
        if (treasuryStableToken == address(0)) revert Errors.ZeroAddress();
        if (treasuryVault == address(0)) revert Errors.ZeroAddress();

        deployment.cohortRegistry = _deployWithArgs(cohortRegistryCreationCode, abi.encode(accessManager, communityId));

        deployment.investmentCohortManager = _deployWithArgs(
            investmentCohortManagerCreationCode,
            abi.encode(
                accessManager,
                deployment.cohortRegistry,
                valuableActionRegistry,
                valuableActionSBT,
                communityId,
                communityRegistry,
                treasuryStableToken // the investment currency, held in round escrow until each tranche is released
            )
        );

        deployment.revenueRouter = _deployWithArgs(
            revenueRouterCreationCode,
            abi.encode(
                accessManager, paramController, deployment.cohortRegistry, valuableActionSBT, communityId, treasuryStableToken
            )
        );

        deployment.investorApproval =
            _deployWithArgs(investorApprovalCreationCode, abi.encode(accessManager, deployment.cohortRegistry));

        deployment.treasuryAdapter = _deployWithArgs(
            treasuryAdapterCreationCode,
            abi.encode(accessManager, communityRegistry, communityId)
        );

        lastDeploymentByCaller[msg.sender] = deployment;

        emit EconomicLayerDeployed(
            msg.sender,
            communityId,
            deployment.cohortRegistry,
            deployment.investmentCohortManager,
            deployment.revenueRouter,
            deployment.treasuryAdapter,
            deployment.investorApproval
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
