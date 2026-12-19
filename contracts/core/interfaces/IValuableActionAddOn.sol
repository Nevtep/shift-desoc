// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IValuableActionSBT} from "./IValuableActionSBT.sol";

/// @title IValuableActionAddOn
/// @notice Notices a community add-on receives from its ValuableActionSBT. The SBT calls them after
///         its own state is written, with a bounded gas stipend, and ignores any failure.
/// @dev Implementations must also report this interface through ERC-165. An add-on holds no SBT role,
///      so it cannot change the SBT; it filters the notices it cares about (kind, actionTypeId, ...).
interface IValuableActionAddOn is IERC165 {
    /// @notice A token was issued (any kind, including a role record minted already ended)
    /// @param tokenId Issued token
    /// @param data Token data as stored by the SBT
    /// @param subject Token owner
    /// @param metadata Raw metadata the issuer passed with the mint
    function onSbtIssued(
        uint256 tokenId,
        IValuableActionSBT.TokenData calldata data,
        address subject,
        bytes calldata metadata
    ) external;

    /// @notice A token ended (its endedAt moved from zero to a timestamp)
    /// @param tokenId Ended token
    /// @param data Token data after the ending
    /// @param subject Token owner
    function onSbtEnded(uint256 tokenId, IValuableActionSBT.TokenData calldata data, address subject)
        external;
}
