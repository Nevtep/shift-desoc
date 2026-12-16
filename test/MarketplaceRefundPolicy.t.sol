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

    function claim(uint256 amount) external {
        market.claimOrder(orderId, amount, "ipfs://e");
    }

    function reject() external payable {
        market.rejectClaimOffer{value: msg.value}(orderId, "ipfs://r");
    }

    receive() external payable {
        market.claimPolicyRefund(orderId); // blocked by nonReentrant -> the refund call fails
    }
}

/// @notice SHI-295 slice 2: per-offer refund policy (the claim and the jury live in OrderClaim.t.sol)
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

    function _offer(uint16 refundBps) internal returns (uint256 id) {
        id = _list(PRICE, 0);
        if (refundBps != 0) catalog.setRefundPolicy(id, refundBps);
    }

    function _fulfilled(uint256 offerId) internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = marketplace.purchase(offerId, "", type(uint256).max);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
    }

    // ---- S2: policy storage and remedy

    function testDefaultPolicyIsZero() public {
        assertEq(catalog.refundPolicies(_offer(0)), 0);
    }

    function testSetRefundPolicyIsRestrictedAndBounded() public {
        uint256 id = _offer(0);
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        catalog.setRefundPolicy(id, 100);
        vm.expectRevert(abi.encodeWithSignature("InvalidInput(string)", "refundBps above 100%"));
        catalog.setRefundPolicy(id, 10_001);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OfferNotFound.selector, 99));
        catalog.setRefundPolicy(99, 100);
    }

    function testClaimPolicyRefundSplitsRefundAndRoutedRemainder() public {
        uint256 id = _offer(2500);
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
        uint256 zero = _offer(0);
        uint256 o0 = _fulfilled(zero);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.NoRefundPolicy.selector);
        marketplace.claimPolicyRefund(o0);

        uint256 id = _offer(5000);
        uint256 orderId = _fulfilled(id);
        vm.prank(random);
        vm.expectRevert(Marketplace.OnlyBuyer.selector);
        marketplace.claimPolicyRefund(orderId);

        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.ClaimWindowClosed.selector);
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
        uint256 id = _offer(5000);
        uint256 orderId = _fulfilled(id);
        _toJury(marketplace, buyer, orderId);
        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(Marketplace.InvalidStatus.selector, Marketplace.OrderStatus.DISPUTED, Marketplace.OrderStatus.FULFILLED)
        );
        marketplace.claimPolicyRefund(orderId);
    }

    function testFuzzConservationOnPolicy(uint16 bps) public {
        bps = uint16(bound(bps, 1, 10_000));
        uint256 supplyBefore = token.balanceOf(buyer);
        uint256 orderId = _fulfilled(_offer(bps));
        vm.prank(buyer);
        marketplace.claimPolicyRefund(orderId);
        assertEq(token.balanceOf(address(marketplace)), 0);
        uint256 refunded = token.balanceOf(buyer) - (supplyBefore - PRICE);
        assertEq(refunded + router.treasuryAccrual(address(token)), PRICE);
    }

    // ---- S11: reentrancy through the fee refund

    function testReentrantBuyerCannotBreakSendingToTheJury() public {
        arb.setCost(1 ether);
        uint256 id = _offer(5000);
        ReentrantMarketBuyer evil = new ReentrantMarketBuyer(marketplace);
        token.mint(address(evil), PRICE);
        uint256 orderId = evil.buy(token, id);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
        evil.claim(PRICE);
        marketplace.offerClaim(orderId, 1, 0);
        vm.deal(address(this), 5 ether);
        vm.expectRevert(Marketplace.RefundFailed.selector); // excess fee refund re-enters -> everything reverts
        evil.reject{value: 2 ether}();
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.CLAIMED));
        assertEq(address(arb).balance, 0);
    }
}
