// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {SBTPermissioned} from "./SBTPermissioned.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {IPositionSanctions} from "./interfaces/IPositionSanctions.sol";
import {ParamController} from "./ParamController.sol";
import {RevenueRouter} from "./RevenueRouter.sol";
import {Errors} from "../libs/Errors.sol";

/**
 * @title PositionSanctions
 * @notice Per community: a bounded, temporary suspension of a position's revenue, after notice and a grace period
 * @dev Notice: an SBT holder as configured in SBTPermissions (the coordination position) or the AccessManager
 *      authority. Appeal: `lift`, authority only (a governance proposal). Touches positions only, never
 *      investments or amounts already earned: the RevenueRouter keeps those claimable
 */
contract PositionSanctions is IPositionSanctions, SBTPermissioned {
    /// @dev Used while the community has not set the ParamController value
    uint256 public constant DEFAULT_GRACE = 3 days;
    uint256 public constant DEFAULT_MAX_DURATION = 30 days;

    /// @dev `until` 0 means no sanction on record
    struct Sanction {
        uint64 suspendFrom;
        uint64 until;
    }

    uint256 public immutable communityId;
    RevenueRouter public immutable revenueRouter;
    ParamController public immutable paramController;

    mapping(uint256 => Sanction) public sanctions;

    event SanctionNoticed(
        uint256 indexed positionTokenId, address indexed by, uint64 suspendFrom, uint64 until, bytes reason
    );
    event PositionSuspended(uint256 indexed positionTokenId, uint64 until);
    event PositionReactivated(uint256 indexed positionTokenId);
    event SanctionLifted(uint256 indexed positionTokenId);

    constructor(
        address manager,
        uint256 _communityId,
        address _permissions,
        address _revenueRouter,
        address _paramController
    ) AccessManaged(manager) SBTPermissioned(_permissions) {
        if (_revenueRouter == address(0) || _paramController == address(0)) revert Errors.ZeroAddress();
        if (ISBTPermissions(_permissions).communityId() != _communityId) {
            revert Errors.InvalidInput("Permissions community");
        }
        communityId = _communityId;
        revenueRouter = RevenueRouter(_revenueRouter);
        paramController = ParamController(_paramController);
    }

    /// @notice Announce a suspension of `duration` that may be applied once the grace period ends
    /// @param tokenId The caller's coordination SBT, 0 when relying on AccessManager alone
    /// @dev The window is fixed here: applying it late never moves its end
    function giveNotice(uint256 positionTokenId, uint64 duration, bytes calldata reason, uint256 tokenId)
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
        uint256 maxDuration = _param(paramController.POSITION_SANCTION_MAX_DURATION(), DEFAULT_MAX_DURATION);
        if (duration == 0 || duration > maxDuration) revert Errors.InvalidInput("Sanction duration");
        // One sanction at a time, so none can be stacked to outlast the maximum. A notice whose window passed
        // without being applied no longer counts
        if (
            block.timestamp < sanctions[positionTokenId].until
                || revenueRouter.positionSuspended(positionTokenId)
        ) revert Errors.InvalidInput("Sanction open");

        uint64 suspendFrom =
            uint64(block.timestamp + _param(paramController.POSITION_SANCTION_GRACE(), DEFAULT_GRACE));
        uint64 until = suspendFrom + duration;
        sanctions[positionTokenId] = Sanction(suspendFrom, until);
        emit SanctionNoticed(positionTokenId, msg.sender, suspendFrom, until, reason);
    }

    /// @notice Apply a noticed suspension after its grace period. Open to anyone: the notice was authorized
    function suspend(uint256 positionTokenId) external {
        Sanction memory s = sanctions[positionTokenId];
        if (s.until == 0) revert Errors.InvalidInput("No sanction");
        if (block.timestamp < s.suspendFrom) revert Errors.InvalidInput("Grace period not over");
        if (block.timestamp >= s.until) revert Errors.InvalidInput("Sanction lapsed");
        emit PositionSuspended(positionTokenId, s.until);
        revenueRouter.suspendPosition(positionTokenId);
    }

    /// @notice End an expired suspension. Open to the holder or anyone; revenue resumes from here on
    function reactivate(uint256 positionTokenId) external {
        if (!revenueRouter.positionSuspended(positionTokenId)) revert Errors.InvalidInput("Not suspended");
        if (block.timestamp < sanctions[positionTokenId].until) revert Errors.InvalidInput("Sanction not expired");
        delete sanctions[positionTokenId];
        emit PositionReactivated(positionTokenId);
        revenueRouter.resumePosition(positionTokenId);
    }

    /// @notice The appeal: cancel a notice or end a suspension early (governance/admin only)
    function lift(uint256 positionTokenId) external restricted {
        if (sanctions[positionTokenId].until == 0) revert Errors.InvalidInput("No sanction");
        delete sanctions[positionTokenId];
        emit SanctionLifted(positionTokenId);
        if (revenueRouter.positionSuspended(positionTokenId)) revenueRouter.resumePosition(positionTokenId);
    }

    /// @inheritdoc IPositionSanctions
    function isSuspended(uint256 positionTokenId) external view returns (bool) {
        return revenueRouter.positionSuspended(positionTokenId);
    }

    function _param(bytes32 key, uint256 fallbackValue) private view returns (uint256 value) {
        value = paramController.getUint256(communityId, key);
        if (value == 0) value = fallbackValue;
    }
}
