// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {SBTPermissioned} from "./SBTPermissioned.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {IPositionSanctions} from "./interfaces/IPositionSanctions.sol";
import {RevenueRouter} from "./RevenueRouter.sol";
import {Errors} from "../libs/Errors.sol";

/**
 * @title PositionSanctions
 * @notice Per community: suspends a position's revenue until governance lifts it
 * @dev Sanction: an SBT holder as configured in SBTPermissions (the coordination position) or the AccessManager
 *      authority; it applies at once. Appeal: `lift`, authority only (a governance proposal). Revoking the position
 *      also ends it. Touches positions only, never investments or amounts already earned: the RevenueRouter keeps
 *      those claimable
 */
contract PositionSanctions is IPositionSanctions, SBTPermissioned {
    uint256 public immutable communityId;
    RevenueRouter public immutable revenueRouter;

    event PositionSuspended(uint256 indexed positionTokenId, address indexed by, bytes reason);
    event SanctionLifted(uint256 indexed positionTokenId);

    constructor(address manager, uint256 _communityId, address _permissions, address _revenueRouter)
        AccessManaged(manager)
        SBTPermissioned(_permissions)
    {
        if (_revenueRouter == address(0)) revert Errors.ZeroAddress();
        if (ISBTPermissions(_permissions).communityId() != _communityId) {
            revert Errors.InvalidInput("Permissions community");
        }
        communityId = _communityId;
        revenueRouter = RevenueRouter(_revenueRouter);
    }

    /// @notice Suspend a position's revenue from now on
    /// @param tokenId The caller's coordination SBT, 0 when relying on AccessManager alone
    function sanction(uint256 positionTokenId, bytes calldata reason, uint256 tokenId)
        external
        sbtPermitted(tokenId)
    {
        // Relayed by `AccessManager.execute` the sender is the manager, which would hide an owner from the check below.
        // No path needs it: the timelock calls directly, and so does a delayed role holder after `schedule`
        if (msg.sender == authority()) revert Errors.NotAuthorized(msg.sender);
        if (!revenueRouter.positionRegistered(positionTokenId)) revert Errors.InvalidInput("Not an earning position");
        if (IERC721(address(revenueRouter.valuableActionSBT())).ownerOf(positionTokenId) == msg.sender) {
            revert Errors.InvalidInput("Own position");
        }
        if (revenueRouter.positionSuspended(positionTokenId)) revert Errors.InvalidInput("Already suspended");

        emit PositionSuspended(positionTokenId, msg.sender, reason);
        revenueRouter.suspendPosition(positionTokenId);
    }

    /// @notice The appeal: end a suspension (governance/admin only)
    function lift(uint256 positionTokenId) external restricted {
        if (!revenueRouter.positionSuspended(positionTokenId)) revert Errors.InvalidInput("Not suspended");
        emit SanctionLifted(positionTokenId);
        revenueRouter.resumePosition(positionTokenId);
    }

    /// @inheritdoc IPositionSanctions
    function isSuspended(uint256 positionTokenId) external view returns (bool) {
        return revenueRouter.positionSuspended(positionTokenId);
    }
}
