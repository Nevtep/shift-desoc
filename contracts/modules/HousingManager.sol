// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IModuleProduct} from "./interfaces/IModuleProduct.sol";
import {ERC1155} from "@openzeppelin/contracts/token/ERC1155/ERC1155.sol";
import {ERC1155Supply} from "@openzeppelin/contracts/token/ERC1155/extensions/ERC1155Supply.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Errors} from "../libs/Errors.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/**
 * @title HousingManager
 * @notice Co-housing reservation system with investor staking and worker discounts
 * @dev Implements IModuleProduct for Marketplace integration
 *
 * Key Features:
 * - Unit ownership tracking via ERC1155 tokens (1 per unit)
 * - Investor staking for backing discounts and quality assurance
 * - Reservation lifecycle with check-in/check-out
 * - Flexible cancellation policies per unit
 * - Marketplace integration via quote/consume/onOrderSettled callbacks
 *
 * Architecture:
 * - Units: Physical spaces with ownership, capacity, pricing
 * - Reservations: Time-bound bookings linked to Marketplace orders
 * - Staking: Investors lock USDC to back units (tracked separately from UnitToken)
 * - Discounts: Community members (ValuableActionSBT holders) get lower rates
 */
interface IHousingParams {
    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256);
}

interface IHousingMarketplace {
    function cancelFromProduct(uint256 resourceId, uint256 refundBps) external returns (uint256 refundAmount);
    function fulfillFromProduct(uint256 resourceId) external;
}

contract HousingManager is IModuleProduct, ERC1155Supply, AccessManaged, ReentrancyGuard, Pausable {
    uint256 public immutable communityId;

    // ============ Constants ============

    uint256 public constant BPS_DENOMINATOR = 10_000;
    uint256 public constant MIN_STAY_NIGHTS = 1;
    uint256 public constant MAX_STAY_NIGHTS = 90;

    // Cancellation refund tiers
    uint256 public constant CANCEL_FULL_REFUND_DAYS = 7; // >7 days = 100% refund
    uint256 public constant CANCEL_HALF_REFUND_DAYS = 3; // 3-7 days = 50% refund
    // <3 days = 0% refund (default)

    // ============ Types ============

    struct Unit {
        uint256 unitId;
        uint256 communityId;
        address owner; // Owner of UnitToken (ERC1155)
        string metadataURI;
        uint256 basePrice; // Price per night in USDC
        uint256 capacity; // Max guests
        bool active; // Whether unit can be reserved
        uint256 cancellationPolicyBps; // Custom refund % if set (0 = use default tiers)
    }

    struct Reservation {
        uint256 reservationId;
        uint256 unitId;
        uint256 orderId; // Marketplace order ID
        address guest;
        uint64 checkInDate; // Unix timestamp (day precision)
        uint64 checkOutDate; // Unix timestamp (day precision)
        uint256 totalPrice; // Amount paid via Marketplace
        ReservationStatus status;
        uint64 checkedInAt; // Actual check-in timestamp (0 if never)
        uint64 checkedOutAt; // Actual check-out timestamp (0 if never)
    }

    enum ReservationStatus {
        NONE,
        PENDING, // Created via Marketplace purchase
        CHECKED_IN, // Guest checked in
        CHECKED_OUT, // Guest checked out
        CANCELLED, // Cancelled (pre-check-in)
        REFUNDED // Refunded via dispute
    }

    // ============ State ============

    mapping(uint256 => Unit) public units;
    uint256 public nextUnitId = 1;

    mapping(uint256 => Reservation) public reservations;
    uint256 public nextReservationId = 1;

    // Availability tracking
    mapping(uint256 => mapping(uint256 => bool)) public unitOccupied; // unitId => dayTimestamp => occupied

    // Marketplace integration
    mapping(uint256 => uint256) public orderToReservation; // orderId => reservationId

    // Community treasury (Safe): owner of every unit token; set by the community authority path
    address public communityTreasury;

    // Community policy source (ParamController); unset = built-in default tiers
    IHousingParams public paramController;

    // Marketplace that created each reservation (recorded in consume)
    mapping(uint256 => address) public reservationMarketplace;

    bytes32 public constant HOUSING_CANCEL_CUTOFF = keccak256("HOUSING_CANCEL_CUTOFF");
    bytes32 public constant HOUSING_CANCEL_LATE_REFUND_BPS = keccak256("HOUSING_CANCEL_LATE_REFUND_BPS");

    event ParamControllerSet(address paramController);

    // ============ Events ============

    event UnitCreated(uint256 indexed unitId, uint256 indexed communityId, address indexed owner, uint256 basePrice);

    event UnitUpdated(uint256 indexed unitId, bool active, uint256 basePrice);

    event CommunityTreasurySet(address treasury);

    event ReservationCreated(
        uint256 indexed reservationId,
        uint256 indexed unitId,
        uint256 indexed orderId,
        address guest,
        uint64 checkInDate,
        uint64 checkOutDate
    );

    event CheckedIn(uint256 indexed reservationId, uint64 timestamp);

    event CheckedOut(uint256 indexed reservationId, uint64 timestamp);

    event ReservationCancelled(uint256 indexed reservationId, uint256 refundAmount);

    event ReservationRefunded(uint256 indexed reservationId);

    // ============ Errors ============

    error UnitNotFound(uint256 unitId);
    error UnitNotActive(uint256 unitId);
    error ReservationNotFound(uint256 reservationId);
    error InvalidDateRange(uint64 checkIn, uint64 checkOut);
    error UnitNotAvailable(uint256 unitId, uint64 checkIn, uint64 checkOut);
    error MaxStayExceeded(uint256 nights, uint256 maxAllowed);
    error TreasuryNotSet();
    error UnitsExist();
    error OnlyGuest();
    error InvalidStatus(ReservationStatus current, ReservationStatus required);
    error MinStayNotMet(uint256 nights, uint256 required);

    // ============ Modifiers ============

    modifier unitExists(uint256 unitId) {
        if (units[unitId].unitId == 0) revert UnitNotFound(unitId);
        _;
    }

    modifier reservationExists(uint256 reservationId) {
        if (reservations[reservationId].reservationId == 0) {
            revert ReservationNotFound(reservationId);
        }
        _;
    }

    // ============ Constructor ============

    constructor(address manager, uint256 _communityId) ERC1155("") AccessManaged(manager) {
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");

        communityId = _communityId;
    }

    // ============ Unit Management ============

    /**
     * @notice Set the community treasury that owns every unit token
     * @dev Restricted (admin in Admin-managed mode, timelock in Governance-managed mode)
     */
    function setCommunityTreasury(address treasury) external restricted {
        if (treasury == address(0)) revert Errors.ZeroAddress();
        // Unit owner and ERC1155 balances are fixed at creation: the treasury cannot change once units exist
        if (nextUnitId > 1) revert UnitsExist();
        communityTreasury = treasury;
        emit CommunityTreasurySet(treasury);
    }

    /**
     * @notice Create a new housing unit owned by the community
     * @dev Mints the single UnitToken (ERC1155) to the community treasury
     */
    function createUnit(
        string calldata metadataURI,
        uint256 basePrice,
        uint256 capacity,
        uint256 cancellationPolicyBps
    ) external restricted returns (uint256 unitId) {
        address unitOwner = communityTreasury;
        if (unitOwner == address(0)) revert TreasuryNotSet();
        // The store refuses a refund above the payment, so a larger one would block every cancellation
        if (cancellationPolicyBps > BPS_DENOMINATOR) revert Errors.InvalidInput("Cancellation refund above 100%");
        unitId = nextUnitId++;

        units[unitId] = Unit({
            unitId: unitId,
            communityId: communityId,
            owner: unitOwner,
            metadataURI: metadataURI,
            basePrice: basePrice,
            capacity: capacity,
            active: true,
            cancellationPolicyBps: cancellationPolicyBps
        });

        // Mint UnitToken (1 per unit, non-fungible within HousingManager context)
        _mint(unitOwner, unitId, 1, "");

        emit UnitCreated(unitId, communityId, unitOwner, basePrice);
    }

    /**
     * @notice Update unit status and pricing
     * @dev Restricted: the unit owner is the community, which acts through its authority path
     */
    function updateUnit(uint256 unitId, bool active, uint256 basePrice) external restricted unitExists(unitId) {
        Unit storage unit = units[unitId];

        unit.active = active;
        if (basePrice > 0) {
            unit.basePrice = basePrice;
        }

        emit UnitUpdated(unitId, active, basePrice);
    }

    // ============ IModuleProduct Implementation ============

    /**
     * @notice Calculate reservation price with minimum stay validation
     * @param productId The unitId
     * @param params ABI-encoded (uint64 checkIn, uint64 checkOut)
     * @param basePrice Suggested price (overridden by unit.basePrice)
     * @return finalPrice Total price for the stay
     */
    function quote(uint256 productId, bytes calldata params, uint256 basePrice)
        external
        view
        override
        returns (uint256 finalPrice)
    {
        basePrice; // base price intentionally ignored (unit's basePrice used)
        Unit storage unit = units[productId];
        if (unit.unitId == 0) revert UnitNotFound(productId);

        (uint64 checkInTime, uint64 checkOutTime) = abi.decode(params, (uint64, uint64));

        // Validate date range
        if (checkOutTime <= checkInTime) revert InvalidDateRange(checkInTime, checkOutTime);

        // Calculate nights
        uint256 nights = _nightsBetween(checkInTime, checkOutTime);
        if (nights < MIN_STAY_NIGHTS) revert MinStayNotMet(nights, MIN_STAY_NIGHTS);
        if (nights > MAX_STAY_NIGHTS) revert MaxStayExceeded(nights, MAX_STAY_NIGHTS);

        // Use unit's base price (ignore suggested basePrice)
        finalPrice = unit.basePrice * nights;
    }

    /**
     * @notice Create reservation (called by Marketplace on purchase)
     * @param productId The unitId
     * @param buyer The guest address
     * @param params ABI-encoded (uint64 checkIn, uint64 checkOut)
     * @param amountPaid Amount in escrow (from Marketplace)
     * @param orderId Marketplace order id this reservation belongs to
     * @return resourceId The reservationId
     */
    function consume(uint256 productId, address buyer, bytes calldata params, uint256 amountPaid, uint256 orderId)
        external
        override
        restricted
        whenNotPaused returns (uint256 resourceId)
    {
        Unit storage unit = units[productId];
        if (unit.unitId == 0) revert UnitNotFound(productId);
        if (!unit.active) revert UnitNotActive(productId);

        (uint64 checkInTime, uint64 checkOutTime) = abi.decode(params, (uint64, uint64));

        // Validate availability
        uint256 nights = _nightsBetween(checkInTime, checkOutTime);
        if (nights > MAX_STAY_NIGHTS) revert MaxStayExceeded(nights, MAX_STAY_NIGHTS);
        if (!_isAvailable(productId, checkInTime, checkOutTime)) {
            revert UnitNotAvailable(productId, checkInTime, checkOutTime);
        }

        // Mark dates as occupied
        _markOccupied(productId, checkInTime, checkOutTime);

        // Create reservation
        resourceId = nextReservationId++;
        reservations[resourceId] = Reservation({
            reservationId: resourceId,
            unitId: productId,
            orderId: orderId,
            guest: buyer,
            checkInDate: checkInTime,
            checkOutDate: checkOutTime,
            totalPrice: amountPaid,
            status: ReservationStatus.PENDING,
            checkedInAt: 0,
            checkedOutAt: 0
        });

        reservationMarketplace[resourceId] = msg.sender;
        orderToReservation[orderId] = resourceId;

        emit ReservationCreated(resourceId, productId, orderId, buyer, checkInTime, checkOutTime);
    }

    /// @inheritdoc IModuleProduct
    function resourcePeriod(uint256 resourceId) external view override returns (uint64 start, uint64 end) {
        Reservation storage reservation = reservations[resourceId];
        return (reservation.checkInDate, reservation.checkOutDate);
    }

    /**
     * @notice Handle settlement outcomes from Marketplace
     * @param productId The unitId
     * @param resourceId The reservationId
     * @param outcome 1=PAID (settled), 2=REFUNDED (dispute)
     */
    function onOrderSettled(uint256 productId, uint256 resourceId, uint8 outcome) external override restricted whenNotPaused {
        productId; // unused in current flow; reserved for future logic
        Reservation storage reservation = reservations[resourceId];
        if (reservation.reservationId == 0) return; // Graceful handling for non-existent

        if (outcome == 2) {
            // REFUNDED - cancel reservation and free dates
            reservation.status = ReservationStatus.REFUNDED;
            _markAvailable(reservation.unitId, reservation.checkInDate, reservation.checkOutDate);
            emit ReservationRefunded(resourceId);
        }
        // outcome == 1 (PAID) - no action needed, reservation remains PENDING until check-in
    }

    // ============ Reservation Lifecycle ============

    /**
     * @notice Guest checks in
     * @dev Can only check in on or after checkInDate
     */
    function checkIn(uint256 reservationId) external reservationExists(reservationId) {
        Reservation storage reservation = reservations[reservationId];

        if (msg.sender != reservation.guest) revert OnlyGuest();
        if (reservation.status != ReservationStatus.PENDING) {
            revert InvalidStatus(reservation.status, ReservationStatus.PENDING);
        }
        if (block.timestamp < reservation.checkInDate) {
            revert Errors.InvalidInput("Too early to check in");
        }

        reservation.status = ReservationStatus.CHECKED_IN;
        reservation.checkedInAt = uint64(block.timestamp);

        emit CheckedIn(reservationId, reservation.checkedInAt);
    }

    /**
     * @notice Guest checks out
     * @dev Can only check out after checking in
     */
    function checkOut(uint256 reservationId) external reservationExists(reservationId) {
        Reservation storage reservation = reservations[reservationId];

        if (msg.sender != reservation.guest) revert OnlyGuest();
        if (reservation.status != ReservationStatus.CHECKED_IN) {
            revert InvalidStatus(reservation.status, ReservationStatus.CHECKED_IN);
        }

        reservation.status = ReservationStatus.CHECKED_OUT;
        reservation.checkedOutAt = uint64(block.timestamp);

        emit CheckedOut(reservationId, reservation.checkedOutAt);

        // Check-out fulfils the order (the claim window still follows the reservation dates). Tolerant on purpose:
        // an order the operator already fulfilled must not block the guest's check-out.
        address market = reservationMarketplace[reservationId];
        if (market != address(0)) {
            try IHousingMarketplace(market).fulfillFromProduct(reservationId) {} catch {}
        }
    }

    /**
     * @notice Set the community policy source (ParamController)
     */
    function setParamController(address _paramController) external restricted {
        paramController = IHousingParams(_paramController);
        emit ParamControllerSet(_paramController);
    }

    /**
     * @notice Guest cancels a reservation before check-in and is refunded per the community policy
     * @dev Frees the dates and unwinds the Marketplace escrow; settlement stays seller-only
     */
    function cancelReservation(uint256 reservationId) external nonReentrant reservationExists(reservationId) whenNotPaused {
        Reservation storage reservation = reservations[reservationId];

        if (msg.sender != reservation.guest) revert OnlyGuest();
        if (reservation.status != ReservationStatus.PENDING) {
            revert InvalidStatus(reservation.status, ReservationStatus.PENDING);
        }
        if (block.timestamp >= reservation.checkInDate) {
            revert Errors.InvalidInput("Check-in already started");
        }

        uint256 refundBps = getCancellationRefundBps(reservationId);

        reservation.status = ReservationStatus.CANCELLED;
        _markAvailable(reservation.unitId, reservation.checkInDate, reservation.checkOutDate);

        uint256 refundAmount = IHousingMarketplace(reservationMarketplace[reservationId]).cancelFromProduct(
            reservationId, refundBps
        );

        emit ReservationCancelled(reservationId, refundAmount);
        if (refundAmount > 0) emit ReservationRefunded(reservationId);
    }

    /**
     * @notice Calculate cancellation refund based on policy
     * @dev Returns refund amount in BPS (10000 = 100%)
     */
    function getCancellationRefundBps(uint256 reservationId) public view returns (uint256 refundBps) {
        Reservation storage reservation = reservations[reservationId];
        Unit storage unit = units[reservation.unitId];

        if (block.timestamp >= reservation.checkInDate) return 0;

        // Community policy (ParamController, keyed by communityId): full refund before the cutoff, partial after
        if (address(paramController) != address(0)) {
            uint256 cutoff = paramController.getUint256(communityId, HOUSING_CANCEL_CUTOFF);
            if (cutoff > 0) {
                if (reservation.checkInDate - block.timestamp >= cutoff) return BPS_DENOMINATOR;
                uint256 lateBps = paramController.getUint256(communityId, HOUSING_CANCEL_LATE_REFUND_BPS);
                return lateBps > BPS_DENOMINATOR ? BPS_DENOMINATOR : lateBps;
            }
        }

        // If custom policy set, use it
        if (unit.cancellationPolicyBps > 0) {
            return unit.cancellationPolicyBps;
        }

        // Otherwise use default tiered policy
        uint256 daysUntilCheckIn = (reservation.checkInDate - block.timestamp) / 1 days;

        if (daysUntilCheckIn >= CANCEL_FULL_REFUND_DAYS) {
            return BPS_DENOMINATOR; // 100% refund
        } else if (daysUntilCheckIn >= CANCEL_HALF_REFUND_DAYS) {
            return BPS_DENOMINATOR / 2; // 50% refund
        } else {
            return 0; // No refund
        }
    }

    // ============ Availability Helpers ============

    /// @dev Nights are the occupied day buckets, the same ones `_markOccupied` blocks, so price and occupancy agree
    function _nightsBetween(uint64 checkInTime, uint64 checkOutTime) internal pure returns (uint256) {
        return (_dayTimestamp(checkOutTime) - _dayTimestamp(checkInTime)) / 1 days;
    }

    function _isAvailable(uint256 unitId, uint64 checkInTime, uint64 checkOutTime) internal view returns (bool) {
        uint256 current = _dayTimestamp(checkInTime);
        uint256 end = _dayTimestamp(checkOutTime);

        while (current < end) {
            if (unitOccupied[unitId][current]) {
                return false;
            }
            current += 1 days;
        }
        return true;
    }

    function _markOccupied(uint256 unitId, uint64 checkInTime, uint64 checkOutTime) internal {
        uint256 current = _dayTimestamp(checkInTime);
        uint256 end = _dayTimestamp(checkOutTime);

        while (current < end) {
            unitOccupied[unitId][current] = true;
            current += 1 days;
        }
    }

    function _markAvailable(uint256 unitId, uint64 checkInTime, uint64 checkOutTime) internal {
        uint256 current = _dayTimestamp(checkInTime);
        uint256 end = _dayTimestamp(checkOutTime);

        while (current < end) {
            unitOccupied[unitId][current] = false;
            current += 1 days;
        }
    }

    function _dayTimestamp(uint64 timestamp) internal pure returns (uint256) {
        return (timestamp / 1 days) * 1 days;
    }

    // ============ View Functions ============

    function getUnit(uint256 unitId) external view returns (Unit memory) {
        return units[unitId];
    }

    function getReservation(uint256 reservationId) external view returns (Reservation memory) {
        return reservations[reservationId];
    }

    function isAvailable(uint256 unitId, uint64 checkInTime, uint64 checkOutTime) external view returns (bool) {
        return _isAvailable(unitId, checkInTime, checkOutTime);
    }

    // ============ Circuit breaker (SHI-284) ============

    /// @notice Stop the fund-moving entry points of this module (restricted: governance, or the admin in Admin-managed mode)
    function pause() external restricted {
        _pause();
    }

    /// @notice Resume the module
    function unpause() external restricted {
        _unpause();
    }
}
