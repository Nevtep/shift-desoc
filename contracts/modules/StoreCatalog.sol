// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IStoreCatalog} from "./interfaces/IStoreCatalog.sol";
import {SBTPermissioned} from "./SBTPermissioned.sol";
import {ISBTPermissions} from "./interfaces/ISBTPermissions.sol";
import {Errors} from "../libs/Errors.sol";

/**
 * @title StoreCatalog
 * @notice What the community store sells: offers, prices, stock
 * @dev Holds no money. Offers are managed by holders of the store manager position type (AccessManager authority
 *      as fallback). Taking and restoring units is `restricted`: the AccessManager grants it to the checkout.
 */
contract StoreCatalog is IStoreCatalog, SBTPermissioned, Pausable {
    uint256 private constant BPS_DENOMINATOR = 10_000;
    /// @dev Keeps restoring a unit from ever overflowing, so no offer edit can block a refund
    uint256 private constant MAX_STOCK = type(uint128).max;

    uint256 public immutable communityId;

    mapping(uint256 => Offer) internal _offers;
    uint256 public nextOfferId = 1;

    /// @notice Stock providers offers may declare
    mapping(address => bool) public stockProviders;

    bool internal _communityActive;

    event OfferCreated(
        uint256 indexed offerId,
        uint256 indexed communityId,
        bytes32 indexed deliveryRole,
        StockType stockType,
        address provider,
        uint256 productId
    );

    event OfferUpdated(uint256 indexed offerId, bool active, uint256 basePrice);

    event StockUpdated(uint256 indexed offerId, uint256 stock);

    event StockProviderSet(address indexed provider, bool allowed);

    error OfferNotFound(uint256 offerId);
    error OfferNotActive(uint256 offerId);
    error CommunityNotActive(uint256 communityId);
    error OutOfStock(uint256 offerId);
    error NotCountedOffer(uint256 offerId);
    error ProviderNotApproved(address provider);

    modifier offerExists(uint256 offerId) {
        _requireOffer(offerId);
        _;
    }

    constructor(address manager, uint256 _communityId, address _permissions)
        AccessManaged(manager)
        SBTPermissioned(_permissions)
    {
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        if (ISBTPermissions(_permissions).communityId() != _communityId) {
            revert Errors.InvalidInput("Permissions community");
        }
        communityId = _communityId;
    }

    // ============ Admin Functions ============

    function setCommunityActive(bool active) external restricted {
        _communityActive = active;
    }

    /// @notice Allow or forbid a stock provider (governance/admin). Forbidding stops new orders, not open ones
    function setStockProvider(address provider, bool allowed) external restricted {
        if (provider == address(0)) revert Errors.ZeroAddress();
        stockProviders[provider] = allowed;
        emit StockProviderSet(provider, allowed);
    }

    // ============ Offer Management ============

    /**
     * @notice Create a store offer
     * @param p Offer definition
     * @param positionTokenId The caller's store manager position token (0 = act as the AccessManager authority)
     */
    function createOffer(OfferParams calldata p, uint256 positionTokenId)
        external
        whenNotPaused
        sbtPermitted(positionTokenId)
        returns (uint256 offerId)
    {
        if (!_communityActive) revert CommunityNotActive(communityId);
        if (p.stockType == StockType.PROVIDER) {
            if (!stockProviders[p.provider]) revert ProviderNotApproved(p.provider);
            // Provider quotes (e.g. housing) are priced in the investment currency
            if (p.currency != address(0)) revert Errors.InvalidInput("Provider offers use the investment currency");
        } else if (p.provider != address(0)) {
            revert Errors.InvalidInput("Provider only for provider offers");
        }
        if (p.stockType != StockType.COUNTED && p.stock != 0) {
            revert Errors.InvalidInput("Unlimited offers carry no stock");
        }

        if (p.stock > MAX_STOCK) revert Errors.InvalidInput("Stock too large");
        if (p.basePrice == 0) revert Errors.InvalidInput("Zero price");

        offerId = nextOfferId++;

        _offers[offerId] = Offer({
            offerId: offerId,
            communityId: communityId,
            stockType: p.stockType,
            active: true,
            provider: p.provider,
            productId: p.productId,
            basePrice: p.basePrice,
            stock: p.stock,
            projectId: p.projectId,
            currency: p.currency,
            deliveryRole: p.deliveryRole,
            metadataURI: p.metadataURI
        });

        emit OfferCreated(offerId, communityId, p.deliveryRole, p.stockType, p.provider, p.productId);
        if (p.stockType == StockType.COUNTED) _emitStock(offerId);
    }

    /// @notice Update offer status and price (0 keeps the price). Store manager or authority
    function updateOffer(uint256 offerId, bool active, uint256 basePrice, uint256 positionTokenId)
        external
        offerExists(offerId)
        sbtPermitted(positionTokenId)
    {
        Offer storage offer = _offers[offerId];

        offer.active = active;
        if (basePrice > 0) {
            offer.basePrice = basePrice;
        }

        emit OfferUpdated(offerId, active, basePrice);
    }

    /// @notice Add units to a counted offer. Store manager or authority
    function addStock(uint256 offerId, uint256 units, uint256 positionTokenId)
        external
        offerExists(offerId)
        sbtPermitted(positionTokenId)
    {
        Offer storage offer = _countedOffer(offerId);
        if (units > MAX_STOCK || offer.stock + units > MAX_STOCK) revert Errors.InvalidInput("Stock too large");
        offer.stock += units;
        _emitStock(offerId);
    }

    /// @notice Remove units from a counted offer. Store manager or authority
    function removeStock(uint256 offerId, uint256 units, uint256 positionTokenId)
        external
        offerExists(offerId)
        sbtPermitted(positionTokenId)
    {
        Offer storage offer = _countedOffer(offerId);
        if (units > offer.stock) revert OutOfStock(offerId);
        offer.stock -= units;
        _emitStock(offerId);
    }

    // ============ Checkout (restricted: the Marketplace and installed modules that take stock) ============

    function takeUnit(uint256 offerId)
        external
        restricted
        offerExists(offerId)
        returns (OfferTerms memory terms)
    {
        Offer storage offer = _offers[offerId];
        if (!_communityActive) revert CommunityNotActive(communityId);
        if (!offer.active) revert OfferNotActive(offerId);

        if (offer.stockType == StockType.PROVIDER) {
            if (!stockProviders[offer.provider]) revert ProviderNotApproved(offer.provider);
        } else if (offer.stockType == StockType.COUNTED) {
            if (offer.stock == 0) revert OutOfStock(offerId);
            --offer.stock;
            _emitStock(offerId);
        }

        return _terms(offer);
    }

    function restoreUnit(uint256 offerId) external restricted {
        Offer storage offer = _offers[offerId];
        if (offer.stockType != StockType.COUNTED) return;
        ++offer.stock;
        _emitStock(offerId);
    }

    // ============ View Functions ============

    function getOffer(uint256 offerId) external view returns (Offer memory) {
        return _offers[offerId];
    }

    function offerTerms(uint256 offerId) external view returns (OfferTerms memory) {
        return _terms(_offers[offerId]);
    }

    function communityActive() external view returns (bool) {
        return _communityActive;
    }

    // ============ Circuit breaker ============

    /// @notice Stop new offers (restricted: governance, or the admin in Admin-managed mode)
    function pause() external restricted {
        _pause();
    }

    /// @notice Resume the module
    function unpause() external restricted {
        _unpause();
    }

    // ============ Internal ============

    function _terms(Offer storage offer) internal view returns (OfferTerms memory) {
        return OfferTerms(
            offer.stockType, offer.provider, offer.productId, offer.basePrice, offer.projectId, offer.currency, offer.deliveryRole
        );
    }

    function _countedOffer(uint256 offerId) internal view returns (Offer storage offer) {
        offer = _offers[offerId];
        if (offer.stockType != StockType.COUNTED) revert NotCountedOffer(offerId);
    }

    function _requireOffer(uint256 offerId) internal view {
        if (_offers[offerId].offerId == 0) revert OfferNotFound(offerId);
    }

    function _emitStock(uint256 offerId) internal {
        emit StockUpdated(offerId, _offers[offerId].stock);
    }
}
