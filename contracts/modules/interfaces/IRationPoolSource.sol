// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IRationPoolSource
/// @notice Implemented by the Marketplace: value of the ration-eligible stock (6-decimal USDC units).
interface IRationPoolSource {
    /// @dev Must return the last value recorded at or before `timestamp` (inclusive, keys are block
    ///      timestamps). RationCredit only asks for a `timestamp` strictly in the past.
    function eligibleStockValueAt(uint48 timestamp) external view returns (uint256);
}
