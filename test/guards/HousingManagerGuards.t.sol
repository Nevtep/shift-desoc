// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @dev The test contract is the AccessManager admin, so it also stands in for the Marketplace
contract HousingManagerGuardsTest is Test {
    uint256 internal constant UNKNOWN = 99;
    uint256 internal constant PRICE = 50e6;
    uint256 internal constant POLICY_BPS = 2_500;
    uint64 internal constant CHECK_IN = 1_000 days;

    HousingManager internal housing;
    address internal guest = makeAddr("guest");
    address internal stranger = makeAddr("stranger");
    uint256 internal unitId;

    function setUp() public {
        vm.warp(CHECK_IN - 30 days);
        housing = new HousingManager(address(new AccessManager(address(this))), 1);
        housing.setCommunityTreasury(makeAddr("treasury"));
        unitId = housing.createUnit("ipfs://u", PRICE, 2, POLICY_BPS);
    }

    function _stay(uint256 nights) internal pure returns (bytes memory) {
        return abi.encode(CHECK_IN, uint64(CHECK_IN + nights * 1 days));
    }

    function _reserve() internal returns (uint256 reservationId) {
        reservationId = housing.consume(unitId, guest, _stay(2), 2 * PRICE, 1);
    }

    function testConstructorRejectsCommunityZero() public {
        address manager = housing.authority();
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community ID cannot be zero"));
        new HousingManager(manager, 0);
    }

    function testUnknownUnitsCannotBeUpdatedQuotedOrReserved() public {
        bytes memory notFound = abi.encodeWithSelector(HousingManager.UnitNotFound.selector, UNKNOWN);

        vm.expectRevert(notFound);
        housing.updateUnit(UNKNOWN, true, PRICE);

        vm.expectRevert(notFound);
        housing.quote(UNKNOWN, _stay(2), 0);

        vm.expectRevert(notFound);
        housing.consume(UNKNOWN, guest, _stay(2), PRICE, 1);
    }

    function testUnknownReservationsCannotBeUsed() public {
        bytes memory notFound = abi.encodeWithSelector(HousingManager.ReservationNotFound.selector, UNKNOWN);

        vm.expectRevert(notFound);
        housing.checkIn(UNKNOWN);

        vm.expectRevert(notFound);
        housing.checkOut(UNKNOWN);

        vm.expectRevert(notFound);
        housing.cancelReservation(UNKNOWN);
    }

    function testAStayWithinOneDayHasNoNightToSell() public {
        vm.expectRevert(abi.encodeWithSelector(HousingManager.MinStayNotMet.selector, 0, 1));
        housing.quote(unitId, abi.encode(CHECK_IN, CHECK_IN + 12 hours), 0);
    }

    function testInactiveUnitsCannotBeReserved() public {
        housing.updateUnit(unitId, false, 0);

        vm.expectRevert(abi.encodeWithSelector(HousingManager.UnitNotActive.selector, unitId));
        housing.consume(unitId, guest, _stay(2), PRICE, 1);
    }

    function testReservationCannotExceedTheMaximumStay() public {
        vm.expectRevert(abi.encodeWithSelector(HousingManager.MaxStayExceeded.selector, 91, 90));
        housing.consume(unitId, guest, _stay(91), PRICE, 1);

        housing.consume(unitId, guest, _stay(90), PRICE, 1);
        assertFalse(housing.isAvailable(unitId, CHECK_IN + 89 days, CHECK_IN + 90 days));
    }

    function testSettlingAnUnknownReservationChangesNothing() public {
        vm.recordLogs();
        housing.onOrderSettled(unitId, UNKNOWN, 2);

        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(uint8(housing.getReservation(UNKNOWN).status), uint8(HousingManager.ReservationStatus.NONE));
    }

    function testGuestCannotCheckInTwice() public {
        uint256 id = _reserve();
        vm.warp(CHECK_IN);
        vm.startPrank(guest);
        housing.checkIn(id);

        vm.expectRevert(
            abi.encodeWithSelector(
                HousingManager.InvalidStatus.selector,
                HousingManager.ReservationStatus.CHECKED_IN,
                HousingManager.ReservationStatus.PENDING
            )
        );
        housing.checkIn(id);
    }

    function testOnlyTheGuestChecksOut() public {
        uint256 id = _reserve();
        vm.warp(CHECK_IN);
        vm.prank(guest);
        housing.checkIn(id);

        vm.prank(stranger);
        vm.expectRevert(HousingManager.OnlyGuest.selector);
        housing.checkOut(id);
    }

    function testTheUnitsOwnCancellationPolicyReplacesTheDefaultTiers() public {
        // 30 days ahead the default tiers would refund everything
        assertEq(housing.getCancellationRefundBps(_reserve()), POLICY_BPS);
    }

    function testThereIsNoCancellationRefundFromTheCheckInDate() public {
        uint256 id = _reserve();

        vm.warp(CHECK_IN - 1);
        assertEq(housing.getCancellationRefundBps(id), POLICY_BPS);
        vm.warp(CHECK_IN);
        assertEq(housing.getCancellationRefundBps(id), 0);
    }
}
