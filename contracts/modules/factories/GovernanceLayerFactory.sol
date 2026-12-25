// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";

contract GovernanceLayerFactory {
    struct Deployment {
        address membershipToken;
        address timelock;
        address governor;
        address countingMultiChoice;
    }

    mapping(address => Deployment) public lastDeploymentByCaller;

    event GovernanceLayerDeployed(
        address indexed caller,
        uint256 indexed communityId,
        address membershipToken,
        address timelock,
        address governor,
        address countingMultiChoice
    );

    function deployLayer(
        uint256 communityId,
        string calldata communityName,
        address accessManager,
        address paramController,
        uint256 executionDelay,
        address timelockAdmin,
        bytes calldata membershipTokenCreationCode,
        bytes calldata timelockCreationCode,
        bytes calldata governorCreationCode
    ) external returns (Deployment memory deployment) {
        if (communityId == 0) revert Errors.InvalidInput("communityId required");
        if (bytes(communityName).length == 0) revert Errors.InvalidInput("communityName required");
        if (accessManager == address(0)) revert Errors.ZeroAddress();
        if (paramController == address(0)) revert Errors.ZeroAddress();
        if (timelockAdmin == address(0)) revert Errors.ZeroAddress();
        if (executionDelay > type(uint32).max) revert Errors.InvalidInput("executionDelay exceeds uint32");

        string memory symbol = string.concat("sMEM-", _toString(communityId));

        deployment.membershipToken = _deployWithArgs(
            membershipTokenCreationCode,
            abi.encode(string.concat(communityName, " Membership"), symbol, communityId, accessManager, paramController)
        );

        deployment.timelock = _deployWithArgs(
            timelockCreationCode,
            abi.encode(executionDelay, new address[](0), new address[](0), timelockAdmin)
        );

        deployment.governor = _deployWithArgs(
            governorCreationCode,
            abi.encode(deployment.membershipToken, deployment.timelock)
        );

        // Multi-choice counting lives inside ShiftGovernor: no external counter is deployed and the
        // legacy `countingMultiChoice` field stays zero (kept so the struct and event keep their shape).

        lastDeploymentByCaller[msg.sender] = deployment;

        emit GovernanceLayerDeployed(
            msg.sender,
            communityId,
            deployment.membershipToken,
            deployment.timelock,
            deployment.governor,
            deployment.countingMultiChoice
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

    function _toString(uint256 value) internal pure returns (string memory) {
        if (value == 0) {
            return "0";
        }
        uint256 temp = value;
        uint256 digits;
        while (temp != 0) {
            digits++;
            temp /= 10;
        }
        bytes memory buffer = new bytes(digits);
        while (value != 0) {
            digits -= 1;
            buffer[digits] = bytes1(uint8(48 + uint256(value % 10)));
            value /= 10;
        }
        return string(buffer);
    }
}
