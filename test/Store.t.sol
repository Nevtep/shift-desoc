// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";

/// @notice USDC-only community store: stock, store manager by position, delivery by position, non-delivery cancel
contract StoreTest is StoreFixture {
    // ============ S3: stock ============

    function testEveryOrderTakesAUnitAndSoldOutRefuses() public {
        uint256 id = _counted(1);
        _buy(id);
        assertEq(_stock(id), 0);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OutOfStock.selector, id));
        store.purchase(id, "", PRICE);
    }

    function testServiceOfferIsUnlimited() public {
        uint256 id = _service();
        _buy(id);
        _buy(id);
        assertEq(_stock(id), 0);
        assertEq(_stock(id), 0);
    }


    function testSettlementKeepsTheUnitSold() public {
        uint256 id = _counted(2);
        uint256 orderId = _buy(id);
        _deliver(orderId);
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        store.settleOrder(orderId);
        assertEq(_stock(id), 1);
        assertEq(router.treasuryAccrual(address(usdc)), PRICE);
        assertEq(usdc.balanceOf(address(store)), 0);
    }

    function testDisputeRefundRestoresStockAndPaysTheBuyer() public {
        uint256 id = _counted(1);
        uint256 balance = usdc.balanceOf(buyer);
        uint256 orderId = _buy(id);
        _deliver(orderId);
        _toJury(store, buyer, orderId);
        _rule(disputes, arbitrator, disputes.getClaim(orderId).disputeId, 1);

        assertEq(_stock(id), 1);
        assertEq(usdc.balanceOf(buyer), balance);
        assertEq(store.getOrder(orderId).refundedBps, 10_000);
    }


    function testStockIsAdjustedByDeltaAndOnlyOnCountedOffers() public {
        uint256 id = _counted(1);
        catalog.addStock(id, 4, 0);
        catalog.removeStock(id, 2, 0);
        assertEq(_stock(id), 3);

        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OutOfStock.selector, id));
        catalog.removeStock(id, 4, 0);

        uint256 service = _service();
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.NotCountedOffer.selector, service));
        catalog.addStock(service, 1, 0);
    }

    function testCreateOfferValidatesStockShapeAndDeliveryRole() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unlimited offers carry no stock"));
        catalog.createOffer(_params(IStoreCatalog.StockType.UNLIMITED, address(0), 0, 1), 0);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Provider only for provider offers"));
        catalog.createOffer(_params(IStoreCatalog.StockType.COUNTED, address(0xCAFE), 0, 1), 0);

        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.ProviderNotApproved.selector, address(0xCAFE)));
        catalog.createOffer(_params(IStoreCatalog.StockType.PROVIDER, address(0xCAFE), 0, 0), 0);

        IStoreCatalog.OfferParams memory p = _params(IStoreCatalog.StockType.COUNTED, address(0), 0, 1);
        p.deliveryRole = bytes32(0);
        uint256 orderId = _buy(catalog.createOffer(p, 0));
        // no delivery position: no position token delivers it, the AccessManager fallback does
        vm.prank(courier);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, courier));
        store.markOrderDelivered(orderId, courierToken);
        store.markOrderDelivered(orderId, 0);
        assertEq(store.getOrder(orderId).deliveredBy, address(this));
    }

    function testPurchaseRefusesAPriceAboveTheBuyerLimit() public {
        uint256 id = _counted(1);
        catalog.updateOffer(id, true, PRICE + 1, 0);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.PriceAboveMax.selector, PRICE + 1, PRICE));
        store.purchase(id, "", PRICE);
    }

    // ============ S5: store manager by position ============

    function testPositionHolderManagesOffers() public {
        vm.startPrank(storeKeeper);
        uint256 id =
            catalog.createOffer(_params(IStoreCatalog.StockType.COUNTED, address(0), 0, 1), keeperToken);
        catalog.updateOffer(id, true, 2 * PRICE, keeperToken);
        catalog.addStock(id, 2, keeperToken);
        catalog.removeStock(id, 1, keeperToken);
        vm.stopPrank();

        assertEq(catalog.getOffer(id).basePrice, 2 * PRICE);
        assertEq(_stock(id), 2);
    }

    function testOnlyAValidManagerPositionPasses() public {
        uint256 id = _counted(1);
        // no token, someone else's token, wrong position type
        _expectUnauthorized(random, 0, id);
        _expectUnauthorized(random, keeperToken, id);
        _expectUnauthorized(courier, courierToken, id);
        // ROLE record of the same type is not a position
        uint256 roleToken = sbt.mintRoleFromPosition(random, MANAGER_ROLE, 1, 1, 1, 1, "");
        _expectUnauthorized(random, roleToken, id);
        // ended position
        sbt.closePositionToken(keeperToken, 1);
        _expectUnauthorized(storeKeeper, keeperToken, id);
    }

    function _expectUnauthorized(address who, uint256 token, uint256 offerId) internal {
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, who));
        catalog.addStock(offerId, 1, token);
    }

    function testEmergencyClosureStopsPositionHoldersToo() public {
        uint256 id = _counted(1);
        am.setTargetClosed(address(catalog), true);
        _expectUnauthorized(storeKeeper, keeperToken, id);
    }


    function testOnlyAuthorityDesignatesRolesAndProviders() public {
        vm.startPrank(storeKeeper);
        bytes4[] memory selectors = _storeManagerSelectors();
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, storeKeeper));
        permissions.setRequirements(address(catalog), selectors, ISBTPermissions.RequirementKind.POSITION, DELIVERY_ROLE);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, storeKeeper));
        catalog.setStockProvider(address(this), true);
        vm.stopPrank();
    }

    // ============ S6: delivery by position ============

    function testAnyHolderOfTheDeliveryPositionDeliversAndIsTheDisputeRespondent() public {
        uint256 id = _service();
        uint256 orderId = _buy(id);
        address second = address(0xC1);
        uint256 secondToken = sbt.mintPosition(second, DELIVERY_ROLE, 1, "");

        vm.prank(second);
        store.markOrderDelivered(orderId, secondToken);
        assertEq(store.getOrder(orderId).deliveredBy, second);

        _toJury(store, buyer, orderId);
        uint256 disputeId = disputes.getClaim(orderId).disputeId;
        (,,,, address respondent,,,,,,,,) = disputes.disputes(disputeId);
        assertEq(respondent, second);
    }

    function testDeliveryNeedsThePositionOfTheOffer() public {
        uint256 orderId = _buy(_service());
        _expectCannotDeliver(storeKeeper, keeperToken, orderId);
        _expectCannotDeliver(random, 0, orderId);

        sbt.closePositionToken(courierToken, 1);
        _expectCannotDeliver(courier, courierToken, orderId);
    }

    function testAuthorityAlwaysDeliversEvenWithPositionsConfigured() public {
        uint256 orderId = _buy(_service());
        store.markOrderDelivered(orderId, 0);
        assertEq(store.getOrder(orderId).deliveredBy, address(this));
    }

    function testEmergencyClosureStopsDeliveryByPosition() public {
        uint256 orderId = _buy(_service());
        am.setTargetClosed(address(store), true);
        _expectCannotDeliver(courier, courierToken, orderId);
    }

    function _expectCannotDeliver(address who, uint256 token, uint256 orderId) internal {
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, who));
        store.markOrderDelivered(orderId, token);
    }

    // ============ S7: non-delivery cancellation ============

    function testBuyerRecoversEverythingAfterTheDefaultPeriod() public {
        uint256 id = _counted(1);
        uint256 balance = usdc.balanceOf(buyer);
        uint256 orderId = _buy(id);
        assertEq(store.getOrder(orderId).deliverBy, block.timestamp + 14 days);

        vm.warp(vm.getBlockTimestamp() + 14 days);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.DeliveryPeriodActive.selector);
        store.cancelUndeliveredOrder(orderId);

        vm.warp(vm.getBlockTimestamp() + 1);
        vm.prank(buyer);
        store.cancelUndeliveredOrder(orderId);
        assertEq(usdc.balanceOf(buyer), balance);
        assertEq(_stock(id), 1);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.CANCELLED));
    }

    function testAnyoneCanRefundAnUndeliveredOrderToItsBuyer() public {
        uint256 id = _counted(1);
        uint256 balance = usdc.balanceOf(buyer);
        uint256 orderId = _buy(id);
        uint256 price = store.getOrder(orderId).amount;

        vm.warp(vm.getBlockTimestamp() + 14 days);
        vm.prank(random);
        vm.expectRevert(Marketplace.DeliveryPeriodActive.selector);
        store.cancelUndeliveredOrder(orderId);

        vm.warp(vm.getBlockTimestamp() + 1);
        uint256 callerBalance = usdc.balanceOf(random);
        vm.expectEmit(true, false, false, true, address(store));
        emit Marketplace.OrderCancelled(orderId, price, 0);
        vm.prank(random);
        store.cancelUndeliveredOrder(orderId);

        assertEq(usdc.balanceOf(buyer), balance);
        assertEq(usdc.balanceOf(random), callerBalance);
        assertEq(_stock(id), 1);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.CANCELLED));

        vm.prank(random);
        vm.expectRevert(
            abi.encodeWithSelector(
                Marketplace.InvalidStatus.selector,
                Marketplace.OrderStatus.CANCELLED,
                Marketplace.OrderStatus.ESCROWED
            )
        );
        store.cancelUndeliveredOrder(orderId);
    }

    function testALateDeliveryMarkCannotTakeTheRightToCancel() public {
        uint256 orderId = _buy(_service());
        vm.warp(vm.getBlockTimestamp() + 14 days + 1);
        vm.prank(courier);
        vm.expectRevert(Marketplace.DeliveryPeriodExpired.selector);
        store.markOrderDelivered(orderId, courierToken);
    }

    function testDeliveredOrderCannotBeCancelled() public {
        uint256 orderId = _buy(_service());
        _deliver(orderId);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(
                Marketplace.InvalidStatus.selector,
                Marketplace.OrderStatus.FULFILLED,
                Marketplace.OrderStatus.ESCROWED
            )
        );
        store.cancelUndeliveredOrder(orderId);
    }

    function testCommunityPeriodIsCapturedPerOrder() public {
        uint256 id = _service();
        params.setUint256(COMMUNITY_ID, keccak256("STORE_DELIVERY_PERIOD"), 2 days);
        uint256 orderId = _buy(id);
        params.setUint256(COMMUNITY_ID, keccak256("STORE_DELIVERY_PERIOD"), 90 days);
        assertEq(store.getOrder(orderId).deliverBy, block.timestamp + 2 days);
    }

    function testParamControllerBoundsTheDeliveryPeriod() public {
        ParamController real = new ParamController(address(this));
        real.setCommunityRegistry(address(new AdminRegistryStub(address(this))));
        bytes32 key = keccak256("STORE_DELIVERY_PERIOD");
        assertEq(key, real.STORE_DELIVERY_PERIOD());

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Delivery period out of range"));
        real.setUint256(COMMUNITY_ID, key, 1 days - 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Delivery period out of range"));
        real.setUint256(COMMUNITY_ID, key, 90 days + 1);
        real.setUint256(COMMUNITY_ID, key, 1 days);
        real.setUint256(COMMUNITY_ID, key, 90 days);
        real.setUint256(COMMUNITY_ID, key, 0); // back to the default
    }

    // ============ S4: stock provider ============

    function _housingOffer() internal returns (HousingManager housing, uint256 offerId) {
        housing = new HousingManager(address(am), COMMUNITY_ID);
        housing.setCommunityTreasury(SAFE_TREASURY);
        bytes4[] memory sel = new bytes4[](2);
        sel[0] = housing.consume.selector;
        sel[1] = housing.onOrderSettled.selector;
        am.setTargetFunctionRole(address(housing), sel, Roles.HOUSING_MARKETPLACE_CALLER_ROLE);
        am.grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, address(store), 0);
        uint256 unitId = housing.createUnit("ipfs://unit", PRICE, 2, 0);
        catalog.setStockProvider(address(housing), true);
        offerId = catalog.createOffer(_params(IStoreCatalog.StockType.PROVIDER, address(housing), unitId, 0), 0);
    }

    /// Provider quotes are in the investment currency, so provider offers cannot pick another one
    function testProviderOffersUseTheInvestmentCurrency() public {
        (HousingManager housing,) = _housingOffer();
        IStoreCatalog.OfferParams memory p = _params(IStoreCatalog.StockType.PROVIDER, address(housing), 1, 0);
        p.currency = address(0xE0);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Provider offers use the investment currency"));
        catalog.createOffer(p, 0);
    }

    function testProviderOffersKeepTheirOwnCancellation() public {
        (, uint256 offerId) = _housingOffer();
        uint64 checkIn = uint64(block.timestamp + 60 days);
        vm.prank(buyer);
        uint256 orderId = store.purchase(offerId, abi.encode(checkIn, checkIn + 1 days), PRICE);
        assertEq(store.getOrder(orderId).deliverBy, 0);

        vm.warp(vm.getBlockTimestamp() + 30 days);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.NotCancellable.selector);
        store.cancelUndeliveredOrder(orderId);
        vm.prank(makeAddr("anyone"));
        vm.expectRevert(Marketplace.NotCancellable.selector);
        store.cancelUndeliveredOrder(orderId);
    }

    function testCheckOutDisputeHasTheCommunityAsRespondent() public {
        (HousingManager housing, uint256 offerId) = _housingOffer();
        uint64 checkIn = uint64(block.timestamp + 1 days);
        vm.prank(buyer);
        uint256 orderId = store.purchase(offerId, abi.encode(checkIn, checkIn + 1 days), PRICE);

        vm.warp(checkIn);
        vm.startPrank(buyer);
        housing.checkIn(1);
        housing.checkOut(1);
        vm.stopPrank();
        _toJury(store, buyer, orderId);

        (,,,, address respondent,,,,,,,,) = disputes.disputes(disputes.getClaim(orderId).disputeId);
        assertEq(respondent, router.communityTreasuries());
    }

    function testRevokedProviderStopsNewOrders() public {
        (HousingManager housing, uint256 offerId) = _housingOffer();
        catalog.setStockProvider(address(housing), false);
        uint64 checkIn = uint64(block.timestamp + 1 days);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.ProviderNotApproved.selector, address(housing)));
        store.purchase(offerId, abi.encode(checkIn, checkIn + 1 days), PRICE);
    }
}

/// @dev Just enough registry for the ParamController bootstrap path (no timelock yet)
contract AdminRegistryStub {
    address internal immutable admin;

    constructor(address _admin) {
        admin = _admin;
    }

    function getTimelock(uint256) external pure returns (address) {
        return address(0);
    }

    function communityAdmins(uint256, address account) external view returns (bool) {
        return account == admin;
    }
}
