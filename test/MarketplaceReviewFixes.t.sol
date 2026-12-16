// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {Vm} from "forge-std/Vm.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";

/// @notice Independent-review fixes for PR #184 (zero price, window boundary, full policy refund status)
contract MarketplaceReviewFixesTest is StorefrontFixture {
    AccessManager am;
    Marketplace marketplace;
    CommerceDisputes disputes;
    RevenueRouter router;
    MockArbitrator arb;
    ERC20Mock token;

    address operator = address(0x0A0A);
    address payable buyer = payable(address(0xB0B));
    uint256 constant PRICE = 1000e18;

    event OrderRefunded(uint256 indexed orderId, uint256 amount);

    function setUp() public {
        token = new ERC20Mock();
        am = new AccessManager(address(this));
        disputes = new CommerceDisputes(address(am), 1);
        marketplace = _newStore(address(am), address(disputes), 1, address(token));
        router = _wireRouter(am, marketplace, address(token), 1);
        catalog.setCommunityActive(true);

        bytes4[] memory sel = new bytes4[](1);
        sel[0] = disputes.openDispute.selector;
        am.setTargetFunctionRole(address(disputes), sel, Roles.COMMERCE_DISPUTES_CALLER_ROLE);
        am.grantRole(Roles.COMMERCE_DISPUTES_CALLER_ROLE, address(marketplace), 0);
        disputes.setDisputeReceiver(address(marketplace));
        arb = _wireArbitrator(disputes);

        token.mint(buyer, 10_000e18);
        vm.prank(buyer);
        token.approve(address(marketplace), type(uint256).max);
        vm.deal(buyer, 10 ether);
    }

    function _offer(uint256 price) internal returns (uint256) {
        return _list(price, 0);
    }

    function _fulfilled(uint256 offerId) internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = marketplace.purchase(offerId, "", type(uint256).max);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
    }

    // Review item 2: a zero-price order could never settle (router rejects zero), so it is refused up front
    function testZeroPricePurchaseReverts() public {
        uint256 id = _offer(0);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSignature("InvalidInput(string)", "Zero price"));
        marketplace.purchase(id, "", type(uint256).max);
    }

    // Review item 3: at exactly fulfilledAt + 3 days only the buyer remedies are open, never settlement
    function testWindowsAreDisjointAtTheBoundary() public {
        uint256 id = _offer(PRICE);
        catalog.setRefundPolicy(id, 5000, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);
        vm.warp(block.timestamp + 3 days);

        assertTrue(marketplace.canOpenDispute(orderId));
        assertFalse(marketplace.canSettle(orderId));
        vm.expectRevert(Marketplace.DisputeWindowActive.selector);
        marketplace.settleOrder(orderId);

        vm.prank(buyer);
        marketplace.claimPolicyRefund(orderId); // still open at the boundary
    }

    // Review item 6: a 100% policy refund is a REFUNDED order with OrderRefunded, like a dispute refund
    function testFullPolicyRefundIsMarkedRefunded() public {
        uint256 id = _offer(PRICE);
        catalog.setRefundPolicy(id, 10_000, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);
        uint256 before = token.balanceOf(buyer);

        vm.expectEmit(true, false, false, true);
        emit OrderRefunded(orderId, PRICE);
        vm.prank(buyer);
        marketplace.claimPolicyRefund(orderId);

        assertEq(token.balanceOf(buyer), before + PRICE);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.REFUNDED));
    }

    // Partial policy refund keeps its CANCELLED status
    function testPartialPolicyRefundStaysCancelled() public {
        uint256 id = _offer(PRICE);
        catalog.setRefundPolicy(id, 2500, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);
        vm.prank(buyer);
        marketplace.claimPolicyRefund(orderId);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.CANCELLED));
    }

    // Copilot item 2: the policy is snapshotted per order at creation
    function testPolicyChangeDoesNotAffectExistingOrders() public {
        uint256 id = _offer(PRICE);
        catalog.setRefundPolicy(id, 5000, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);

        catalog.setRefundPolicy(id, 0, IStoreCatalog.FeePayer.COMMUNITY, 0); // governance tightens later

        uint256 before = token.balanceOf(buyer);
        vm.prank(buyer);
        marketplace.claimPolicyRefund(orderId);
        assertEq(token.balanceOf(buyer), before + PRICE / 2);
    }

    function testPolicyAddedLaterDoesNotApplyToOldOrders() public {
        uint256 id = _offer(PRICE);
        uint256 orderId = _fulfilled(id); // no policy at purchase time
        catalog.setRefundPolicy(id, 10_000, IStoreCatalog.FeePayer.BUYER, 0);

        vm.prank(buyer);
        vm.expectRevert(Marketplace.NoRefundPolicy.selector);
        marketplace.claimPolicyRefund(orderId);
    }

    function testFeePayerIsSnapshottedForDisputes() public {
        arb.setCost(0.1 ether);
        uint256 id = _offer(PRICE);
        uint256 orderId = _fulfilled(id); // BUYER pays at purchase time
        catalog.setRefundPolicy(id, 0, IStoreCatalog.FeePayer.COMMUNITY, 0);

        vm.prank(buyer);
        vm.expectRevert(); // FeeUnderpaid: the buyer still owes the fee for this order
        marketplace.openOrderDispute(orderId, "ipfs://e");
    }

    // Copilot item 4: ERC-1497 `Dispute` event links arbitrator dispute id, template and evidence group
    function testOpenDisputeEmitsErc1497DisputeEvent() public {
        uint256 id = _offer(PRICE);
        uint256 orderId = _fulfilled(id);
        vm.recordLogs();
        vm.prank(buyer);
        marketplace.openOrderDispute(orderId, "ipfs://e");
        Vm.Log[] memory logs = vm.getRecordedLogs();

        bytes32 sig = keccak256("Dispute(address,uint256,uint256,uint256)");
        bool found;
        for (uint256 i; i < logs.length; i++) {
            if (logs[i].emitter == address(disputes) && logs[i].topics[0] == sig) {
                found = true;
                assertEq(address(uint160(uint256(logs[i].topics[1]))), address(arb));
                (uint256 metaEvidenceId, uint256 evidenceGroupId) = abi.decode(logs[i].data, (uint256, uint256));
                assertEq(metaEvidenceId, disputes.disputeTemplateId());
                assertEq(evidenceGroupId, marketplace.getOrder(orderId).disputeId);
            }
        }
        assertTrue(found);
    }
}
