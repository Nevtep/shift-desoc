// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {Test, console2} from "forge-std/Test.sol";
import {Vm} from "forge-std/Vm.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {Roles} from "contracts/libs/Roles.sol";

/**
 * @title MarketplaceHousing Integration Test
 * @notice Tests complete housing reservation lifecycle via Marketplace
 *
 * Test Coverage:
 * - Unit creation and offer listing
 * - Reservation creation via ModuleProduct.consume
 * - Price calculation (quote with multi-night stays)
 * - Availability enforcement (no double-bookings)
 * - Check-in/check-out lifecycle
 * - Settlement after checkout
 * - Cancellation refund calculations
 * - Edge cases (overlapping dates, min stay violations)
 */
contract MarketplaceHousingTest is StorefrontFixture {
    Marketplace public marketplace;
    RevenueRouter public router;
    MockArbitrator public arbitrator;
    HousingManager public housing;
    CommerceDisputes public disputes;
    AccessManager public accessManager;

    ERC20Mock public usdc;

    address public owner = address(this);
    address public unitOwner = address(0x10);
    address public guest1 = address(0x20);
    address public guest2 = address(0x21);

    uint256 public constant COMMUNITY_ID = 1;
    uint256 public constant PRICE_PER_NIGHT = 50e6; // 50 USDC
    uint256 public constant UNIT_CAPACITY = 2;

    uint256 public unitId;
    uint256 public offerId;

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

    function setUp() public {
        // Deploy tokens
        usdc = new ERC20Mock();

        // Deploy system contracts
        accessManager = new AccessManager(owner);
        disputes = _newDisputes(address(accessManager), COMMUNITY_ID);
        marketplace = _newStore(address(accessManager), address(disputes), COMMUNITY_ID, address(usdc));
        housing = new HousingManager(address(accessManager), COMMUNITY_ID);
        housing.setCommunityTreasury(address(0x7EA5));

        bytes4[] memory marketplaceAdmin = new bytes4[](4);
        marketplaceAdmin[0] = marketplace.setRevenueRouter.selector;
        marketplaceAdmin[1] = marketplace.setRevenueRouter.selector;
        marketplaceAdmin[2] = marketplace.setRevenueRouter.selector;
        marketplaceAdmin[3] = marketplace.setRevenueRouter.selector;
        accessManager.setTargetFunctionRole(address(marketplace), marketplaceAdmin, accessManager.ADMIN_ROLE());

        bytes4[] memory housingAdmin = new bytes4[](1);
        housingAdmin[0] = housing.createUnit.selector;
        accessManager.setTargetFunctionRole(address(housing), housingAdmin, accessManager.ADMIN_ROLE());

        bytes4[] memory housingMarketplaceSelectors = new bytes4[](2);
        housingMarketplaceSelectors[0] = housing.consume.selector;
        housingMarketplaceSelectors[1] = housing.onOrderSettled.selector;
        accessManager.setTargetFunctionRole(
            address(housing),
            housingMarketplaceSelectors,
            Roles.HOUSING_MARKETPLACE_CALLER_ROLE
        );
        accessManager.grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, address(marketplace), 0);

        bytes4[] memory disputesAdmin = new bytes4[](1);
        disputesAdmin[0] = disputes.setDisputeReceiver.selector;
        accessManager.setTargetFunctionRole(address(disputes), disputesAdmin, accessManager.ADMIN_ROLE());


        // Configure disputes system
        disputes.setDisputeReceiver(address(marketplace));
        arbitrator = _wireArbitrator(disputes);

        // Configure marketplace
        catalog.setCommunityActive(true);
        router = _wireRouter(accessManager, marketplace, address(usdc), COMMUNITY_ID);

        // Create housing unit
        unitId = housing.createUnit(
            "ipfs://unit1-metadata",
            PRICE_PER_NIGHT,
            UNIT_CAPACITY,
            0 // No custom cancellation policy (use defaults)
        );

        // Unit owner creates marketplace offer
        offerId = _listProvider(address(housing), unitId, PRICE_PER_NIGHT);

        // Mint tokens to guests
        usdc.mint(guest1, 10000e6);
        usdc.mint(guest2, 10000e6);

        vm.prank(guest1);
        usdc.approve(address(marketplace), type(uint256).max);

        vm.prank(guest2);
        usdc.approve(address(marketplace), type(uint256).max);
    }

    // ============ Unit & Offer Creation Tests ============

    function test_UnitCreationMintsToken() public {
        // The community treasury received the ERC1155 token
        assertEq(housing.balanceOf(address(0x7EA5), unitId), 1);

        HousingManager.Unit memory unit = housing.getUnit(unitId);
        assertEq(unit.unitId, unitId);
        assertEq(unit.communityId, COMMUNITY_ID);
        assertEq(unit.owner, address(0x7EA5));
        assertEq(unit.basePrice, PRICE_PER_NIGHT);
        assertEq(unit.capacity, UNIT_CAPACITY);
        assertTrue(unit.active);
    }

    function test_OfferLinksToUnit() public {
        IStoreCatalog.Offer memory offer = catalog.getOffer(offerId);
        assertEq(uint8(offer.stockType), uint8(IStoreCatalog.StockType.PROVIDER));
        assertEq(offer.provider, address(housing));
        assertEq(offer.productId, unitId);
        assertEq(offer.basePrice, PRICE_PER_NIGHT);
    }

    // ============ Pricing & Quote Tests ============

    function test_QuoteCalculatesMultiNightPrice() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 5 days; // 5 nights
        bytes memory params = abi.encode(checkIn, checkOut);

        uint256 quotedPrice = housing.quote(unitId, params, PRICE_PER_NIGHT);
        assertEq(quotedPrice, PRICE_PER_NIGHT * 5);
    }

    function test_RevertWhen_StayTooShort() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn; // 0 nights
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.expectRevert();
        housing.quote(unitId, params, PRICE_PER_NIGHT);
    }

    function test_RevertWhen_InvalidDateRange() public {
        uint64 checkIn = uint64(block.timestamp + 5 days);
        uint64 checkOut = checkIn - 1 days; // checkOut before checkIn
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.expectRevert();
        housing.quote(unitId, params, PRICE_PER_NIGHT);
    }

    // ============ Reservation Creation Tests ============

    function test_PurchaseCreatesReservation() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        uint256 expectedOrderId = marketplace.nextOrderId();
        vm.prank(guest1);
        vm.expectEmit(true, true, true, true);
        emit ReservationCreated(1, unitId, expectedOrderId, guest1, checkIn, checkOut);
        uint256 orderId = marketplace.purchase(offerId, params, type(uint256).max);

        // Verify order created
        Marketplace.Order memory order = marketplace.getOrder(orderId);
        assertEq(order.buyer, guest1);
        assertEq(order.amount, PRICE_PER_NIGHT * 3);
        assertEq(order.resourceId, 1); // reservationId

        // Verify reservation created
        HousingManager.Reservation memory reservation = housing.getReservation(1);
        assertEq(reservation.reservationId, 1);
        assertEq(reservation.unitId, unitId);
        assertEq(reservation.guest, guest1);
        assertEq(reservation.checkInDate, checkIn);
        assertEq(reservation.checkOutDate, checkOut);
        assertEq(reservation.totalPrice, PRICE_PER_NIGHT * 3);
        assertEq(uint8(reservation.status), uint8(HousingManager.ReservationStatus.PENDING));
    }

    function test_ReservationMarksUnavailable() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        // Initially available
        assertTrue(housing.isAvailable(unitId, checkIn, checkOut));

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Now unavailable
        assertFalse(housing.isAvailable(unitId, checkIn, checkOut));
    }

    function test_RevertWhen_DoubleBooking() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        // First booking succeeds
        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Second booking with overlapping dates fails
        vm.prank(guest2);
        vm.expectRevert();
        marketplace.purchase(offerId, params, type(uint256).max);
    }

    function test_NonOverlappingReservationsAllowed() public {
        // First reservation: days 1-4
        uint64 checkIn1 = uint64(block.timestamp + 1 days);
        uint64 checkOut1 = checkIn1 + 3 days;
        bytes memory params1 = abi.encode(checkIn1, checkOut1);

        vm.prank(guest1);
        marketplace.purchase(offerId, params1, type(uint256).max);

        // Second reservation: days 4-7 (starts when first ends)
        uint64 checkIn2 = checkOut1; // No overlap
        uint64 checkOut2 = checkIn2 + 3 days;
        bytes memory params2 = abi.encode(checkIn2, checkOut2);

        vm.prank(guest2);
        uint256 orderId2 = marketplace.purchase(offerId, params2, type(uint256).max);

        // Both reservations should exist
        assertGt(orderId2, 0);
    }

    // ============ Check-in / Check-out Tests ============

    function test_GuestCheckIn() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Fast forward to check-in date
        vm.warp(checkIn);

        vm.prank(guest1);
        vm.expectEmit(true, false, false, false);
        emit CheckedIn(1, uint64(checkIn));
        housing.checkIn(1);

        HousingManager.Reservation memory reservation = housing.getReservation(1);
        assertEq(uint8(reservation.status), uint8(HousingManager.ReservationStatus.CHECKED_IN));
        assertEq(reservation.checkedInAt, checkIn);
    }

    function test_RevertWhen_CheckInTooEarly() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Try to check in immediately (before checkInDate)
        vm.prank(guest1);
        vm.expectRevert();
        housing.checkIn(1);
    }

    function test_RevertWhen_NonGuestTriesToCheckIn() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        vm.warp(checkIn);

        // guest2 tries to check in to guest1's reservation
        vm.prank(guest2);
        vm.expectRevert();
        housing.checkIn(1);
    }

    function test_GuestCheckOut() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        vm.warp(checkIn);
        vm.prank(guest1);
        housing.checkIn(1);

        vm.warp(checkOut);
        vm.prank(guest1);
        vm.expectEmit(true, false, false, false);
        emit CheckedOut(1, uint64(checkOut));
        housing.checkOut(1);

        HousingManager.Reservation memory reservation = housing.getReservation(1);
        assertEq(uint8(reservation.status), uint8(HousingManager.ReservationStatus.CHECKED_OUT));
        assertEq(reservation.checkedOutAt, checkOut);
    }

    function test_RevertWhen_CheckOutBeforeCheckIn() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Try to check out without checking in
        vm.prank(guest1);
        vm.expectRevert();
        housing.checkOut(1);
    }

    // ============ Settlement Tests ============

    function test_SettlementAfterCheckout() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        uint256 orderId = marketplace.purchase(offerId, params, type(uint256).max);

        // Complete stay lifecycle
        vm.warp(checkIn);
        vm.prank(guest1);
        housing.checkIn(1);

        vm.warp(checkOut);
        vm.prank(guest1);
        housing.checkOut(1);

        // Check-out fulfilled the order (SHI-290): no operator action needed
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.FULFILLED));

        // Wait for the claim window after the reservation ends
        vm.warp(block.timestamp + 3 days + 1 seconds);

        // Anyone settles
        uint256 sellerBalanceBefore = usdc.balanceOf(unitOwner);
        vm.prank(guest2);
        marketplace.settleOrder(orderId);

        // Verify seller received payment
        Marketplace.Order memory order = marketplace.getOrder(orderId);
        assertEq(usdc.balanceOf(unitOwner), sellerBalanceBefore);
        assertEq(router.treasuryAccrual(address(usdc)), order.amount);
    }

    // ============ Cancellation Policy Tests ============

    function test_CancellationRefundCalculation_FullRefund() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Cancel 8 days before check-in (>7 days = 100% refund)
        vm.warp(checkIn - 8 days);
        uint256 refundBps = housing.getCancellationRefundBps(1);
        assertEq(refundBps, 10000); // 100%
    }

    function test_CancellationRefundCalculation_HalfRefund() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Cancel 5 days before check-in (3-7 days = 50% refund)
        vm.warp(checkIn - 5 days);
        uint256 refundBps = housing.getCancellationRefundBps(1);
        assertEq(refundBps, 5000); // 50%
    }

    function test_CancellationRefundCalculation_NoRefund() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Cancel 2 days before check-in (<3 days = 0% refund)
        vm.warp(checkIn - 2 days);
        uint256 refundBps = housing.getCancellationRefundBps(1);
        assertEq(refundBps, 0); // 0%
    }

    function test_RevertWhen_DeliveryIsMarkedBeforeTheStayStarts() public {
        uint64 checkIn = uint64(block.timestamp + 30 days);
        vm.prank(guest1);
        uint256 orderId = marketplace.purchase(offerId, abi.encode(checkIn, checkIn + 3 days), type(uint256).max);

        vm.warp(checkIn - 1);
        vm.expectRevert(Marketplace.DeliveryNotStarted.selector);
        marketplace.markOrderDelivered(orderId, 0);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.ESCROWED));

        vm.warp(checkIn);
        marketplace.markOrderDelivered(orderId, 0);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.FULFILLED));
    }

    function test_GuestKeepsCancellationAfterAnEarlyDeliveryAttempt() public {
        uint64 checkIn = uint64(block.timestamp + 30 days);
        vm.prank(guest1);
        uint256 orderId = marketplace.purchase(offerId, abi.encode(checkIn, checkIn + 3 days), type(uint256).max);
        uint256 reservationId = marketplace.getOrder(orderId).resourceId;

        vm.expectRevert(Marketplace.DeliveryNotStarted.selector);
        marketplace.markOrderDelivered(orderId, 0);

        vm.prank(guest1);
        housing.cancelReservation(reservationId);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.CANCELLED));
    }

    // ============ Dispute Integration Tests ============

    function test_DisputeFreesReservationDates() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        uint256 orderId = marketplace.purchase(offerId, params, type(uint256).max);

        // Verify dates occupied
        assertFalse(housing.isAvailable(unitId, checkIn, checkOut));

        // Complete stay and claim
        vm.warp(checkOut);
        vm.prank(unitOwner);
        marketplace.markOrderDelivered(orderId, _courier(unitOwner));

        _toJury(marketplace, guest1, orderId);

        Marketplace.Order memory order = marketplace.getOrder(orderId);

        // Resolve dispute with refund
        vm.prank(owner);
        _rule(disputes, arbitrator, disputes.getClaim(orderId).disputeId, 1);

        // Dates should be freed
        assertTrue(housing.isAvailable(unitId, checkIn, checkOut));
    }

    // ============ Multi-Unit Scenario Tests ============

    function test_MultipleUnitsIndependentAvailability() public {
        // Create second unit
        uint256 unitId2 = housing.createUnit(
            "ipfs://unit2",
            PRICE_PER_NIGHT * 2, // Different price
            4,
            0
        );

        uint256 offerId2 = _listProvider(address(housing), unitId2, PRICE_PER_NIGHT * 2);

        // Book unit 1
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 3 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        marketplace.purchase(offerId, params, type(uint256).max);

        // Unit 1 unavailable
        assertFalse(housing.isAvailable(unitId, checkIn, checkOut));

        // Unit 2 still available
        assertTrue(housing.isAvailable(unitId2, checkIn, checkOut));

        // Book unit 2 for same dates
        vm.prank(guest2);
        uint256 orderId2 = marketplace.purchase(offerId2, params, type(uint256).max);
        assertGt(orderId2, 0);
    }

    // ============ View Function Tests ============

    function test_StakeAndStablecoinSurfaceIsGone() public {
        bytes memory dead;
        bool ok;
        (ok, dead) = address(housing).staticcall(abi.encodeWithSignature("stablecoin()"));
        assertFalse(ok);
        (ok, dead) = address(housing).staticcall(abi.encodeWithSignature("getInvestorStake(uint256,address)", unitId, guest1));
        assertFalse(ok);
        (ok, dead) = address(housing).staticcall(abi.encodeWithSignature("investorStakes(uint256,address)", unitId, guest1));
        assertFalse(ok);
        (ok, dead) = address(housing).call(abi.encodeWithSignature("stakeForUnit(uint256,uint256)", unitId, 1));
        assertFalse(ok);
        (ok, dead) = address(housing).call(abi.encodeWithSignature("unstakeFromUnit(uint256,uint256)", unitId, 1));
        assertFalse(ok);
    }

    function test_UnitIsOwnedByCommunityTreasury() public view {
        address treasury = housing.communityTreasury();
        assertEq(treasury, address(0x7EA5));
        assertEq(housing.balanceOf(treasury, unitId), 1);
        assertEq(housing.totalSupply(unitId), 1);
        (, , address unitOwnerOnChain,,,,,) = housing.units(unitId);
        assertEq(unitOwnerOnChain, treasury);
    }

    function test_CreateUnitRevertsWhileTreasuryUnset() public {
        HousingManager fresh = new HousingManager(address(accessManager), COMMUNITY_ID);
        vm.expectRevert(HousingManager.TreasuryNotSet.selector);
        fresh.createUnit("ipfs://x", 1e6, 2, 0);
    }

    function test_CreateUnitAndSetTreasuryAreRestricted() public {
        vm.prank(guest1);
        vm.expectRevert();
        housing.createUnit("ipfs://x", 1e6, 2, 0);
        vm.prank(guest1);
        vm.expectRevert();
        housing.setCommunityTreasury(guest1);
    }

    function test_CommunityTreasuryIsLockedOnceUnitsExist() public {
        // unitId was created in setUp: the treasury owns its ERC1155, so it cannot be swapped afterwards
        vm.expectRevert(HousingManager.UnitsExist.selector);
        housing.setCommunityTreasury(address(0xBEEF));
        assertEq(housing.communityTreasury(), address(0x7EA5));
    }

    function test_CommunityTreasuryCanBeResetBeforeAnyUnit() public {
        HousingManager fresh = new HousingManager(address(accessManager), COMMUNITY_ID);
        fresh.setCommunityTreasury(address(0x1));
        fresh.setCommunityTreasury(address(0x2));
        assertEq(fresh.communityTreasury(), address(0x2));
    }

    function test_SetCommunityTreasuryRejectsZero() public {
        vm.expectRevert();
        housing.setCommunityTreasury(address(0));
    }

    function test_UpdateUnitIsRestricted() public {
        // the former unit owner can no longer update; only the authority path can
        vm.prank(unitOwner);
        vm.expectRevert();
        housing.updateUnit(unitId, false, 1);

        housing.updateUnit(unitId, false, 7e6); // test contract is the AccessManager admin
        (,,,, uint256 price,, bool active,) = housing.units(unitId);
        assertFalse(active);
        assertEq(price, 7e6);
    }

    function test_ReservationLinksToItsOrder() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 2 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        uint256 expectedOrder = marketplace.nextOrderId();
        vm.recordLogs();
        vm.prank(guest1);
        uint256 orderId = marketplace.purchase(offerId, params, type(uint256).max);
        assertEq(orderId, expectedOrder);

        uint256 resourceId = marketplace.getOrder(orderId).resourceId;
        (, , uint256 reservationOrderId,,,,,,,) = housing.reservations(resourceId);
        assertEq(reservationOrderId, orderId);
        assertEq(housing.orderToReservation(orderId), resourceId);

        // ReservationCreated carries the real order id (topic 3)
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(housing) && logs[i].topics[0] == HousingManager.ReservationCreated.selector) {
                assertEq(uint256(logs[i].topics[3]), orderId);
                found = true;
            }
        }
        assertTrue(found);
    }

    function test_QuoteChargesOccupiedDayBuckets() public {
        // 23:00 on day D to 01:00 on day D+2: raw span is 26h (floor = 1 night) but two day buckets are occupied
        uint64 day = uint64((block.timestamp / 1 days + 10) * 1 days);
        uint64 checkIn = day + 23 hours;
        uint64 checkOut = day + 2 days + 1 hours;
        bytes memory params = abi.encode(checkIn, checkOut);
        assertEq(housing.quote(unitId, params, 0), PRICE_PER_NIGHT * 2);

        vm.prank(guest1);
        uint256 orderId = marketplace.purchase(offerId, params, type(uint256).max);
        assertEq(marketplace.getOrder(orderId).amount, PRICE_PER_NIGHT * 2);
        assertFalse(housing.isAvailable(unitId, day + 1 days, day + 2 days));
    }

    function test_RevertWhen_ReservationExceedsMaxStay() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 91 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        vm.expectRevert();
        marketplace.purchase(offerId, params, type(uint256).max);
    }

    function test_MaxStayBoundaryAllowed() public {
        uint64 checkIn = uint64(block.timestamp + 1 days);
        uint64 checkOut = checkIn + 90 days;
        bytes memory params = abi.encode(checkIn, checkOut);

        vm.prank(guest1);
        uint256 orderId = marketplace.purchase(offerId, params, type(uint256).max);
        assertGt(orderId, 0);
    }
}
