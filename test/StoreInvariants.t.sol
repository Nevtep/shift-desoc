// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";
import {MockStoreAddon} from "test/mocks/MockStoreAddon.sol";

/// @dev Random walk over one counted offer: cash and add-on orders, every closing path, stock edits
contract StoreHandler is CommonBase, StdCheats, StdUtils {
    Marketplace internal immutable store;
    StoreCatalog internal immutable catalog;
    MockStoreAddon internal immutable addon;
    uint256 internal immutable offerId;
    address internal immutable buyer;
    address internal immutable courier;
    uint256 internal immutable courierToken;

    uint256[] internal orderIds;
    /// @dev Units put on sale over time (initial stock + additions - removals)
    uint256 public supplied;

    constructor(
        Marketplace _store,
        MockStoreAddon _addon,
        uint256 _offerId,
        address _buyer,
        address _courier,
        uint256 _courierToken,
        uint256 initialStock
    ) {
        store = _store;
        catalog = StoreCatalog(address(_store.catalog()));
        addon = _addon;
        offerId = _offerId;
        buyer = _buyer;
        courier = _courier;
        courierToken = _courierToken;
        supplied = initialStock;
    }

    function orderCount() external view returns (uint256) {
        return orderIds.length;
    }

    function orderIdAt(uint256 i) external view returns (uint256) {
        return orderIds[i];
    }

    function buy() external {
        vm.prank(buyer);
        try store.purchase(offerId, "", type(uint256).max) returns (uint256 id) {
            orderIds.push(id);
        } catch {}
    }

    function addonBuy() external {
        try addon.order(offerId, buyer, "") returns (uint256 id, uint256) {
            orderIds.push(id);
        } catch {}
    }

    function setAside(uint256 units) external {
        try addon.setAsideStock(offerId, bound(units, 1, 5)) {} catch {}
    }

    function release(uint256 units) external {
        try addon.releaseStock(offerId, bound(units, 1, 5)) {} catch {}
    }

    function toggleAddon(bool active) external {
        vm.prank(store.authority());
        if (active) {
            try catalog.approveAddon(address(addon)) {} catch {}
        } else {
            try catalog.revokeAddon(address(addon)) {} catch {}
        }
    }

    function addStock(uint256 units) external {
        units = bound(units, 1, 5);
        catalog.addStock(offerId, units, 0);
        supplied += units;
    }

    function removeStock(uint256 units) external {
        units = bound(units, 1, 5);
        try catalog.removeStock(offerId, units, 0) {
            supplied -= units;
        } catch {}
    }

    function deliver(uint256 i) external {
        if (orderIds.length == 0) return;
        vm.prank(courier);
        try store.markOrderDelivered(orderIds[i % orderIds.length], courierToken) {} catch {}
    }

    function settle(uint256 i) external {
        if (orderIds.length == 0) return;
        try store.settleOrder(orderIds[i % orderIds.length]) {} catch {}
    }

    function policyRefund(uint256 i) external {
        if (orderIds.length == 0) return;
        vm.prank(buyer);
        try store.claimPolicyRefund(orderIds[i % orderIds.length]) {} catch {}
    }

    function cancel(uint256 i) external {
        if (orderIds.length == 0) return;
        vm.prank(buyer);
        try store.cancelUndeliveredOrder(orderIds[i % orderIds.length]) {} catch {}
    }

    /// @dev Outsiders try to move units behind the Marketplace's back; success would break the accounting
    function intrude(uint256 seed) external {
        address who = seed % 2 == 0 ? address(addon) : courier;
        vm.prank(who);
        try catalog.takeUnit(offerId, seed % 4 < 2 ? address(0) : address(addon)) {} catch {}
        vm.prank(who);
        try catalog.restoreUnit(offerId, address(addon)) {} catch {}
    }

    function wait_(uint256 secondsForward) external {
        skip(bound(secondsForward, 1 hours, 5 days));
    }
}

contract StoreInvariantsTest is StoreFixture {
    StoreHandler internal handler;
    MockStoreAddon internal addon;
    uint256 internal offerId;
    uint256 internal constant INITIAL = 10;

    function setUp() public override {
        super.setUp();
        addon = new MockStoreAddon(store);
        catalog.approveAddon(address(addon));
        offerId = _counted(INITIAL);
        catalog.setRefundPolicy(offerId, 4000, IStoreCatalog.FeePayer.BUYER, 0);
        handler = new StoreHandler(store, addon, offerId, buyer, courier, courierToken, INITIAL);
        // the handler edits stock and toggles the add-on as the authority
        am.grantRole(am.ADMIN_ROLE(), address(handler), 0);
        targetContract(address(handler));
    }

    /// @dev set aside <= stock, and stock + units held by open or sold orders == units supplied
    function invariant_stockAccounting() public view {
        uint256 stock = _stock(offerId);
        assertLe(catalog.totalSetAside(offerId), stock);
        assertEq(catalog.setAside(offerId, address(addon)), catalog.totalSetAside(offerId));

        uint256 taken;
        for (uint256 i = 0; i < handler.orderCount(); i++) {
            Marketplace.OrderStatus s = _status(handler.orderIdAt(i));
            if (s != Marketplace.OrderStatus.REFUNDED && s != Marketplace.OrderStatus.CANCELLED) taken++;
        }
        assertEq(stock + taken, handler.supplied());
    }

    /// @dev the store holds exactly the USDC of the orders still open
    function invariant_escrowConservation() public view {
        uint256 escrowed;
        for (uint256 i = 0; i < handler.orderCount(); i++) {
            Marketplace.Order memory o = store.getOrder(handler.orderIdAt(i));
            if (
                o.status == Marketplace.OrderStatus.ESCROWED || o.status == Marketplace.OrderStatus.FULFILLED
                    || o.status == Marketplace.OrderStatus.DISPUTED
            ) escrowed += o.amount;
        }
        assertEq(usdc.balanceOf(address(store)), escrowed);
        assertEq(usdc.balanceOf(address(catalog)), 0);
    }
}
