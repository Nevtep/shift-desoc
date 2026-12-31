// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StoreFixture} from "test/utils/StoreFixture.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";

contract MarketplaceGuardsTest is StoreFixture {
    HousingManager internal housing;

    function setUp() public override {
        super.setUp();
        housing = new HousingManager(address(am), COMMUNITY_ID);
        housing.setCommunityTreasury(SAFE_TREASURY);
        bytes4[] memory checkout = new bytes4[](1);
        checkout[0] = housing.consume.selector;
        am.setTargetFunctionRole(address(housing), checkout, Roles.HOUSING_MARKETPLACE_CALLER_ROLE);
        am.grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, address(store), 0);
        catalog.setStockProvider(address(housing), true);
    }

    function _housingOffer(uint256 pricePerNight) internal returns (uint256) {
        uint256 unitId = housing.createUnit("ipfs://u", pricePerNight, 2, 0);
        return catalog.createOffer(_params(IStoreCatalog.StockType.PROVIDER, address(housing), unitId, 0), 0);
    }

    function _oneNight() internal view returns (bytes memory) {
        return abi.encode(uint64(block.timestamp + 10 days), uint64(block.timestamp + 11 days));
    }

    function testConstructorRejectsMissingAddresses() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new Marketplace(address(am), address(0), COMMUNITY_ID, address(0), address(params), address(catalog));

        vm.expectRevert(Errors.ZeroAddress.selector);
        new Marketplace(address(am), address(0), COMMUNITY_ID, address(usdc), address(0), address(catalog));

        vm.expectRevert(Errors.ZeroAddress.selector);
        new Marketplace(address(am), address(0), COMMUNITY_ID, address(usdc), address(params), address(0));
    }

    function testInvestorApprovalCannotBeZero() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        store.setInvestorApproval(address(0));
    }

    function testNoCurrencyIsProposedUntilInvestorsCanObject() public {
        address currency = makeAddr("currency");

        vm.expectRevert(Errors.ZeroAddress.selector);
        store.proposeCurrency(currency);
        assertFalse(store.acceptedCurrency(currency));
    }

    function testOrdersWithoutAProviderGetTheDefaultDeliveryPeriod() public {
        Marketplace.Order memory order = store.getOrder(_buy(_service()));

        assertEq(order.deliverBy, block.timestamp + 14 days);
        assertEq(order.resourceId, 0);
        assertEq(order.endsAt, 0);
    }

    function testAFreeQuoteFromAProviderCannotBeBought() public {
        uint256 offerId = _housingOffer(0);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Zero price"));
        store.purchase(offerId, _oneNight(), PRICE);
    }

    function testAProviderCannotRefundMoreThanTheOrderPaid() public {
        uint256 offerId = _housingOffer(PRICE);
        vm.prank(buyer);
        uint256 orderId = store.purchase(offerId, _oneNight(), PRICE);
        uint256 resourceId = store.getOrder(orderId).resourceId;

        vm.prank(address(housing));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "refundBps above 100%"));
        store.cancelFromProduct(resourceId, 10_001);
    }
}
