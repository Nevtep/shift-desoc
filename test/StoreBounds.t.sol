// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";
import {MockStoreAddon} from "test/mocks/MockStoreAddon.sol";

/// @notice Inputs that must not be able to freeze escrow or forge add-on events
contract StoreBoundsTest is StoreFixture {
    uint256 private constant MAX_STOCK = type(uint128).max;

    function testStockIsBoundedSoAClosingOrderCanAlwaysRestoreItsUnit() public {
        bytes memory refused = abi.encodeWithSelector(Errors.InvalidInput.selector, "Stock too large");
        IStoreCatalog.OfferParams memory p =
            _params(IStoreCatalog.StockType.COUNTED, address(0), 0, MAX_STOCK + 1);
        vm.expectRevert(refused);
        catalog.createOffer(p, 0);

        uint256 offerId = _counted(2);
        vm.expectRevert(refused);
        catalog.addStock(offerId, type(uint256).max - 1, 0);
        vm.expectRevert(refused);
        catalog.addStock(offerId, MAX_STOCK - 1, 0);

        // filled to the bound while a unit is out: the cancellation still returns it
        uint256 orderId = _buy(offerId);
        catalog.addStock(offerId, MAX_STOCK - 1, 0);
        vm.warp(vm.getBlockTimestamp() + 14 days + 1);
        vm.prank(buyer);
        store.cancelUndeliveredOrder(orderId);
        assertEq(_stock(offerId), MAX_STOCK + 1);
    }

    function testZeroUnitsCannotBeSetAsideOrReleased() public {
        uint256 offerId = _counted(2);
        bytes memory refused = abi.encodeWithSelector(Errors.InvalidInput.selector, "Zero units");

        vm.prank(random);
        vm.expectRevert(refused);
        catalog.releaseStock(offerId, 0);

        MockStoreAddon addon = new MockStoreAddon(store);
        catalog.approveAddon(address(addon));
        vm.expectRevert(refused);
        addon.setAsideStock(offerId, 0);
        vm.expectRevert(refused);
        addon.releaseStock(offerId, 0);
    }
}
