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

    CommerceDisputes private disputes;

    constructor(Marketplace m, CommerceDisputes d) {
        market = m;
        disputes = d;
    }

    function buy(ERC20Mock token, uint256 offerId) external returns (uint256) {
        token.approve(address(market), type(uint256).max);
        orderId = market.purchase(offerId, "", type(uint256).max);
        return orderId;
    }

    function claim(uint256 amount) external {
        disputes.claimOrder(orderId, amount, "ipfs://e");
    }

    function reject() external payable {
        disputes.rejectClaimOffer{value: msg.value}(orderId, "ipfs://r");
    }

    receive() external payable {
        market.settleOrder(orderId); // blocked by nonReentrant -> the refund call fails
    }
}

/// @notice A buyer never takes money back alone: only a claim, or cancelling before delivery (OrderClaim.t.sol)
contract MarketplaceNoSelfRefundTest is StorefrontFixture {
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
        disputes = _newDisputes(address(am), 1);
        marketplace = _newStore(address(am), address(disputes), 1, address(token));
        router = _wireRouter(am, marketplace, address(token), 1);
        catalog.setCommunityActive(true);

        disputes.setDisputeReceiver(address(marketplace));
        arb = _wireArbitrator(disputes);

        token.mint(buyer, 10_000e18);
        vm.prank(buyer);
        token.approve(address(marketplace), type(uint256).max);
        vm.deal(buyer, 10 ether);
    }


    function _fulfilled(uint256 offerId) internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = marketplace.purchase(offerId, "", type(uint256).max);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
    }








    function testADeliveredOrderHasNoSelfServiceRefund() public {
        uint256 id = _list(PRICE, 0);
        (bool policySet,) = address(catalog).call(abi.encodeWithSignature("setRefundPolicy(uint256,uint16)", id, 10_000));
        uint256 orderId = _fulfilled(id);
        uint256 paid = token.balanceOf(buyer);
        vm.prank(buyer);
        (bool refunded,) = address(marketplace).call(abi.encodeWithSignature("claimPolicyRefund(uint256)", orderId));

        assertFalse(policySet);
        assertFalse(refunded);
        assertEq(token.balanceOf(buyer), paid);
        assertEq(token.balanceOf(address(marketplace)), PRICE);
    }

    // ---- S11: reentrancy through the fee refund

    function testReentrantBuyerCannotBreakSendingToTheJury() public {
        arb.setCost(1 ether);
        uint256 id = _list(PRICE, 0);
        ReentrantMarketBuyer evil = new ReentrantMarketBuyer(marketplace, disputes);
        token.mint(address(evil), PRICE);
        uint256 orderId = evil.buy(token, id);
        vm.prank(operator);
        marketplace.markOrderDelivered(orderId, _courier(operator));
        evil.claim(PRICE);
        disputes.offerClaim(orderId, 1, 0);
        vm.deal(address(this), 5 ether);
        vm.expectRevert(CommerceDisputes.RefundFailed.selector); // excess fee refund re-enters -> everything reverts
        evil.reject{value: 2 ether}();
        assertEq(uint8(marketplace.getOrder(orderId).status), uint8(Marketplace.OrderStatus.DISPUTED));
        assertEq(address(arb).balance, 0);
    }
}
