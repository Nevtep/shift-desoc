// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Minimal interface for CommunityRegistry used by modules that need governance and module lookups
interface ICommunityRegistry {
    struct ModuleAddresses {
        address accessManager;
        address membershipToken;
        address governor;
        address timelock;
        address countingMultiChoice;
        address requestHub;
        address draftsManager;
        address engagementsManager;
        address valuableActionRegistry;
        address verifierPowerToken;
        address verifierElection;
        address verifierManager;
        address valuableActionSBT;
        address positionManager;
        address credentialManager;
        address cohortRegistry;
        address investmentCohortManager;
        address revenueRouter;
        address treasuryVault;
        address treasuryAdapter;
        address paramController;
        address commerceDisputes;
        address marketplace;
        address storeCatalog;
        address sbtPermissions;
        address positionSanctions;
        address housingManager;
        address projectFactory;
    }

    /// @dev True when `account` holds `roleId` in the AccessManager of the community, without an execution delay
    function hasCommunityRole(uint256 communityId, uint64 roleId, address account) external view returns (bool);
    function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory);
}
