// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";
import {Checkpoints} from "@openzeppelin/contracts/utils/structs/Checkpoints.sol";
import {Errors} from "../libs/Errors.sol";
import {ValuableActionSBT} from "../modules/ValuableActionSBT.sol";
import {IShiftAddon} from "../modules/interfaces/IShiftAddon.sol";

/// @title CommunityTokenAddon
/// @notice Optional add-on: an ERC20 of one community, issued only when a WORK SBT is issued to a member
/// @dev Not part of the core. No backing, no supply cap and no mint function: `_pay` is the only way to issue
contract CommunityTokenAddon is ERC20, AccessManaged, IShiftAddon {
    using Checkpoints for Checkpoints.Trace208;

    /// @notice The community's SBT contract, the only one that sends notices
    ValuableActionSBT public immutable sbt;

    /// @notice SBTs already paid
    mapping(uint256 tokenId => bool) public paid;
    /// @dev Amount per action type. The key is the first SBT id it applies to: ids only grow, so it gives the exact order
    ///      of changes and issuances, which dates do not when both are in one block
    mapping(uint256 actionTypeId => Checkpoints.Trace208) private _amounts;

    event AmountSet(uint256 indexed actionTypeId, uint256 amount, uint256 fromTokenId);
    event WorkPaid(uint256 indexed tokenId, address indexed holder, uint256 indexed actionTypeId, uint256 amount);

    error OnlySBT();
    /// @notice The community's SBT contract does not have this add-on registered
    error NotInstalled();
    error NothingToPay(uint256 tokenId);

    /// @param _sbt The community's ValuableActionSBT. The token takes its AccessManager, so both have the same authority
    constructor(ValuableActionSBT _sbt, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        AccessManaged(_sbt.authority())
    {
        sbt = _sbt;
    }

    /// @notice Set what each WORK SBT of an action type pays from now on (governance/admin only). Zero stops it
    /// @dev Only zero is accepted while not installed, so no SBT issued before the first installation ever has an amount
    function setAmount(uint256 actionTypeId, uint208 amount) external restricted {
        if (actionTypeId == 0) revert Errors.InvalidInput("Invalid actionTypeId");
        if (amount != 0 && !isInstalled()) revert NotInstalled();
        uint48 from = SafeCast.toUint48(sbt.nextTokenId());
        _amounts[actionTypeId].push(from, amount);
        emit AmountSet(actionTypeId, amount, from);
    }

    /// @inheritdoc IShiftAddon
    function onTokenIssued(uint256 tokenId, address subject) external {
        if (msg.sender != address(sbt)) revert OnlySBT();
        _pay(tokenId, subject);
    }

    /// @notice Nothing to do when an SBT ends: the tokens already issued stay with their holder
    function onTokenEnded(uint256, address) external pure {}

    /// @notice Pay an SBT whose notice failed, to its holder and only once. Anyone can call it
    function payMissed(uint256 tokenId) external {
        if (!isInstalled()) revert NotInstalled();
        if (_pay(tokenId, sbt.ownerOf(tokenId)) == 0) revert NothingToPay(tokenId);
    }

    /// @notice What a WORK SBT of this action type issued now would pay
    function amountOf(uint256 actionTypeId) external view returns (uint256) {
        return _amounts[actionTypeId].latest();
    }

    function isInstalled() public view returns (bool) {
        address[] memory list = sbt.addons();
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == address(this)) return true;
        }
        return false;
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IShiftAddon).interfaceId || interfaceId == type(IERC165).interfaceId;
    }

    /// @dev Credentials keep their course id in `actionTypeId` too, so the kind is checked first
    function _pay(uint256 tokenId, address holder) private returns (uint256 amount) {
        if (paid[tokenId]) return 0;
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        if (data.kind != ValuableActionSBT.TokenKind.WORK) return 0;
        uint256 actionTypeId = uint256(data.actionTypeId);
        amount = _amounts[actionTypeId].upperLookupRecent(SafeCast.toUint48(tokenId));
        if (amount == 0) return 0;
        paid[tokenId] = true;
        _mint(holder, amount);
        emit WorkPaid(tokenId, holder, actionTypeId, amount);
    }
}
