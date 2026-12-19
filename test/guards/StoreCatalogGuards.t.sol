// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StoreFixture} from "test/utils/StoreFixture.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract StoreCatalogGuardsTest is StoreFixture {
    function testStockProviderCannotBeZero() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        catalog.setStockProvider(address(0), true);
    }

    function testAnInactiveCommunityCannotCreateOffers() public {
        catalog.setCommunityActive(false);

        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.CommunityNotActive.selector, COMMUNITY_ID));
        _service();
    }

    function testInactiveOffersCannotBeBought() public {
        uint256 offerId = _service();
        catalog.updateOffer(offerId, false, 0, 0);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OfferNotActive.selector, offerId));
        store.purchase(offerId, "", PRICE);
    }

    function testUnknownOffersCannotBeEditedOrBought() public {
        uint256 unknown = 99;
        bytes memory notFound = abi.encodeWithSelector(StoreCatalog.OfferNotFound.selector, unknown);

        vm.expectRevert(notFound);
        catalog.updateOffer(unknown, true, PRICE, 0);

        vm.expectRevert(notFound);
        catalog.addStock(unknown, 1, 0);

        vm.expectRevert(notFound);
        catalog.removeStock(unknown, 1, 0);

        vm.prank(buyer);
        vm.expectRevert(notFound);
        store.purchase(unknown, "", PRICE);
    }
}
