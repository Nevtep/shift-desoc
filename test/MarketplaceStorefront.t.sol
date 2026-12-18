// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice The community store: one payment token, fail-closed routing, 100% of sales through the RevenueRouter
contract MarketplaceStorefrontTest is StoreFixture {
    function testOfferStoresProjectAndCurrency() public {
        IStoreCatalog.OfferParams memory p = _params(IStoreCatalog.StockType.UNLIMITED, address(0), 0, 0);
        p.projectId = 7;
        p.currency = address(0xC0FFEE);
        uint256 id = catalog.createOffer(p, 0);
        IStoreCatalog.Offer memory o = catalog.getOffer(id);
        assertEq(o.projectId, 7);
        assertEq(o.currency, address(0xC0FFEE));
        assertEq(o.basePrice, PRICE);
    }

    function testPurchaseRequiresActiveCommunity() public {
        uint256 id = _service();
        catalog.setCommunityActive(false);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.CommunityNotActive.selector, COMMUNITY_ID));
        store.purchase(id, "", PRICE);
    }

    function testPurchaseFailsClosedWhenRoutingUnavailable() public {
        uint256 id = _service();
        router.setSupportedToken(address(usdc), false);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.RoutingUnavailable.selector);
        store.purchase(id, "", PRICE);

        // The router can never be cleared
        vm.expectRevert(Errors.ZeroAddress.selector);
        store.setRevenueRouter(address(0));
    }

    function testSettleSendsEverythingToTheRouter() public {
        uint256 orderId = _buy(_service());
        assertEq(store.getOrder(orderId).amount, PRICE);
        _deliver(orderId);
        vm.warp(block.timestamp + 3 days + 1);
        store.settleOrder(orderId);
        assertEq(usdc.balanceOf(courier), 0);
        assertEq(usdc.balanceOf(address(store)), 0);
        assertEq(router.treasuryAccrual(address(usdc)), PRICE);
    }
}
