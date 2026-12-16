// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {ISBTPermissions, ISBTPermissioned} from "./interfaces/ISBTPermissions.sol";
import {Errors} from "../libs/Errors.sol";

/// @notice Base for modules whose functions also admit SBT holders, as configured in SBTPermissions
abstract contract SBTPermissioned is AccessManaged, ISBTPermissioned {
    ISBTPermissions public immutable permissions;

    constructor(address _permissions) {
        if (_permissions == address(0)) revert Errors.ZeroAddress();
        permissions = ISBTPermissions(_permissions);
    }

    /// @dev `tokenId` is the caller's SBT, 0 when the caller relies on AccessManager alone
    modifier sbtPermitted(uint256 tokenId) {
        _checkPermitted(tokenId);
        _;
    }

    /// @dev The SBT holder passes; anyone else needs the AccessManager permission for this function
    function _checkPermitted(uint256 tokenId) internal {
        if (!permissions.passes(msg.sender, address(this), msg.sig, tokenId)) _checkCanCall(msg.sender, msg.data);
    }

    /// @dev Same rule for a requirement the data names (e.g. an offer's delivery position type)
    function _checkPermittedBy(uint256 tokenId, ISBTPermissions.RequirementKind kind, bytes32 id) internal {
        if (!permissions.permits(msg.sender, address(this), tokenId, kind, id)) _checkCanCall(msg.sender, msg.data);
    }
}
