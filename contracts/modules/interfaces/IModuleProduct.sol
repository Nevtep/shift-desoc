// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/**
 * @title IModuleProduct
 * @notice Stock provider of a Marketplace offer: availability lives in the module instead of a unit counter
 * @dev Governance allows each provider (`Marketplace.setStockProvider`). Modules like HousingManager implement it to
 *      provide:
 *      - Dynamic pricing via quote()
 *      - Resource creation via consume()
 *      - Post-settlement hooks via onOrderSettled()
 */
interface IModuleProduct {
    /**
     * @notice Calculate final price for a product purchase
     * @dev Should revert if product is unavailable or params are invalid
     * @param productId Module-specific product identifier (e.g. unitId for housing)
     * @param params ABI-encoded module-specific parameters (e.g. dates for housing)
     * @param basePrice Base price from the Marketplace offer
     * @return finalPrice The computed final price for this purchase
     */
    function quote(uint256 productId, bytes calldata params, uint256 basePrice)
        external
        view
        returns (uint256 finalPrice);

    /**
     * @notice Create a resource after payment has been escrowed
     * @dev Called by Marketplace after funds are secured
     *      Should revert if resource cannot be created (e.g. race condition)
     * @param productId Module-specific product identifier
     * @param buyer Address of the buyer
     * @param params ABI-encoded module-specific parameters
     * @param amountPaid Amount that was paid and escrowed (0 for add-on orders)
     * @param orderId Marketplace order id the resource belongs to (assigned before this call)
     * @return resourceId Module-specific resource identifier (e.g. reservationId)
     */
    function consume(uint256 productId, address buyer, bytes calldata params, uint256 amountPaid, uint256 orderId)
        external
        returns (uint256 resourceId);

    /**
     * @notice When the resource is used. The buyer can claim the order from `start` until the claim window after `end`
     * @dev Read once, right after `consume`: the dates of a resource must not change
     */
    function resourcePeriod(uint256 resourceId) external view returns (uint64 start, uint64 end);

    /**
     * @notice Optional hook called after order settlement
     * @dev Allows modules to update state based on settlement outcome
     * @param productId Module-specific product identifier
     * @param resourceId Module-specific resource identifier returned by consume()
     * @param outcome Settlement outcome (1 = PAID, 2 = REFUNDED)
     */
    function onOrderSettled(uint256 productId, uint256 resourceId, uint8 outcome) external;
}
