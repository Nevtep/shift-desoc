// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Permissions held through community SBTs: a position type or a credential (course)
interface ISBTPermissions {
    enum RequirementKind {
        NONE,
        POSITION, // id = position type (roleTypeId)
        CREDENTIAL // id = course id (the credential token's actionTypeId)
    }

    /// @notice The one requirement of a (target, selector)
    struct Requirement {
        RequirementKind kind;
        bytes32 id;
    }

    function communityId() external view returns (uint256);

    /// @notice True if `account` owns `tokenId` and it is a live SBT of this community matching the requirement
    function holds(address account, uint256 tokenId, RequirementKind kind, bytes32 id) external view returns (bool);

    /// @notice `holds`, unless `target` is closed in the AccessManager. False leaves the call to AccessManager
    function permits(address account, address target, uint256 tokenId, RequirementKind kind, bytes32 id)
        external
        view
        returns (bool);

    /// @notice True if `tokenId` lets `account` call `selector` on `target`. False leaves the call to AccessManager
    function passes(address account, address target, bytes4 selector, uint256 tokenId) external view returns (bool);
}

/// @notice A module whose functions also admit SBT holders
interface ISBTPermissioned {
    function permissions() external view returns (ISBTPermissions);
}
