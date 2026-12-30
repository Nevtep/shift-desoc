// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Roles} from "contracts/libs/Roles.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";

contract MockCommunityRegistry is ICommunityRegistry {
    mapping(uint256 => mapping(uint64 => mapping(address => bool))) public hasCommunityRole;
    mapping(uint256 => ModuleAddresses) internal modulesByCommunity;

    function setAdmin(uint256 communityId, address admin, bool isAdmin) external {
        hasCommunityRole[communityId][Roles.ADMIN_ROLE][admin] = isAdmin;
    }

    function setCommunityModules(uint256 communityId, ModuleAddresses calldata modules) external {
        modulesByCommunity[communityId] = modules;
    }

    function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory) {
        return modulesByCommunity[communityId];
    }
}
