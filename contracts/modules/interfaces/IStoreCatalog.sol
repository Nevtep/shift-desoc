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

    enum AddonStatus {
        NONE,
        ACTIVE,
        PAUSED,
        REVOKED
    }

    /// @notice Who funds the native arbitration fee for disputes on an offer
    enum FeePayer {
        BUYER,
        COMMUNITY,
        SPLIT
    }

    /// @notice Per-offer remedy: share of the order refunded to the buyer; the rest goes to the RevenueRouter
    struct RefundPolicy {
        uint16 refundBps; // 0 = no policy remedy
        FeePayer feePayer;
        uint16 buyerFeeShareBps; // buyer share of the arbitration fee when feePayer == SPLIT
    }

    struct OfferParams {
        StockType stockType;
        address provider; // Stock provider, only for PROVIDER offers
        uint256 productId; // Provider-specific id (e.g. unitId for housing)
        uint256 basePrice; // Price in USDC units
        uint256 stock; // Initial units, only for COUNTED offers
        uint256 cohortTag; // 0 = distribute to all cohorts, else specific cohortId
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
        uint256 stock; // Units left (COUNTED), including the ones set aside
        uint256 cohortTag;
        bytes32 deliveryRole;
        string metadataURI;
    }

    /// @notice What the checkout needs to know about an offer
    struct OfferTerms {
        StockType stockType;
        address provider;
        uint256 productId;
        uint256 basePrice;
        uint256 cohortTag;
        bytes32 deliveryRole;
    }

    function communityId() external view returns (uint256);

    function offerTerms(uint256 offerId) external view returns (OfferTerms memory);

    /// @notice Sell one unit (restricted to the checkout). `addon` 0 = paid in USDC, else from that add-on's set-aside
    function takeUnit(uint256 offerId, address addon)
        external
        returns (OfferTerms memory terms, RefundPolicy memory policy);

    /// @notice Return the unit of a closed order (restricted to the checkout)
    function restoreUnit(uint256 offerId, address addon) external;
}
