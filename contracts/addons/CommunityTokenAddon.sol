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
/// @dev Not part of the core. No backing, no supply cap and no mint function: `pay` is the only way to issue
contract CommunityTokenAddon is ERC20, AccessManaged, IShiftAddon {
    using Checkpoints for Checkpoints.Trace208;

    enum Status {
        NONE, // Never noticed: issued while this token was not an add-on, or not issued
        NOTICED, // Nothing paid: its payment failed, or there is nothing to pay
        PAID
    }

    /// @notice The community's SBT contract, the only one that sends notices
    ValuableActionSBT public immutable sbt;

    mapping(uint256 tokenId => Status) public statusOf;
    /// @dev Amount per action type. The key is the first SBT id it applies to: ids only grow, so it gives the exact order
    ///      of changes and issuances, which dates do not when both are in one block
    mapping(uint256 actionTypeId => Checkpoints.Trace208) private _amounts;

    event AmountSet(uint256 indexed actionTypeId, uint256 amount, uint256 fromTokenId);
    event WorkPaid(uint256 indexed tokenId, address indexed holder, uint256 indexed actionTypeId, uint256 amount);
    /// @notice The payment failed during the notice: anyone can ask for it with `pay`
    event PaymentFailed(uint256 indexed tokenId);

    error OnlySBT();
    error NothingToPay(uint256 tokenId);

    /// @param _sbt The community's ValuableActionSBT. The token takes its AccessManager, so both have the same authority
    constructor(ValuableActionSBT _sbt, string memory name_, string memory symbol_)
        ERC20(name_, symbol_)
        AccessManaged(_sbt.authority())
    {
        sbt = _sbt;
    }

    /// @notice Set what each WORK SBT of an action type pays from now on (governance/admin only). Zero stops it
    function setAmount(uint256 actionTypeId, uint208 amount) external restricted {
        if (actionTypeId == 0) revert Errors.InvalidInput("Invalid actionTypeId");
        uint48 from = SafeCast.toUint48(sbt.nextTokenId());
        _amounts[actionTypeId].push(from, amount);
        emit AmountSet(actionTypeId, amount, from);
    }

    /// @inheritdoc IShiftAddon
    /// @dev The mark goes first and outside the payment: whatever happens to the payment, the SBT can still be paid later
    function onTokenIssued(uint256 tokenId, address) external {
        if (msg.sender != address(sbt)) revert OnlySBT();
        if (statusOf[tokenId] != Status.NONE) return; // Never paid twice, even if it is noticed twice
        statusOf[tokenId] = Status.NOTICED;
        try this.pay(tokenId) {}
        catch (bytes memory reason) {
            if (bytes4(reason) != NothingToPay.selector) emit PaymentFailed(tokenId);
        }
    }

    /// @notice Nothing to do when an SBT ends: the tokens already issued stay with their holder
    function onTokenEnded(uint256, address) external pure {}

    /// @notice Pay a WORK SBT to its holder, only once. The notice calls it; anyone can if that payment failed
    /// @dev Credentials keep their course id in `actionTypeId` too, so the kind is checked first
    function pay(uint256 tokenId) external {
        if (statusOf[tokenId] != Status.NOTICED) revert NothingToPay(tokenId);
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        if (data.kind != ValuableActionSBT.TokenKind.WORK) revert NothingToPay(tokenId);
        uint256 actionTypeId = uint256(data.actionTypeId);
        uint256 amount = _amounts[actionTypeId].upperLookupRecent(SafeCast.toUint48(tokenId));
        if (amount == 0) revert NothingToPay(tokenId);
        statusOf[tokenId] = Status.PAID;
        address holder = sbt.ownerOf(tokenId);
        _mint(holder, amount);
        emit WorkPaid(tokenId, holder, actionTypeId, amount);
    }

    /// @notice What a WORK SBT of this action type issued now would pay
    function amountOf(uint256 actionTypeId) external view returns (uint256) {
        return _amounts[actionTypeId].latest();
    }

    function supportsInterface(bytes4 interfaceId) external pure returns (bool) {
        return interfaceId == type(IShiftAddon).interfaceId || interfaceId == type(IERC165).interfaceId;
    }
}
