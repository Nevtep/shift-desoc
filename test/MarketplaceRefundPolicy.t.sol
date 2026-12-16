// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";

/// @dev Buyer contract that re-enters the Marketplace when it receives the arbitration fee refund
contract ReentrantMarketBuyer {
    Marketplace public market;
    uint256 public orderId;

    constructor(Marketplace m) {
        market = m;
    }

    function buy(ERC20Mock token, uint256 offerId) external returns (uint256) {
        token.approve(address(market), type(uint256).max);
        orderId = market.purchase(offerId, "", type(uint256).max);
        return orderId;
    }

    function dispute(uint256 id) external payable {
        market.openOrderDispute{value: msg.value}(id, "ipfs://e");
    }

    receive() external payable {
        market.claimPolicyRefund(orderId); // blocked by nonReentrant -> the refund call fails
    }
}

/// @notice SHI-295 slice 2: per-offer refund policy, payable dispute opening, POLICY outcome
contract MarketplaceRefundPolicyTest is StorefrontFixture {
    AccessManager am;
    Marketplace marketplace;
    CommerceDisputes disputes;
    RevenueRouter router;
    MockArbitrator arb;
    ERC20Mock token;

    address operator = address(0x0A0A);
    address payable buyer = payable(address(0xB0B));
    address random = address(0xBAD);
    uint256 constant PRICE = 1000e18;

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

    function _offer(uint16 refundBps, IStoreCatalog.FeePayer payer, uint16 share) internal returns (uint256 id) {
        id = _list(PRICE, 0);
        if (refundBps != 0 || payer != IStoreCatalog.FeePayer.BUYER || share != 0) {
            catalog.setRefundPolicy(id, refundBps, payer, share);
        }
    }

    function _fulfilled(uint256 offerId) internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = marketplace.purchase(offerId, "", type(uint256).max);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
    }

    // ---- S2: policy storage and remedy

    function testDefaultPolicyIsZeroAndBuyerPays() public {
        uint256 id = _offer(0, IStoreCatalog.FeePayer.BUYER, 0);
        (uint16 bps, IStoreCatalog.FeePayer payer, uint16 share) = catalog.refundPolicies(id);
        assertEq(bps, 0);
        assertEq(uint8(payer), uint8(IStoreCatalog.FeePayer.BUYER));
        assertEq(share, 0);
    }

    function testSetRefundPolicyIsRestrictedAndBounded() public {
        uint256 id = _offer(0, IStoreCatalog.FeePayer.BUYER, 0);
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        catalog.setRefundPolicy(id, 100, IStoreCatalog.FeePayer.BUYER, 0);
        vm.expectRevert(abi.encodeWithSignature("InvalidInput(string)", "refundBps above 100%"));
        catalog.setRefundPolicy(id, 10_001, IStoreCatalog.FeePayer.BUYER, 0);
        vm.expectRevert(abi.encodeWithSignature("InvalidInput(string)", "buyerFeeShareBps above 100%"));
        catalog.setRefundPolicy(id, 100, IStoreCatalog.FeePayer.SPLIT, 10_001);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OfferNotFound.selector, 99));
        catalog.setRefundPolicy(99, 100, IStoreCatalog.FeePayer.BUYER, 0);
    }

    function testClaimPolicyRefundSplitsRefundAndRoutedRemainder() public {
        uint256 id = _offer(2500, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);
        uint256 before = token.balanceOf(buyer);
        vm.prank(buyer);
        marketplace.claimPolicyRefund(orderId);
        assertEq(token.balanceOf(buyer), before + 250e18);
        assertEq(router.treasuryAccrual(address(token)), 750e18);
        assertEq(token.balanceOf(address(marketplace)), 0);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.CANCELLED));
    }

    function testClaimPolicyRefundGuards() public {
        uint256 zero = _offer(0, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 o0 = _fulfilled(zero);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.NoRefundPolicy.selector);
        marketplace.claimPolicyRefund(o0);

        uint256 id = _offer(5000, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);
        vm.prank(random);
        vm.expectRevert(Marketplace.OnlyBuyer.selector);
        marketplace.claimPolicyRefund(orderId);

        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.DisputeWindowClosed.selector);
        marketplace.claimPolicyRefund(orderId);

        // not fulfilled yet
        vm.prank(buyer);
        uint256 escrowed = marketplace.purchase(id, "", type(uint256).max);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(Marketplace.InvalidStatus.selector, Marketplace.OrderStatus.ESCROWED, Marketplace.OrderStatus.FULFILLED)
        );
        marketplace.claimPolicyRefund(escrowed);
    }

    function testClaimPolicyRefundBlockedWhileDisputed() public {
        uint256 id = _offer(5000, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);
        vm.prank(buyer);
        marketplace.openOrderDispute(orderId, "ipfs://e");
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(Marketplace.InvalidStatus.selector, Marketplace.OrderStatus.DISPUTED, Marketplace.OrderStatus.FULFILLED)
        );
        marketplace.claimPolicyRefund(orderId);
    }

    // ---- S4: payable dispute requires an arbitrator and the buyer fee

    function testOpenDisputeWithoutArbitratorReverts() public {
        uint256 id = _offer(0, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);
        disputes.setArbitrator(address(0), "");
        vm.prank(buyer);
        vm.expectRevert(Marketplace.NoArbitrator.selector);
        marketplace.openOrderDispute(orderId, "ipfs://e");
    }

    function testBuyerPaysFeeAndExcessIsRefunded() public {
        arb.setCost(1 ether);
        uint256 id = _offer(0, IStoreCatalog.FeePayer.BUYER, 0);
        uint256 orderId = _fulfilled(id);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.FeeUnderpaid.selector, 1 ether, 0.5 ether));
        marketplace.openOrderDispute{value: 0.5 ether}(orderId, "ipfs://e");

        uint256 before = buyer.balance;
        vm.prank(buyer);
        marketplace.openOrderDispute{value: 3 ether}(orderId, "ipfs://e");
        assertEq(address(arb).balance, 1 ether);
        assertEq(buyer.balance, before - 1 ether);
        assertEq(address(marketplace).balance, 0);
        assertEq(address(disputes).balance, 0);
    }

    function testCommunityPaysFeeFromDisputesBalance() public {
        arb.setCost(1 ether);
        disputes.fundArbitration{value: 2 ether}();
        uint256 id = _offer(0, IStoreCatalog.FeePayer.COMMUNITY, 0);
        uint256 orderId = _fulfilled(id);
        uint256 before = buyer.balance;
        vm.prank(buyer);
        marketplace.openOrderDispute{value: 0.7 ether}(orderId, "ipfs://e"); // buyer value is returned
        assertEq(buyer.balance, before);
        assertEq(address(arb).balance, 1 ether);
        assertEq(address(disputes).balance, 1 ether);
    }

    function testSplitFeeBuyerShare() public {
        arb.setCost(1 ether);
        disputes.fundArbitration{value: 2 ether}();
        uint256 id = _offer(0, IStoreCatalog.FeePayer.SPLIT, 4000); // buyer 40%
        uint256 orderId = _fulfilled(id);

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.FeeUnderpaid.selector, 0.4 ether, 0.1 ether));
        marketplace.openOrderDispute{value: 0.1 ether}(orderId, "ipfs://e");

        uint256 before = buyer.balance;
        vm.prank(buyer);
        marketplace.openOrderDispute{value: 1 ether}(orderId, "ipfs://e");
        assertEq(buyer.balance, before - 0.4 ether);
        assertEq(address(disputes).balance, 1.4 ether); // 2 funded + 0.4 buyer - 1 cost
    }

    // ---- S5: rulings, POLICY outcome

    function _disputeAndRule(uint16 bps, uint256 ruling) internal returns (uint256 orderId) {
        uint256 id = _offer(bps, IStoreCatalog.FeePayer.BUYER, 0);
        orderId = _fulfilled(id);
        vm.prank(buyer);
        marketplace.openOrderDispute(orderId, "ipfs://e");
        _rule(disputes, arb, marketplace.getOrder(orderId).disputeId, ruling);
    }

    function testRefusedRulingAppliesPolicy() public {
        uint256 before = token.balanceOf(buyer);
        uint256 orderId = _disputeAndRule(2500, 0);
        assertEq(token.balanceOf(buyer), before - PRICE + 250e18 + PRICE - PRICE); // paid PRICE, got 25% back
        assertEq(router.treasuryAccrual(address(token)), 750e18);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.CANCELLED));
    }

    function testRefusedRulingWithoutPolicyPaysCommunityInFull() public {
        uint256 orderId = _disputeAndRule(0, 0);
        assertEq(router.treasuryAccrual(address(token)), PRICE);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.SETTLED));
    }

    function testBuyerAndCommunityRulingsIgnorePolicy() public {
        uint256 b = token.balanceOf(buyer);
        _disputeAndRule(2500, 1);
        assertEq(token.balanceOf(buyer), b); // full refund
        _disputeAndRule(2500, 2);
        assertEq(router.treasuryAccrual(address(token)), PRICE);
    }

    function testFuzzConservationOnPolicy(uint16 bps, uint256 ruling) public {
        bps = uint16(bound(bps, 0, 10_000));
        uint256 supplyBefore = token.balanceOf(buyer);
        uint256 orderId = _disputeAndRule(bps, ruling % 4);
        assertEq(token.balanceOf(address(marketplace)), 0);
        uint256 refunded = token.balanceOf(buyer) - (supplyBefore - PRICE);
        assertEq(refunded + router.treasuryAccrual(address(token)), PRICE);
        assertEq(marketplace.getOrder(orderId).amount, PRICE);
    }

    // ---- S11: reentrancy through the fee refund

    function testReentrantBuyerCannotBreakDisputeOpening() public {
        arb.setCost(1 ether);
        uint256 id = _offer(5000, IStoreCatalog.FeePayer.BUYER, 0);
        ReentrantMarketBuyer evil = new ReentrantMarketBuyer(marketplace);
        token.mint(address(evil), PRICE);
        uint256 orderId = evil.buy(token, id);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
        vm.deal(address(this), 5 ether);
        vm.expectRevert(); // excess fee refund re-enters -> RefundFailed -> everything reverts
        evil.dispute{value: 2 ether}(orderId);
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.FULFILLED));
        assertEq(address(arb).balance, 0);
    }
}
