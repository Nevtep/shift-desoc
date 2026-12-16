// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";

/// @notice SHI-284: circuit breaker on Marketplace, CommerceDisputes, HousingManager and RevenueRouter
contract PauseCommerceTest is StorefrontFixture {
    AccessManager am;
    Marketplace marketplace;
    CommerceDisputes disputes;
    HousingManager housing;
    RevenueRouter router;
    MockArbitrator arb;
    ERC20Mock token;

    address operator = address(0x0A0A);
    address stranger = address(0xBAD);
    address payable buyer = payable(address(0xB0B));
    uint256 constant PRICE = 100e6;
    uint256 genericOffer;
    uint256 housingOffer;
    uint64 checkIn;
    uint64 checkOut;

    function setUp() public {
        token = new ERC20Mock();
        am = new AccessManager(address(this));
        disputes = new CommerceDisputes(address(am), 1);
        marketplace = _newStore(address(am), address(disputes), 1, address(token));
        housing = new HousingManager(address(am), 1);
        housing.setCommunityTreasury(address(0x7EA5));
        router = _wireRouter(am, marketplace, address(token), 1);
        catalog.setCommunityActive(true);

        bytes4[] memory hMarket = new bytes4[](2);
        hMarket[0] = housing.consume.selector;
        hMarket[1] = housing.onOrderSettled.selector;
        am.setTargetFunctionRole(address(housing), hMarket, Roles.HOUSING_MARKETPLACE_CALLER_ROLE);
        am.grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, address(marketplace), 0);

        bytes4[] memory sel = new bytes4[](1);
        sel[0] = disputes.openDispute.selector;
        am.setTargetFunctionRole(address(disputes), sel, Roles.COMMERCE_DISPUTES_CALLER_ROLE);
        am.grantRole(Roles.COMMERCE_DISPUTES_CALLER_ROLE, address(marketplace), 0);
        disputes.setDisputeReceiver(address(marketplace));
        arb = _wireArbitrator(disputes);

        genericOffer =
            _list(PRICE, 0);
        uint256 unitId = housing.createUnit("ipfs://u", PRICE, 2, 0);
        housingOffer =
            _listProvider(address(housing), unitId, PRICE);

        token.mint(buyer, 10_000e6);
        vm.prank(buyer);
        token.approve(address(marketplace), type(uint256).max);
        vm.deal(buyer, 10 ether);
        checkIn = uint64(block.timestamp + 10 days);
        checkOut = checkIn + 2 days;
    }

    function _fulfilledOrder() internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = marketplace.purchase(genericOffer, "", type(uint256).max);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
    }

    // ---- authority (S5, S10-a)

    function testPauseAndUnpauseAreRestrictedOnEveryModule() public {
        address[5] memory mods =
            [address(marketplace), address(disputes), address(housing), address(router), address(catalog)];
        for (uint256 i; i < mods.length; i++) {
            vm.prank(stranger);
            vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger));
            Marketplace(mods[i]).pause();

            vm.expectEmit(false, false, false, true, mods[i]);
            emit Pausable.Paused(address(this));
            Marketplace(mods[i]).pause();
            assertTrue(Marketplace(mods[i]).paused());

            vm.prank(stranger);
            vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger));
            Marketplace(mods[i]).unpause();
            Marketplace(mods[i]).unpause();
            assertFalse(Marketplace(mods[i]).paused());
        }
    }

    // ---- Marketplace (S4, S6, S10-b/c)

    function testMarketplacePausedBlocksFundEntryPointsAndKeepsDisputeOpening() public {
        uint256 orderId = _fulfilledOrder();
        catalog.setRefundPolicy(genericOffer, 5000, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 policyOrder = _fulfilledOrder(); // snapshot has 50%

        marketplace.pause();
        vm.startPrank(buyer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        marketplace.purchase(genericOffer, "", type(uint256).max);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        marketplace.claimPolicyRefund(policyOrder);
        vm.stopPrank();
        catalog.pause(); // the catalog has its own breaker for new offers
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _list(PRICE, 0);
        catalog.unpause();
        vm.warp(block.timestamp + 3 days + 1);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        marketplace.settleOrder(orderId);

        // the buyer's right to dispute stays open (the window is not extended by the pause)
        vm.warp(block.timestamp - 3 days);
        vm.prank(buyer);
        marketplace.openOrderDispute(orderId, "ipfs://e");

        marketplace.unpause();
        vm.prank(buyer);
        marketplace.purchase(genericOffer, "", type(uint256).max);
    }

    function testPausedMarketplaceBlocksRulingCallbackAtomically() public {
        uint256 orderId = _fulfilledOrder();
        vm.prank(buyer);
        marketplace.openOrderDispute(orderId, "ipfs://e");
        marketplace.pause();

        vm.expectRevert(Pausable.EnforcedPause.selector);
        arb.giveRuling(1, 1); // arbitrator ruling reaches the paused Marketplace
        vm.warp(block.timestamp + 31 days);
        uint256 disputeId = marketplace.getOrder(orderId).disputeId;
        vm.expectRevert(Pausable.EnforcedPause.selector);
        disputes.finalizeDispute(disputeId, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.DISPUTED));
    }

    // ---- CommerceDisputes

    function testDisputesPausedBlocksReleasesAndKeepsOpeningAndEvidence() public {
        uint256 orderId = _fulfilledOrder();
        disputes.pause();

        vm.prank(buyer);
        marketplace.openOrderDispute(orderId, "ipfs://e"); // exempt: protects the buyer's window
        uint256 disputeId = marketplace.getOrder(orderId).disputeId;
        vm.prank(buyer);
        disputes.submitEvidence(disputeId, "ipfs://more");

        vm.expectRevert(Pausable.EnforcedPause.selector);
        disputes.finalizeDispute(disputeId, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        disputes.cancelDispute(disputeId);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        arb.giveRuling(1, 1);

        disputes.unpause();
        vm.warp(block.timestamp + 31 days);
        disputes.finalizeDispute(disputeId, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.REFUNDED));
    }

    // ---- HousingManager

    function testHousingPausedBlocksReservationsAndCancellationButNotCheckIn() public {
        vm.prank(buyer);
        uint256 orderId = marketplace.purchase(housingOffer, abi.encode(checkIn, checkOut), type(uint256).max);
        uint256 rid = marketplace.getOrder(orderId).resourceId;

        housing.pause();
        vm.prank(buyer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        marketplace.purchase(housingOffer, abi.encode(checkIn + 5 days, checkOut + 5 days), type(uint256).max);
        vm.prank(buyer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        housing.cancelReservation(rid);

        housing.unpause();
        vm.prank(buyer);
        housing.cancelReservation(rid);
        assertEq(uint8(housing.getReservation(rid).status), uint8(HousingManager.ReservationStatus.CANCELLED));
    }

    // ---- RevenueRouter

    function testRouterPausedBlocksRoutingAndPayoutsAtomically() public {
        vm.prank(buyer);
        uint256 orderId = marketplace.purchase(genericOffer, "", type(uint256).max);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
        vm.warp(block.timestamp + 3 days + 1);

        router.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        marketplace.settleOrder(orderId); // routing reverts, the whole settle reverts, escrow is untouched
        assertEq(token.balanceOf(address(marketplace)), PRICE);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.FULFILLED));

        vm.expectRevert(Pausable.EnforcedPause.selector);
        router.withdrawTreasury(address(token), 1, address(this));
        vm.expectRevert(Pausable.EnforcedPause.selector);
        router.claimPosition(1, address(token), address(this));
        vm.expectRevert(Pausable.EnforcedPause.selector);
        router.claimInvestment(1, address(token), address(this));

        router.unpause();
        marketplace.settleOrder(orderId);
        assertEq(router.treasuryAccrual(address(token)), PRICE);
    }
}
