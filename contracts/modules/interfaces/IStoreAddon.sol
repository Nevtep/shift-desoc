// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IStoreAddon
/// @notice Callback a governance-approved Marketplace add-on implements
/// @dev The call is made with a fixed gas allowance and its failure is ignored (the order closes anyway), so an add-on
///      must be able to reconcile from `Marketplace.getOrder` (`status`, `refundedBps`)
interface IStoreAddon {
    /**
     * @notice An order this add-on created reached a final state
     * @param orderId Marketplace order id
     * @param status `Marketplace.OrderStatus`: SETTLED, REFUNDED or CANCELLED
     * @param refundBps Share of the order returned to the buyer (10000 = all of it)
     */
    function onOrderClosed(uint256 orderId, uint8 status, uint16 refundBps) external;
}
