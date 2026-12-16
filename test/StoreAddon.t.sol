// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";
import {MockStoreAddon} from "test/mocks/MockStoreAddon.sol";

/// @notice The generic add-on plug, exercised through a mock add-on
contract StoreAddonTest is StoreFixture {
    MockStoreAddon internal addon;
    MockStoreAddon internal other;
    address internal timelock = address(0x71E10C);
    uint256 internal offerId;

    function setUp() public override {
        super.setUp();
        am.grantRole(am.ADMIN_ROLE(), timelock, 0);
        addon = new MockStoreAddon(store);
        other = new MockStoreAddon(store);
        catalog.approveAddon(address(addon));
        catalog.approveAddon(address(other));
        offerId = _counted(5);
    }

    function _order() internal returns (uint256 orderId) {
        addon.setAsideStock(offerId, 1);
        (orderId,) = addon.order(offerId, buyer, "");
    }

    // ============ S9: approval is governance only ============

    function testOnlyAuthorityApprovesAndRevokes() public {
        MockStoreAddon fresh = new MockStoreAddon(store);
        vm.startPrank(storeKeeper);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, storeKeeper));
        catalog.approveAddon(address(fresh));
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, storeKeeper));
        catalog.revokeAddon(address(addon));
        vm.stopPrank();

        vm.prank(timelock);
        catalog.approveAddon(address(fresh));
        assertEq(uint8(catalog.addonStatus(address(fresh))), uint8(IStoreCatalog.AddonStatus.ACTIVE));
    }

    function testAWalletCannotBeAnAddon() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Add-on must be a contract"));
        catalog.approveAddon(random);
    }

    function testUnapprovedCallerCannotUseThePlug() public {
        MockStoreAddon fresh = new MockStoreAddon(store);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.AddonNotActive.selector, address(fresh)));
        fresh.setAsideStock(offerId, 1);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.AddonNotActive.selector, address(fresh)));
        fresh.order(offerId, buyer, "");
    }

    // ============ S10: set-aside accounting ============

    function testSetAsideNeverExceedsStockAndCashTakesOnlyTheRest() public {
        addon.setAsideStock(offerId, 3);
        other.setAsideStock(offerId, 1);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OutOfStock.selector, offerId));
        other.setAsideStock(offerId, 2);

        assertEq(_available(offerId), 1);
        _buy(offerId);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OutOfStock.selector, offerId));
        store.purchase(offerId, "", PRICE);

        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OutOfStock.selector, offerId));
        catalog.removeStock(offerId, 1, 0);
    }

    function testAnAddonOnlySellsAndReleasesItsOwn() public {
        addon.setAsideStock(offerId, 2);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OutOfStock.selector, offerId));
        other.order(offerId, buyer, "");
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.InsufficientSetAside.selector, 0, 1));
        other.releaseStock(offerId, 1);

        addon.releaseStock(offerId, 2);
        assertEq(catalog.totalSetAside(offerId), 0);
    }

    function testAddonOrderTakesNoUsdcAndSettlesWithoutRouting() public {
        uint256 balance = usdc.balanceOf(buyer);
        addon.setAsideStock(offerId, 1);
        (uint256 orderId, uint256 listPrice) = addon.order(offerId, buyer, "");

        assertEq(listPrice, PRICE);
        Marketplace.Order memory o = store.getOrder(orderId);
        assertEq(o.amount, 0);
        assertEq(o.addon, address(addon));
        assertEq(o.buyer, buyer);
        assertEq(_stock(offerId), 4);
        assertEq(catalog.setAside(offerId, address(addon)), 0);
        assertEq(usdc.balanceOf(buyer), balance);

        _deliver(orderId);
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        store.settleOrder(orderId);
        assertEq(addon.calls(), 1);
        assertEq(addon.lastOrderId(), orderId);
        assertEq(addon.lastStatus(), uint8(Marketplace.OrderStatus.SETTLED));
        assertEq(addon.lastRefundBps(), 0);
    }

    function testAddonOrderIsRefusedOnUnlimitedOffers() public {
        uint256 service = _service();
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.NotCountedOffer.selector, service));
        addon.order(service, buyer, "");
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.NotCountedOffer.selector, service));
        addon.setAsideStock(service, 1);
    }

    function testRefundNotifiesAndReturnsTheUnitToTheAddon() public {
        uint256 orderId = _order();
        _deliver(orderId);
        vm.prank(buyer);
        store.openOrderDispute(orderId, "ipfs://e");
        _rule(disputes, arbitrator, store.getOrder(orderId).disputeId, 1);

        assertEq(addon.lastStatus(), uint8(Marketplace.OrderStatus.REFUNDED));
        assertEq(addon.lastRefundBps(), 10_000);
        assertEq(catalog.setAside(offerId, address(addon)), 1);
        assertEq(catalog.totalSetAside(offerId), 1);
        assertEq(_stock(offerId), 5);
    }

    function testNonDeliveryCancellationNotifiesTheAddon() public {
        uint256 orderId = _order();
        vm.warp(vm.getBlockTimestamp() + 14 days + 1);
        vm.prank(buyer);
        store.cancelUndeliveredOrder(orderId);
        assertEq(addon.lastStatus(), uint8(Marketplace.OrderStatus.CANCELLED));
        assertEq(addon.lastRefundBps(), 10_000);
    }

    function testCashOrdersNotifyNobody() public {
        uint256 orderId = _buy(offerId);
        _deliver(orderId);
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        store.settleOrder(orderId);
        assertEq(addon.calls(), 0);
    }

    // ============ S11: pause and release ============

    function testStoreManagerPausesImmediatelyButCannotReEnable() public {
        uint256 orderId = _order();
        addon.setAsideStock(offerId, 1);
        vm.prank(storeKeeper);
        catalog.pauseAddon(address(addon), keeperToken);

        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.AddonNotActive.selector, address(addon)));
        addon.setAsideStock(offerId, 1);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.AddonNotActive.selector, address(addon)));
        addon.order(offerId, buyer, "");

        vm.prank(storeKeeper);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, storeKeeper));
        catalog.approveAddon(address(addon));

        // existing orders continue and are still notified
        _deliver(orderId);
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        store.settleOrder(orderId);
        assertEq(addon.calls(), 1);
    }

    function testRandomWalletCannotPauseOrRelease() public {
        vm.startPrank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        catalog.pauseAddon(address(addon), 0);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        catalog.releaseAddonStock(offerId, address(addon), 0);
        vm.stopPrank();
    }

    function testManagerReleasesOnlyPausedOrRevokedAddons() public {
        addon.setAsideStock(offerId, 2);
        vm.startPrank(storeKeeper);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Pause or revoke first"));
        catalog.releaseAddonStock(offerId, address(addon), keeperToken);
        catalog.pauseAddon(address(addon), keeperToken);
        catalog.releaseAddonStock(offerId, address(addon), keeperToken);
        vm.stopPrank();
        assertEq(catalog.totalSetAside(offerId), 0);
        assertEq(_available(offerId), 5);
    }

    function testRefundAfterRevocationReturnsTheUnitToGeneralStock() public {
        uint256 orderId = _order();
        catalog.revokeAddon(address(addon));
        vm.warp(vm.getBlockTimestamp() + 14 days + 1);
        vm.prank(buyer);
        store.cancelUndeliveredOrder(orderId);
        assertEq(_stock(offerId), 5);
        assertEq(catalog.totalSetAside(offerId), 0);
        assertEq(addon.calls(), 1);
    }

    function testMarketplacePauseStopsThePlug() public {
        addon.setAsideStock(offerId, 1);
        store.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        addon.order(offerId, buyer, "");
        catalog.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        addon.setAsideStock(offerId, 1);
    }

    // ============ A broken or hostile callback cannot brick refunds ============

    function _cancelWith(MockStoreAddon.Mode mode) internal returns (uint256 orderId) {
        orderId = _order();
        addon.setMode(mode);
        vm.warp(vm.getBlockTimestamp() + 14 days + 1);
        vm.prank(buyer);
        store.cancelUndeliveredOrder(orderId);
    }

    function testRevertingCallbackDoesNotBlockTheCancellation() public {
        uint256 orderId = _cancelWith(MockStoreAddon.Mode.REVERT);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.CANCELLED));
        assertEq(store.getOrder(orderId).refundedBps, 10_000);
    }

    function testGasBurningCallbackDoesNotBlockTheCancellation() public {
        uint256 orderId = _cancelWith(MockStoreAddon.Mode.BURN_GAS);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.CANCELLED));
    }

    function testStarvingTheCallbackOfGasRevertsInsteadOfSkippingIt() public {
        uint256 orderId = _order();
        vm.warp(vm.getBlockTimestamp() + 14 days + 1);
        for (uint256 gas = 40_000; gas <= 400_000; gas += 5_000) {
            uint256 snapshot = vm.snapshot();
            vm.prank(buyer);
            (bool ok,) =
                address(store).call{gas: gas}(abi.encodeCall(store.cancelUndeliveredOrder, (orderId)));
            if (ok) assertEq(addon.calls(), 1, "closed without notifying a healthy add-on");
            vm.revertTo(snapshot);
        }
    }

    function testCallbackCannotReenterAClosingFunction() public {
        uint256 orderId = _order();
        uint256 second = _order();
        _deliver(second);
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        addon.setReentry(abi.encodeCall(store.settleOrder, (second)));
        _deliver(orderId);
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        store.settleOrder(orderId);

        assertFalse(addon.reentrySucceeded());
        assertEq(uint8(_status(second)), uint8(Marketplace.OrderStatus.FULFILLED));
    }

    function testCallbackMayReleaseTheReturnedUnit() public {
        _cancelWith(MockStoreAddon.Mode.RELEASE);
        assertEq(catalog.totalSetAside(offerId), 0);
        assertEq(_available(offerId), 5);
    }
}
