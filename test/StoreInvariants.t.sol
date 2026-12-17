// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";
import {MockStoreAddon} from "test/mocks/MockStoreAddon.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";

/// @dev Random walk over one counted offer: cash and add-on orders, two add-ons, every closing path including
///      disputes and rulings, pauses, approvals, manager releases and stock edits. The handler is an admin.
contract StoreHandler is CommonBase, StdCheats, StdUtils {
    Marketplace internal immutable store;
    StoreCatalog internal immutable catalog;
    CommerceDisputes internal immutable disputes;
    MockArbitrator internal immutable arbitrator;
    uint256 internal immutable offerId;
    address internal immutable buyer;
    address internal immutable courier;
    uint256 internal immutable courierToken;
    address internal immutable keeper;
    uint256 internal immutable keeperToken;

    MockStoreAddon[2] internal addons;
    uint256[] internal orderIds;
    /// @dev Units put on sale over time (initial stock + additions - removals)
    uint256 public supplied;

    constructor(
        Marketplace _store,
        CommerceDisputes _disputes,
        MockArbitrator _arbitrator,
        MockStoreAddon[2] memory _addons,
        uint256 _offerId,
        address[3] memory actors, // buyer, courier, keeper
        uint256[2] memory tokens, // courier, keeper
        uint256 initialStock
    ) {
        store = _store;
        catalog = StoreCatalog(address(_store.catalog()));
        disputes = _disputes;
        arbitrator = _arbitrator;
        addons = _addons;
        offerId = _offerId;
        (buyer, courier, keeper) = (actors[0], actors[1], actors[2]);
        (courierToken, keeperToken) = (tokens[0], tokens[1]);
        supplied = initialStock;
    }

    function orderCount() external view returns (uint256) {
        return orderIds.length;
    }

    function orderIdAt(uint256 i) external view returns (uint256) {
        return orderIds[i];
    }

    function _pick(uint256 i) internal view returns (uint256) {
        return orderIds.length == 0 ? 0 : orderIds[i % orderIds.length];
    }

    function buy() external {
        vm.prank(buyer);
        try store.purchase(offerId, "", type(uint256).max) returns (uint256 id) {
            orderIds.push(id);
        } catch {}
    }

    function addonBuy(uint8 k) external {
        try addons[k % 2].order(offerId, buyer, "") returns (uint256 id, uint256) {
            orderIds.push(id);
        } catch {}
    }

    function setAside(uint8 k, uint256 units) external {
        try addons[k % 2].setAsideStock(offerId, bound(units, 1, 5)) {} catch {}
    }

    function release(uint8 k, uint256 units) external {
        try addons[k % 2].releaseStock(offerId, bound(units, 1, 5)) {} catch {}
    }

    function toggleAddon(uint8 k, bool active) public {
        if (active) {
            try catalog.approveAddon(address(addons[k % 2])) {} catch {}
        } else {
            try catalog.revokeAddon(address(addons[k % 2])) {} catch {}
        }
    }

    function pauseAddon(uint8 k) external {
        vm.prank(keeper);
        try catalog.pauseAddon(address(addons[k % 2]), keeperToken) {} catch {}
    }

    function managerRelease(uint8 k) external {
        vm.prank(keeper);
        try catalog.releaseAddonStock(offerId, address(addons[k % 2]), keeperToken) {} catch {}
    }

    function callbackMode(uint8 k, uint8 m) external {
        MockStoreAddon.Mode[3] memory modes =
            [MockStoreAddon.Mode.OK, MockStoreAddon.Mode.REVERT, MockStoreAddon.Mode.RELEASE];
        addons[k % 2].setMode(modes[m % 3]);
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
        vm.prank(courier);
        try store.markOrderDelivered(_pick(i), courierToken) {} catch {}
    }

    function settle(uint256 i) external {
        try store.settleOrder(_pick(i)) {} catch {}
    }

    function policyRefund(uint256 i) external {
        vm.prank(buyer);
        try store.claimPolicyRefund(_pick(i)) {} catch {}
    }

    function cancel(uint256 i) external {
        vm.prank(buyer);
        try store.cancelUndeliveredOrder(_pick(i)) {} catch {}
    }

    function claim(uint256 i, uint256 amount) external {
        uint256 id = _pick(i);
        if (id == 0) return;
        uint256 paid = store.getOrder(id).amount;
        vm.prank(buyer);
        try disputes.claimOrder(id, paid == 0 ? 0 : bound(amount, 1, paid), "e") {} catch {}
    }

    /// @dev The handler is an AccessManager admin, so it answers for the community
    function answer(uint256 i, uint256 offer, uint8 kind) external {
        uint256 id = _pick(i);
        if (kind % 3 == 0) {
            try disputes.acceptClaim(id, 0) {} catch {}
        } else if (kind % 3 == 1) {
            try disputes.offerClaim(id, bound(offer, 1, 100e6), 0) {} catch {}
        } else {
            try disputes.sendClaimToJury(id, "c", 0) {} catch {}
        }
    }

    function reply(uint256 i, bool accept) external {
        vm.prank(buyer);
        if (accept) {
            try disputes.acceptClaimOffer(_pick(i)) {} catch {}
        } else {
            try disputes.rejectClaimOffer(_pick(i), "r") {} catch {}
        }
    }

    function closeExpiredClaim(uint256 i) external {
        try disputes.closeExpiredClaim(_pick(i)) {} catch {}
    }

    function rule(uint256 i, uint8 ruling) external {
        if (orderIds.length == 0) return;
        uint256 disputeId = disputes.getClaim(_pick(i)).disputeId;
        if (disputeId == 0) return;
        try arbitrator.giveRuling(disputes.getDispute(disputeId).arbitratorDisputeId, ruling % 3) {} catch {}
    }

    function cancelDispute(uint256 i) external {
        if (orderIds.length == 0) return;
        uint256 disputeId = disputes.getClaim(_pick(i)).disputeId;
        if (disputeId == 0) return;
        try disputes.cancelDispute(disputeId) {} catch {}
    }

    function pauseStore(bool paused) external {
        if (paused) {
            try store.pause() {} catch {}
        } else {
            try store.unpause() {} catch {}
        }
    }

    /// @dev Outsiders try to move units behind the checkout's back; success would break the accounting
    function intrude(uint256 seed) external {
        address who = seed % 2 == 0 ? address(addons[0]) : courier;
        vm.prank(who);
        try catalog.takeUnit(offerId, seed % 4 < 2 ? address(0) : address(addons[0])) {} catch {}
        vm.prank(who);
        try catalog.restoreUnit(offerId, address(addons[0])) {} catch {}
    }

    function wait_(uint256 secondsForward) external {
        skip(bound(secondsForward, 1 hours, 5 days));
    }
}

contract StoreInvariantsTest is StoreFixture {
    StoreHandler internal handler;
    MockStoreAddon[2] internal addons;
    uint256 internal offerId;
    uint256 internal constant INITIAL = 10;

    function setUp() public override {
        super.setUp();
        offerId = _counted(INITIAL);
        for (uint256 i; i < 2; i++) {
            addons[i] = new MockStoreAddon(store);
            catalog.approveAddon(address(addons[i]));
        }
        catalog.setRefundPolicy(offerId, 4000);
        handler = new StoreHandler(
            store,
            disputes,
            arbitrator,
            addons,
            offerId,
            [buyer, courier, storeKeeper],
            [courierToken, keeperToken],
            INITIAL
        );
        am.grantRole(am.ADMIN_ROLE(), address(handler), 0);
        targetContract(address(handler));
    }

    /// @dev The handler's own actions must reach the store, or the walk fuzzes nothing
    function testHandlerCanRevokeAndReapprove() public {
        handler.toggleAddon(0, false);
        assertEq(uint8(catalog.addonStatus(address(addons[0]))), uint8(IStoreCatalog.AddonStatus.REVOKED));
        handler.toggleAddon(0, true);
        assertEq(uint8(catalog.addonStatus(address(addons[0]))), uint8(IStoreCatalog.AddonStatus.ACTIVE));
    }

    /// @dev set aside <= stock, and stock + units held by open or sold orders == units supplied
    function invariant_stockAccounting() public view {
        uint256 stock = _stock(offerId);
        uint256 reserved = catalog.totalSetAside(offerId);
        assertLe(reserved, stock);
        assertEq(
            catalog.setAside(offerId, address(addons[0])) + catalog.setAside(offerId, address(addons[1])), reserved
        );

        uint256 taken;
        for (uint256 i = 0; i < handler.orderCount(); i++) {
            Marketplace.OrderStatus s = _status(handler.orderIdAt(i));
            // a partly refunded claim keeps the unit sold
            bool partClaim = s == Marketplace.OrderStatus.CANCELLED && disputes.getClaim(handler.orderIdAt(i)).amount != 0;
            if (partClaim || (s != Marketplace.OrderStatus.REFUNDED && s != Marketplace.OrderStatus.CANCELLED)) taken++;
        }
        assertEq(stock + taken, handler.supplied());
    }

    /// @dev the checkout holds exactly the USDC of the orders still open, and the catalog holds none
    function invariant_escrowConservation() public view {
        uint256 escrowed;
        uint256 held;
        for (uint256 i = 0; i < handler.orderCount(); i++) {
            Marketplace.Order memory o = store.getOrder(handler.orderIdAt(i));
            if (
                o.status == Marketplace.OrderStatus.ESCROWED || o.status == Marketplace.OrderStatus.FULFILLED
                    || o.status == Marketplace.OrderStatus.DISPUTED
            ) escrowed += o.amount;
            if (o.status == Marketplace.OrderStatus.DISPUTED) held++;
        }
        assertEq(disputes.openClaims(), held);
        assertEq(usdc.balanceOf(address(store)), escrowed);
        assertEq(usdc.balanceOf(address(catalog)), 0);
    }
}
