// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IStoreCatalog} from "./interfaces/IStoreCatalog.sol";
import {Positions} from "../libs/Positions.sol";
import {Errors} from "../libs/Errors.sol";

/**
 * @title StoreCatalog
 * @notice What the community store sells: offers, prices, refund policies, stock and what add-ons set aside
 * @dev Holds no money. Offers are managed by holders of the store manager position type (AccessManager authority
 *      as fallback). Taking and restoring units is `restricted`: the AccessManager grants it to the checkout.
 */
contract StoreCatalog is IStoreCatalog, AccessManaged, Pausable {
    uint256 private constant BPS_DENOMINATOR = 10_000;
    /// @dev Keeps restoring a unit from ever overflowing, so no offer edit can block a refund
    uint256 private constant MAX_STOCK = type(uint128).max;

    uint256 public immutable communityId;
    /// @notice Community SBT that records positions
    address public immutable positionSBT;

    mapping(uint256 => Offer) internal _offers;
    uint256 public nextOfferId = 1;

    // Per-offer refund policy (default: refundBps 0, feePayer BUYER)
    mapping(uint256 => RefundPolicy) public refundPolicies;

    /// @notice Position type whose holders manage the store (0 = only the AccessManager authority)
    bytes32 public storeManagerRole;
    /// @notice Stock providers offers may declare
    mapping(address => bool) public stockProviders;

    mapping(address => AddonStatus) public addonStatus;
    /// @notice Units of an offer reserved for one add-on
    mapping(uint256 => mapping(address => uint256)) public setAside;
    /// @notice Units of an offer reserved for all add-ons; never exceeds its stock
    mapping(uint256 => uint256) public totalSetAside;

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

    event StockUpdated(uint256 indexed offerId, uint256 stock, uint256 totalSetAside);

    event SetAsideUpdated(uint256 indexed offerId, address indexed addon, uint256 units);

    event RefundPolicyUpdated(uint256 indexed offerId, uint16 refundBps, FeePayer feePayer, uint16 buyerFeeShareBps);

    event StoreManagerRoleSet(bytes32 indexed roleTypeId);
    event StockProviderSet(address indexed provider, bool allowed);
    event AddonStatusChanged(address indexed addon, AddonStatus status);

    error OfferNotFound(uint256 offerId);
    error OfferNotActive(uint256 offerId);
    error CommunityNotActive(uint256 communityId);
    error OutOfStock(uint256 offerId);
    error NotCountedOffer(uint256 offerId);
    error ProviderNotApproved(address provider);
    error AddonNotActive(address addon);
    error InsufficientSetAside(uint256 available, uint256 requested);

    modifier offerExists(uint256 offerId) {
        _requireOffer(offerId);
        _;
    }

    constructor(address manager, uint256 _communityId, address _positionSBT) AccessManaged(manager) {
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        if (_positionSBT == address(0)) revert Errors.ZeroAddress();
        communityId = _communityId;
        positionSBT = _positionSBT;
    }

    // ============ Admin Functions ============

    function setCommunityActive(bool active) external restricted {
        _communityActive = active;
    }

    /// @notice Designate the position type that manages the store (governance/admin)
    function setStoreManagerRole(bytes32 roleTypeId) external restricted {
        storeManagerRole = roleTypeId;
        emit StoreManagerRoleSet(roleTypeId);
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
        returns (uint256 offerId)
    {
        _checkStoreManager(positionTokenId);
        if (!_communityActive) revert CommunityNotActive(communityId);
        if (p.deliveryRole == bytes32(0)) revert Errors.InvalidInput("Delivery role required");
        if (p.stockType == StockType.PROVIDER) {
            if (!stockProviders[p.provider]) revert ProviderNotApproved(p.provider);
        } else if (p.provider != address(0)) {
            revert Errors.InvalidInput("Provider only for provider offers");
        }
        if (p.stockType != StockType.COUNTED && p.stock != 0) {
            revert Errors.InvalidInput("Unlimited offers carry no stock");
        }

        if (p.stock > MAX_STOCK) revert Errors.InvalidInput("Stock too large");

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
            cohortTag: p.cohortTag,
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
    {
        _checkStoreManager(positionTokenId);
        Offer storage offer = _offers[offerId];

        offer.active = active;
        if (basePrice > 0) {
            offer.basePrice = basePrice;
        }

        emit OfferUpdated(offerId, active, basePrice);
    }

    /// @notice Add units to a counted offer. Store manager or authority
    function addStock(uint256 offerId, uint256 units, uint256 positionTokenId) external offerExists(offerId) {
        _checkStoreManager(positionTokenId);
        Offer storage offer = _countedOffer(offerId);
        if (units > MAX_STOCK || offer.stock + units > MAX_STOCK) revert Errors.InvalidInput("Stock too large");
        offer.stock += units;
        _emitStock(offerId);
    }

    /// @notice Remove units that are not set aside. Store manager or authority
    function removeStock(uint256 offerId, uint256 units, uint256 positionTokenId) external offerExists(offerId) {
        _checkStoreManager(positionTokenId);
        Offer storage offer = _countedOffer(offerId);
        uint256 reserved = totalSetAside[offerId];
        if (units > offer.stock - reserved) revert OutOfStock(offerId);
        offer.stock -= units;
        _emitStock(offerId);
    }

    // ============ Add-on plug ============

    /// @notice Approve or re-enable an add-on (governance, or the admin in Admin-managed mode)
    function approveAddon(address addon) external restricted {
        if (addon.code.length == 0) revert Errors.InvalidInput("Add-on must be a contract");
        _setAddonStatus(addon, AddonStatus.ACTIVE);
    }

    /// @notice Revoke an add-on (governance, or the admin in Admin-managed mode)
    function revokeAddon(address addon) external restricted {
        if (addonStatus[addon] == AddonStatus.NONE) revert AddonNotActive(addon);
        _setAddonStatus(addon, AddonStatus.REVOKED);
    }

    /// @notice Immediately stop an add-on's new set-asides and orders. Store manager or authority
    function pauseAddon(address addon, uint256 positionTokenId) external {
        _checkStoreManager(positionTokenId);
        if (addonStatus[addon] != AddonStatus.ACTIVE) revert AddonNotActive(addon);
        _setAddonStatus(addon, AddonStatus.PAUSED);
    }

    /// @notice Return to general stock what a paused or revoked add-on holds on one offer. Store manager or authority
    function releaseAddonStock(uint256 offerId, address addon, uint256 positionTokenId) external offerExists(offerId) {
        _checkStoreManager(positionTokenId);
        if (addonStatus[addon] == AddonStatus.ACTIVE) revert Errors.InvalidInput("Pause or revoke first");
        _release(offerId, addon, setAside[offerId][addon]);
    }

    /// @notice An active add-on reserves units of a counted offer for itself
    function setAsideStock(uint256 offerId, uint256 units) external offerExists(offerId) whenNotPaused {
        _requireActiveAddon();
        if (units == 0) revert Errors.InvalidInput("Zero units");
        Offer storage offer = _countedOffer(offerId);
        uint256 reserved = totalSetAside[offerId] + units;
        if (reserved > offer.stock) revert OutOfStock(offerId);

        totalSetAside[offerId] = reserved;
        uint256 own = setAside[offerId][msg.sender] + units;
        setAside[offerId][msg.sender] = own;

        emit SetAsideUpdated(offerId, msg.sender, own);
        _emitStock(offerId);
    }

    /// @notice An add-on returns units it holds to general stock
    function releaseStock(uint256 offerId, uint256 units) external offerExists(offerId) {
        if (units == 0) revert Errors.InvalidInput("Zero units");
        _release(offerId, msg.sender, units);
    }

    /**
     * @notice Set the refund policy of an offer (governance/admin)
     * @param refundBps Share of the order refunded to the buyer as policy remedy (0 = none)
     * @param feePayer Who funds the native arbitration fee for disputes on this offer
     * @param buyerFeeShareBps Buyer share of the fee when `feePayer == SPLIT`
     */
    function setRefundPolicy(uint256 offerId, uint16 refundBps, FeePayer feePayer, uint16 buyerFeeShareBps)
        external
        restricted
        offerExists(offerId)
    {
        if (refundBps > BPS_DENOMINATOR) revert Errors.InvalidInput("refundBps above 100%");
        if (buyerFeeShareBps > BPS_DENOMINATOR) revert Errors.InvalidInput("buyerFeeShareBps above 100%");
        refundPolicies[offerId] = RefundPolicy(refundBps, feePayer, buyerFeeShareBps);
        emit RefundPolicyUpdated(offerId, refundBps, feePayer, buyerFeeShareBps);
    }

    // ============ Checkout (restricted: the Marketplace role) ============

    function takeUnit(uint256 offerId, address addon)
        external
        restricted
        offerExists(offerId)
        returns (OfferTerms memory terms, RefundPolicy memory policy)
    {
        Offer storage offer = _offers[offerId];
        if (!_communityActive) revert CommunityNotActive(communityId);
        if (!offer.active) revert OfferNotActive(offerId);
        if (addon != address(0)) {
            if (addonStatus[addon] != AddonStatus.ACTIVE) revert AddonNotActive(addon);
            if (offer.stockType == StockType.UNLIMITED) revert NotCountedOffer(offerId);
        }

        if (offer.stockType == StockType.PROVIDER) {
            if (!stockProviders[offer.provider]) revert ProviderNotApproved(offer.provider);
        } else if (offer.stockType == StockType.COUNTED) {
            if (addon == address(0)) {
                if (offer.stock <= totalSetAside[offerId]) revert OutOfStock(offerId);
            } else {
                uint256 own = setAside[offerId][addon];
                if (own == 0) revert OutOfStock(offerId);
                setAside[offerId][addon] = own - 1;
                --totalSetAside[offerId];
                emit SetAsideUpdated(offerId, addon, own - 1);
            }
            --offer.stock;
            _emitStock(offerId);
        }

        return (_terms(offer), refundPolicies[offerId]);
    }

    /// @dev The unit goes back where it came from; a paused or revoked add-on does not get it back
    function restoreUnit(uint256 offerId, address addon) external restricted {
        Offer storage offer = _offers[offerId];
        if (offer.stockType != StockType.COUNTED) return;
        ++offer.stock;
        if (addon != address(0) && addonStatus[addon] == AddonStatus.ACTIVE) {
            ++totalSetAside[offerId];
            uint256 own = ++setAside[offerId][addon];
            emit SetAsideUpdated(offerId, addon, own);
        }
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

    /// @notice Stop new offers and set-asides (restricted: governance, or the admin in Admin-managed mode)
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
            offer.stockType, offer.provider, offer.productId, offer.basePrice, offer.cohortTag, offer.deliveryRole
        );
    }

    function _countedOffer(uint256 offerId) internal view returns (Offer storage offer) {
        offer = _offers[offerId];
        if (offer.stockType != StockType.COUNTED) revert NotCountedOffer(offerId);
    }

    function _requireActiveAddon() internal view {
        if (addonStatus[msg.sender] != AddonStatus.ACTIVE) revert AddonNotActive(msg.sender);
    }

    function _setAddonStatus(address addon, AddonStatus status) internal {
        addonStatus[addon] = status;
        emit AddonStatusChanged(addon, status);
    }

    function _release(uint256 offerId, address addon, uint256 units) internal {
        uint256 own = setAside[offerId][addon];
        if (units > own) revert InsufficientSetAside(own, units);
        setAside[offerId][addon] = own - units;
        uint256 reserved = totalSetAside[offerId] - units;
        totalSetAside[offerId] = reserved;
        emit SetAsideUpdated(offerId, addon, own - units);
        _emitStock(offerId);
    }

    /// @dev Store manager position holders, else whoever the AccessManager allows for this function (the admin in
    ///      Admin-managed mode, the timelock in Governance-managed mode). Closing the target stops both.
    function _checkStoreManager(uint256 positionTokenId) internal {
        bytes32 role = storeManagerRole;
        if (
            positionTokenId != 0 && role != bytes32(0)
                && Positions.holds(positionSBT, positionTokenId, msg.sender, role, communityId)
                && !IAccessManager(authority()).isTargetClosed(address(this))
        ) return;
        _checkCanCall(msg.sender, msg.data);
    }

    function _requireOffer(uint256 offerId) internal view {
        if (_offers[offerId].offerId == 0) revert OfferNotFound(offerId);
    }

    function _emitStock(uint256 offerId) internal {
        emit StockUpdated(offerId, _offers[offerId].stock, totalSetAside[offerId]);
    }
}
