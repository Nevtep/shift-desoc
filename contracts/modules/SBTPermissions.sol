// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IValuableActionSBT} from "../core/interfaces/IValuableActionSBT.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {Errors} from "../libs/Errors.sol";

/**
 * @title SBTPermissions
 * @notice Per community: which position or credential lets a member call a function, and the check itself
 * @dev Complements AccessManager, never replaces it: a module asks `passes` and falls back to its authority,
 *      so the AccessManager admin is never locked out
 */
contract SBTPermissions is ISBTPermissions, AccessManaged {
    uint256 public immutable override communityId;
    address public immutable sbt;

    mapping(address => mapping(bytes4 => Requirement)) private _requirements;

    event RequirementSet(address indexed target, bytes4 indexed selector, RequirementKind kind, bytes32 id);

    constructor(address manager, uint256 _communityId, address _sbt) AccessManaged(manager) {
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        if (_sbt == address(0)) revert Errors.ZeroAddress();
        communityId = _communityId;
        sbt = _sbt;
    }

    /// @notice Set the requirement of some functions of `target` (governance/admin). NONE and a zero id clear it
    function setRequirements(address target, bytes4[] calldata selectors, RequirementKind kind, bytes32 id)
        external
        restricted
    {
        if (target == address(0)) revert Errors.ZeroAddress();
        if ((kind == RequirementKind.NONE) != (id == bytes32(0))) revert Errors.InvalidInput("Requirement id");
        for (uint256 i; i < selectors.length; ++i) {
            _requirements[target][selectors[i]] = Requirement(kind, id);
            emit RequirementSet(target, selectors[i], kind, id);
        }
    }

    function getRequirement(address target, bytes4 selector) external view returns (Requirement memory) {
        return _requirements[target][selector];
    }

    /// @inheritdoc ISBTPermissions
    function holds(address account, uint256 tokenId, RequirementKind kind, bytes32 id) public view returns (bool) {
        if (tokenId == 0 || id == bytes32(0) || kind == RequirementKind.NONE) return false;
        try IERC721(sbt).ownerOf(tokenId) returns (address owner) {
            if (owner != account) return false;
        } catch {
            return false; // no such token
        }
        IValuableActionSBT.TokenData memory data = IValuableActionSBT(sbt).getTokenData(tokenId);
        if (data.communityId != communityId || data.endedAt != 0) return false;
        if (kind == RequirementKind.POSITION) {
            return data.kind == IValuableActionSBT.TokenKind.POSITION && data.roleTypeId == id;
        }
        return data.kind == IValuableActionSBT.TokenKind.CREDENTIAL && data.actionTypeId == id;
    }

    /// @inheritdoc ISBTPermissions
    /// @dev A target closed in its current AccessManager (emergency) is closed to SBT holders too
    function permits(address account, address target, uint256 tokenId, RequirementKind kind, bytes32 id)
        public
        view
        returns (bool)
    {
        return holds(account, tokenId, kind, id)
            && !IAccessManager(IAccessManaged(target).authority()).isTargetClosed(target);
    }

    /// @inheritdoc ISBTPermissions
    function passes(address account, address target, bytes4 selector, uint256 tokenId) external view returns (bool) {
        Requirement memory r = _requirements[target][selector];
        return permits(account, target, tokenId, r.kind, r.id);
    }
}
