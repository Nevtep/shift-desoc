// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";

/// @title IShiftAddon
/// @notice A contract a community registers to act when its SBTs are issued or ended
/// @dev Called by the community's ValuableActionSBT (check `msg.sender`) with a fixed gas budget. Read the kind, action
///      and dates with `getTokenData(tokenId)`. A revert is recorded by the SBT and never stops the issuance or the ending
interface IShiftAddon is IERC165 {
    /// @param tokenId The SBT just issued, its data already stored
    /// @param subject The holder
    function onTokenIssued(uint256 tokenId, address subject) external;

    /// @param tokenId The SBT that just got its end date. It may have been issued before this add-on was registered
    /// @param subject The holder
    function onTokenEnded(uint256 tokenId, address subject) external;
}
