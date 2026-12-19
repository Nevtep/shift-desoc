// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {Roles} from "contracts/libs/Roles.sol";

contract MockCancelParams {
    mapping(bytes32 => uint256) public values;

    function set(bytes32 k, uint256 v) external {
        values[k] = v;
    }

    function getUint256(uint256, bytes32 k) external view returns (uint256) {
        return values[k];
    }
}

contract HousingCancellationTest is StorefrontFixture {
    Marketplace marketplace;
    HousingManager housing;
    CommerceDisputes disputes;
    AccessManager am;
    ERC20Mock usdc;
    MockCancelParams params;
    RevenueRouter router;

    address unitOwner = address(0x10);
    address seller = address(0x30);
    address guest = address(0x20);
    address other = address(0x21);

    uint256 constant COMMUNITY_ID = 1;
    uint256 constant PRICE = 50e6;
    bytes32 constant CUTOFF = keccak256("HOUSING_CANCEL_CUTOFF");
    bytes32 constant LATE_BPS = keccak256("HOUSING_CANCEL_LATE_REFUND_BPS");

    uint256 offerId;
    uint64 checkIn;
    uint64 checkOut;

    event ReservationCancelled(uint256 indexed reservationId, uint256 refundAmount);
    event ReservationRefunded(uint256 indexed reservationId);

    function setUp() public {
        usdc = new ERC20Mock();
        am = new AccessManager(address(this));
        disputes = _newDisputes(address(am), COMMUNITY_ID);
        marketplace = _newStore(address(am), address(disputes), COMMUNITY_ID, address(usdc));
        housing = new HousingManager(address(am), COMMUNITY_ID);
        housing.setCommunityTreasury(address(0x7EA5));
        params = new MockCancelParams();

        bytes4[] memory mAdmin = new bytes4[](1);
        mAdmin[0] = marketplace.setRevenueRouter.selector;
        am.setTargetFunctionRole(address(marketplace), mAdmin, am.ADMIN_ROLE());

        bytes4[] memory hAdmin = new bytes4[](2);
        hAdmin[0] = housing.createUnit.selector;
        hAdmin[1] = housing.setParamController.selector;
        am.setTargetFunctionRole(address(housing), hAdmin, am.ADMIN_ROLE());

        bytes4[] memory hMarket = new bytes4[](2);
        hMarket[0] = housing.consume.selector;
        hMarket[1] = housing.onOrderSettled.selector;
        am.setTargetFunctionRole(address(housing), hMarket, Roles.HOUSING_MARKETPLACE_CALLER_ROLE);
        am.grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, address(marketplace), 0);

        catalog.setCommunityActive(true);
        router = _wireRouter(am, marketplace, address(usdc), COMMUNITY_ID);
        housing.setParamController(address(params));

        uint256 unitId = housing.createUnit("ipfs://u", PRICE, 2, 0);
        offerId = _listProvider(address(housing), unitId, PRICE);

        usdc.mint(guest, 10000e6);
        vm.prank(guest);
        usdc.approve(address(marketplace), type(uint256).max);

        params.set(CUTOFF, 3 days);
        params.set(LATE_BPS, 2500); // 25% after cutoff

        checkIn = uint64(block.timestamp + 10 days);
        checkOut = checkIn + 2 days;
    }

    function _book() internal returns (uint256 reservationId, uint256 orderId, uint256 paid) {
        uint256 before = usdc.balanceOf(guest);
        vm.prank(guest);
        orderId = marketplace.purchase(offerId, abi.encode(checkIn, checkOut), type(uint256).max);
        paid = before - usdc.balanceOf(guest);
        reservationId = marketplace.getOrder(orderId).resourceId;
    }

    function testCancelBeforeCutoffRefundsInFull() public {
        (uint256 rid, uint256 oid, uint256 paid) = _book();
        uint256 balBefore = usdc.balanceOf(guest);

        vm.warp(checkIn - 5 days);
        vm.expectEmit(true, false, false, true);
        emit ReservationCancelled(rid, paid);
        vm.expectEmit(true, false, false, true);
        emit ReservationRefunded(rid);
        vm.prank(guest);
        housing.cancelReservation(rid);

        assertEq(usdc.balanceOf(guest), balBefore + paid);
        assertEq(router.treasuryAccrual(address(usdc)), 0);
        assertEq(uint8(housing.getReservation(rid).status), uint8(HousingManager.ReservationStatus.CANCELLED));
        assertEq(uint8(marketplace.getOrder(oid).status), uint8(Marketplace.OrderStatus.CANCELLED));
        assertTrue(housing.isAvailable(1, checkIn, checkOut));
    }

    function testCancelAfterCutoffRefundsPartialAndPaysSeller() public {
        (uint256 rid,, uint256 paid) = _book();
        uint256 balBefore = usdc.balanceOf(guest);

        vm.warp(checkIn - 2 days);
        vm.prank(guest);
        housing.cancelReservation(rid);

        uint256 refund = (paid * 2500) / 10000;
        assertEq(usdc.balanceOf(guest), balBefore + refund);
        assertEq(router.treasuryAccrual(address(usdc)), paid - refund);
        assertEq(usdc.balanceOf(address(marketplace)), 0);
    }

    function testCancelAfterCutoffWithZeroBpsPaysSellerEverything() public {
        params.set(LATE_BPS, 0);
        (uint256 rid,, uint256 paid) = _book();
        vm.warp(checkIn - 1 days);
        vm.prank(guest);
        housing.cancelReservation(rid);
        assertEq(router.treasuryAccrual(address(usdc)), paid);
    }

    /// @dev SHI-344: a refund above 100% made every cancellation of the unit revert, with no way to correct it
    function testCreateUnitRejectsARefundAboveOneHundredPercent() public {
        uint256 nextId = housing.nextUnitId();
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cancellation refund above 100%"));
        housing.createUnit("ipfs://over", PRICE, 2, 10_001);
        assertEq(housing.nextUnitId(), nextId);
    }

    function testUnitWithAOneHundredPercentRefundCanBeCancelled() public {
        params.set(CUTOFF, 0); // the unit's own policy applies
        uint256 unitId = housing.createUnit("ipfs://full", PRICE, 2, 10_000);
        offerId = _listProvider(address(housing), unitId, PRICE);
        (uint256 rid,, uint256 paid) = _book();
        uint256 balBefore = usdc.balanceOf(guest);

        vm.warp(checkIn - 1 hours); // the default tiers would refund nothing
        vm.prank(guest);
        housing.cancelReservation(rid);
        assertEq(usdc.balanceOf(guest), balBefore + paid);
    }

    function testCancelAtOrAfterCheckInReverts() public {
        (uint256 rid,,) = _book();
        vm.warp(checkIn);
        vm.prank(guest);
        vm.expectRevert();
        housing.cancelReservation(rid);
    }

    function testCancelAfterCheckInStatusReverts() public {
        (uint256 rid,,) = _book();
        vm.warp(checkIn);
        vm.prank(guest);
        housing.checkIn(rid);
        vm.prank(guest);
        vm.expectRevert();
        housing.cancelReservation(rid);
    }

    function testOnlyGuestCanCancel() public {
        (uint256 rid,,) = _book();
        vm.prank(other);
        vm.expectRevert(HousingManager.OnlyGuest.selector);
        housing.cancelReservation(rid);
        vm.prank(unitOwner);
        vm.expectRevert(HousingManager.OnlyGuest.selector);
        housing.cancelReservation(rid);
    }

    function testDoubleCancelReverts() public {
        (uint256 rid,,) = _book();
        vm.prank(guest);
        housing.cancelReservation(rid);
        vm.prank(guest);
        vm.expectRevert();
        housing.cancelReservation(rid);
    }

    function testSettleStaysHostOnlyAndRejectsCancelledOrder() public {
        (uint256 rid, uint256 oid,) = _book();
        vm.prank(guest);
        housing.cancelReservation(rid);

        vm.prank(unitOwner);
        vm.expectRevert();
        marketplace.settleOrder(oid);
        vm.prank(guest);
        vm.expectRevert();
        marketplace.settleOrder(oid);
    }

    function testCancelFromProductOnlyCallableByProductModule() public {
        (uint256 rid,,) = _book();
        vm.prank(guest);
        vm.expectRevert();
        marketplace.cancelFromProduct(rid, 10000);
    }

    function testSetParamControllerRestricted() public {
        vm.prank(other);
        vm.expectRevert();
        housing.setParamController(address(params));
    }

    function testRefundBpsUsesCommunityPolicy() public {
        (uint256 rid,,) = _book();
        vm.warp(checkIn - 4 days);
        assertEq(housing.getCancellationRefundBps(rid), 10000);
        vm.warp(checkIn - 2 days);
        assertEq(housing.getCancellationRefundBps(rid), 2500);
    }

    function testWithoutCommunityPolicyDefaultTiersApply() public {
        params.set(CUTOFF, 0);
        (uint256 rid,, uint256 paid) = _book();
        uint256 balBefore = usdc.balanceOf(guest);
        vm.warp(checkIn - 5 days); // default tier: 3-7 days = 50%
        vm.prank(guest);
        housing.cancelReservation(rid);
        assertEq(usdc.balanceOf(guest), balBefore + paid / 2);
    }
}
