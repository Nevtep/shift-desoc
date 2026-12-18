// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISBTPermissioned} from "./ISBTPermissions.sol";

/// @notice Types of the store catalog and the surface the Marketplace checkout uses
interface IStoreCatalog is ISBTPermissioned {
    enum StockType {
        COUNTED, // Unit counter
        UNLIMITED, // Services
        PROVIDER // Availability lives in a stock provider (IModuleProduct)
    }

    struct OfferParams {
        StockType stockType;
        address provider; // Stock provider, only for PROVIDER offers
        uint256 productId; // Provider-specific id (e.g. unitId for housing)
        uint256 basePrice; // Price in units of `currency`
        uint256 stock; // Initial units, only for COUNTED offers
        uint256 projectId; // ProjectFactory project whose cohorts this sale also pays (0 = none)
        address currency; // A currency the Marketplace accepts (address(0) = the investment currency)
        bytes32 deliveryRole; // Position type whose holders mark orders delivered (0 = only whom the AccessManager allows)
        string metadataURI; // Off-chain description, terms, etc.
    }

    struct Offer {
        uint256 offerId;
        uint256 communityId;
        StockType stockType;
        bool active;
        address provider;
        uint256 productId;
        uint256 basePrice;
        uint256 stock; // Units left (COUNTED)
        uint256 projectId;
        address currency;
        bytes32 deliveryRole;
        string metadataURI;
    }

    /// @notice What the checkout needs to know about an offer
    struct OfferTerms {
        StockType stockType;
        address provider;
        uint256 productId;
        uint256 basePrice;
        uint256 projectId;
        address currency;
        bytes32 deliveryRole;
    }

    function communityId() external view returns (uint256);

    function offerTerms(uint256 offerId) external view returns (OfferTerms memory);

    /// @notice Take one unit of an offer (restricted: the checkout and installed modules that take stock)
    function takeUnit(uint256 offerId) external returns (OfferTerms memory terms);

    /// @notice Return a taken unit (same callers)
    function restoreUnit(uint256 offerId) external;
}
