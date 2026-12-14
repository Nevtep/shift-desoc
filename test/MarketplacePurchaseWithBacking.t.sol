// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {CommunityToken} from "contracts/tokens/CommunityToken.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {MockUSDC6, MockParamController} from "test/CommunityToken.t.sol";

/// @notice SHI-291: an outsider holding only USDC buys an offer with one approval and one call
contract MarketplacePurchaseWithBackingTest is StorefrontFixture {
    AccessManager am;
    Marketplace marketplace;
    CommerceDisputes disputes;
    RevenueRouter router;
    HousingManager housing;
    CommunityToken token;
    MockUSDC6 usdc;
    MockArbitrator arb;

    address operator = address(0x0A0A);
    address outsider = address(0xB0B);
    uint256 constant PRICE = 25e6; // 25 USDC (6 decimals)

    event OrderBackingMinted(uint256 indexed orderId, address indexed buyer, uint256 backingAmount);

    function setUp() public {
        usdc = new MockUSDC6();
        am = new AccessManager(address(this));
        token = new CommunityToken(
            address(usdc), 1, "T", "T", address(0x5AFE), 1_000_000e6, address(new MockParamController()), address(am)
        );
        disputes = new CommerceDisputes(address(am), 1);
        marketplace = new Marketplace(address(am), address(disputes), address(0), 1);
        housing = new HousingManager(address(am), 1);
        housing.setCommunityTreasury(address(0x7EA5));
        router = _wireRouter(am, marketplace, address(token), 1);
        marketplace.setCommunityActive(true);

        bytes4[] memory hAdmin = new bytes4[](1);
        hAdmin[0] = housing.createUnit.selector;
        am.setTargetFunctionRole(address(housing), hAdmin, am.ADMIN_ROLE());
        bytes4[] memory hMarket = new bytes4[](2);
        hMarket[0] = housing.consume.selector;
        hMarket[1] = housing.onOrderSettled.selector;
        am.setTargetFunctionRole(address(housing), hMarket, Roles.HOUSING_MARKETPLACE_CALLER_ROLE);
        am.grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, address(marketplace), 0);

        bytes4[] memory dSel = new bytes4[](1);
        dSel[0] = disputes.openDispute.selector;
        am.setTargetFunctionRole(address(disputes), dSel, Roles.COMMERCE_DISPUTES_CALLER_ROLE);
        am.grantRole(Roles.COMMERCE_DISPUTES_CALLER_ROLE, address(marketplace), 0);
        disputes.setDisputeReceiver(address(marketplace));
        arb = _wireArbitrator(disputes);

        usdc.mint(outsider, 1_000e6); // the outsider holds ONLY USDC
        vm.prank(outsider);
        usdc.approve(address(marketplace), type(uint256).max);
    }

    function _genericOffer() internal returns (uint256) {
        return marketplace.createOffer(Marketplace.OfferKind.GENERIC, address(0), 0, PRICE, 0, operator, "ipfs://o");
    }

    // ---- S1/S4: atomic mint + pay, no new privilege

    function testOutsiderBuysWithOnlyUsdcInOneCall() public {
        uint256 offerId = _genericOffer();
        uint256 usdcBefore = usdc.balanceOf(outsider);

        vm.expectEmit(true, true, false, true, address(marketplace));
        emit OrderBackingMinted(1, outsider, PRICE);
        vm.prank(outsider);
        uint256 orderId = marketplace.purchaseWithBacking(offerId, "", PRICE);

        Marketplace.Order memory o = marketplace.getOrder(orderId);
        assertEq(o.buyer, outsider);
        assertEq(o.paymentToken, address(token));
        assertEq(o.amount, PRICE);
        assertEq(uint8(o.status), uint8(Marketplace.OrderStatus.ESCROWED));
        assertEq(usdc.balanceOf(outsider), usdcBefore - PRICE);
        assertEq(token.balanceOf(address(marketplace)), PRICE);
        assertEq(token.totalSupply(), PRICE);
        assertEq(usdc.balanceOf(address(token)), PRICE);
        assertEq(usdc.balanceOf(address(marketplace)), 0);
        assertEq(usdc.allowance(address(marketplace), address(token)), 0);
        assertEq(token.balanceOf(outsider), 0);
    }

    function testMarketplaceHoldsNoTokenRoles() public {
        (bool isMember,) = am.hasRole(Roles.COMMUNITY_TOKEN_MINTER_ROLE, address(marketplace));
        assertFalse(isMember);
        uint256 offerId = _genericOffer();
        vm.prank(outsider);
        marketplace.purchaseWithBacking(offerId, "", PRICE); // works with the public mint only
    }

    // ---- S2: slippage guard

    function testPriceAboveMaxReverts() public {
        uint256 offerId = _genericOffer();
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.PriceAboveMax.selector, PRICE, PRICE - 1));
        marketplace.purchaseWithBacking(offerId, "", PRICE - 1);
    }

    function testHousingOfferQuotedAndMinted() public {
        uint256 unitId = housing.createUnit("ipfs://u", 10e6, 4, 0);
        uint256 offerId =
            marketplace.createOffer(Marketplace.OfferKind.HOUSING, address(housing), unitId, 10e6, 0, operator, "ipfs://h");
        bytes memory params = abi.encode(uint64(block.timestamp + 1 days), uint64(block.timestamp + 4 days));
        vm.prank(outsider);
        uint256 orderId = marketplace.purchaseWithBacking(offerId, params, 30e6);
        assertEq(marketplace.getOrder(orderId).amount, 30e6); // 3 nights
        assertGt(marketplace.getOrder(orderId).resourceId, 0);
        assertEq(token.balanceOf(address(marketplace)), 30e6);
    }

    // ---- S5: atomic failures leave no partial state

    function _assertNothingHappened() internal view {
        assertEq(usdc.balanceOf(outsider), 1_000e6);
        assertEq(token.totalSupply(), 0);
        assertEq(marketplace.nextOrderId(), 1);
    }

    function testPausedTokenRevertsAtomically() public {
        uint256 offerId = _genericOffer();
        am.setTargetFunctionRole(address(token), _sel(token.pause.selector), am.ADMIN_ROLE());
        token.pause();
        vm.prank(outsider);
        vm.expectRevert();
        marketplace.purchaseWithBacking(offerId, "", PRICE);
        _assertNothingHappened();
    }

    function testMaxSupplyRevertsAtomically() public {
        uint256 offerId = marketplace.createOffer(
            Marketplace.OfferKind.GENERIC, address(0), 0, 2_000_000e6, 0, operator, "ipfs://big"
        );
        usdc.mint(outsider, 2_000_000e6);
        vm.prank(outsider);
        vm.expectRevert();
        marketplace.purchaseWithBacking(offerId, "", 2_000_000e6);
        assertEq(token.totalSupply(), 0);
    }

    function testNoAllowanceOrBalanceReverts() public {
        uint256 offerId = _genericOffer();
        vm.prank(outsider);
        usdc.approve(address(marketplace), 0);
        vm.prank(outsider);
        vm.expectRevert();
        marketplace.purchaseWithBacking(offerId, "", PRICE);
        _assertNothingHappened();

        address broke = address(0xDEAD);
        vm.prank(broke);
        usdc.approve(address(marketplace), type(uint256).max);
        vm.prank(broke);
        vm.expectRevert();
        marketplace.purchaseWithBacking(offerId, "", PRICE);
    }

    function testInactiveOfferAndInactiveCommunityRevert() public {
        uint256 offerId = _genericOffer();
        marketplace.updateOffer(offerId, false, 0);
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.OfferNotActive.selector, offerId));
        marketplace.purchaseWithBacking(offerId, "", PRICE);

        marketplace.updateOffer(offerId, true, 0);
        marketplace.setCommunityActive(false);
        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.CommunityNotActive.selector, 1));
        marketplace.purchaseWithBacking(offerId, "", PRICE);
        _assertNothingHappened();
    }

    function testRoutingUnavailableReverts() public {
        uint256 offerId = _genericOffer();
        router.setSupportedToken(address(token), false);
        vm.prank(outsider);
        vm.expectRevert(Marketplace.RoutingUnavailable.selector);
        marketplace.purchaseWithBacking(offerId, "", PRICE);
        _assertNothingHappened();
    }

    // ---- S6: reserve invariant after the call

    function testReserveCoversSupplyAfterPurchaseWithBacking() public {
        uint256 offerId = _genericOffer();
        vm.prank(outsider);
        marketplace.purchaseWithBacking(offerId, "", PRICE);
        assertGe(usdc.balanceOf(address(token)), token.totalSupply());
    }

    // ---- S7: refunds are paid in community tokens, redeemable 1:1 minus fee

    function testRefundedBuyerHoldsCommunityTokensAndRedeems() public {
        uint256 offerId = _genericOffer();
        vm.prank(outsider);
        uint256 orderId = marketplace.purchaseWithBacking(offerId, "", PRICE);
        vm.prank(operator);
        marketplace.markOrderFulfilled(orderId);
        vm.prank(outsider);
        marketplace.openOrderDispute(orderId, "ipfs://e");
        _rule(disputes, arb, marketplace.getOrder(orderId).disputeId, 1); // buyer wins

        assertEq(token.balanceOf(outsider), PRICE);
        uint256 usdcBefore = usdc.balanceOf(outsider);
        vm.prank(outsider);
        token.redeem(PRICE);
        assertEq(usdc.balanceOf(outsider), usdcBefore + PRICE); // fee 0 in the mock controller
    }

    // ---- S8: purchase() with held tokens is unchanged

    function testPurchaseWithHeldTokensStillWorks() public {
        uint256 offerId = _genericOffer();
        vm.startPrank(outsider);
        usdc.approve(address(token), PRICE);
        token.mint(PRICE);
        token.approve(address(marketplace), PRICE);
        uint256 orderId = marketplace.purchase(offerId, "");
        vm.stopPrank();
        assertEq(marketplace.getOrder(orderId).amount, PRICE);
    }

    function _sel(bytes4 s) internal pure returns (bytes4[] memory a) {
        a = new bytes4[](1);
        a[0] = s;
    }
}
