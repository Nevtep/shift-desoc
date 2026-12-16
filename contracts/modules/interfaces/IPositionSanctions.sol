// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What modules and add-ons may ask about position sanctions
interface IPositionSanctions {
    /// @notice True from the moment the suspension is applied until it is reactivated, lifted or the position ends
    function isSuspended(uint256 positionTokenId) external view returns (bool);
}
