// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";

contract CommerceLayerFactory {
    struct Deployment {
        address commerceDisputes;
        address marketplace;
        address housingManager;
        address projectFactory;
        address storeCatalog;
        address sbtPermissions;
        address positionSanctions;
    }

    mapping(address => Deployment) public lastDeploymentByCaller;

    event CommerceLayerDeployed(
        address indexed caller,
        uint256 indexed communityId,
        address commerceDisputes,
        address marketplace,
        address housingManager,
        address projectFactory,
        address storeCatalog,
        address sbtPermissions,
        address positionSanctions
    );

    function deployLayer(
        uint256 communityId,
        address accessManager,
        address stablecoin,
        address revenueRouter,
        address valuableActionSBT,
        address paramController,
        bytes calldata commerceDisputesCreationCode,
        bytes calldata marketplaceCreationCode,
        bytes calldata housingManagerCreationCode,
        bytes calldata projectFactoryCreationCode,
        bytes calldata storeCatalogCreationCode,
        bytes calldata sbtPermissionsCreationCode,
        bytes calldata positionSanctionsCreationCode
    ) external returns (Deployment memory deployment) {
        if (communityId == 0) revert Errors.InvalidInput("communityId required");
        if (accessManager == address(0)) revert Errors.ZeroAddress();
        if (revenueRouter == address(0)) revert Errors.ZeroAddress();

        deployment.sbtPermissions = _deployWithArgs(
            sbtPermissionsCreationCode, abi.encode(accessManager, communityId, valuableActionSBT)
        );
        deployment.commerceDisputes = _deployWithArgs(
            commerceDisputesCreationCode,
            abi.encode(accessManager, communityId, deployment.sbtPermissions, paramController)
        );

        // the deploy grants the Marketplace the catalog's checkout role (`Roles.STORE_CHECKOUT_CALLER_ROLE`)
        // the deploy grants it the RevenueRouter's suspend role (`Roles.REVENUE_ROUTER_SANCTIONS_ROLE`)
        deployment.positionSanctions = _deployWithArgs(
            positionSanctionsCreationCode,
            abi.encode(accessManager, communityId, deployment.sbtPermissions, revenueRouter)
        );
        deployment.storeCatalog = _deployWithArgs(
            storeCatalogCreationCode, abi.encode(accessManager, communityId, deployment.sbtPermissions)
        );

        deployment.marketplace = _deployWithArgs(
            marketplaceCreationCode,
            abi.encode(
                accessManager,
                revenueRouter,
                communityId,
                stablecoin, // the only payment token; the Marketplace rejects a zero address
                paramController,
                deployment.storeCatalog
            )
        );

        deployment.housingManager = _deployWithArgs(
            housingManagerCreationCode,
            abi.encode(accessManager, communityId)
        );

        deployment.projectFactory = _deployWithArgs(projectFactoryCreationCode, abi.encode(accessManager, communityId));

        lastDeploymentByCaller[msg.sender] = deployment;

        emit CommerceLayerDeployed(
            msg.sender,
            communityId,
            deployment.commerceDisputes,
            deployment.marketplace,
            deployment.housingManager,
            deployment.projectFactory,
            deployment.storeCatalog,
            deployment.sbtPermissions,
            deployment.positionSanctions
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
