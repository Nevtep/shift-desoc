// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IDisputeReceiver
/// @notice The store side of an order claim: it holds the escrow while the claim is open and pays what it is told
/// @dev Both calls are restricted to the disputes module
interface IDisputeReceiver {
    /**
     * @notice Freeze an order that can still be claimed
     * @return buyer Who paid the order
     * @return seller Who answers for it: whoever marked it delivered, or the community treasury
     * @return amount What the order paid
     */
    function holdOrder(uint256 orderId) external returns (address buyer, address seller, uint256 amount);

    /**
     * @notice Close a held order
     * @param orderId The held order
     * @param refundAmount What goes back to the buyer; the rest goes to the community
     */
    function onDisputeResolved(uint256 orderId, uint256 refundAmount) external;
}
