// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CommunityToken} from "contracts/tokens/CommunityToken.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockUSDC, MockParamController} from "test/CommunityToken.t.sol";
import {ParamControllerMock, CohortRegistryMock, ValuableActionSBTMock} from "test/MarketplaceRevenueRouter.t.sol";

/// @notice SHI-288: the Marketplace is the community storefront (restricted offers, one payment token,
///         100% of sales through the RevenueRouter, no seller payout).
contract MarketplaceStorefrontTest is Test {
    AccessManager am;
    Marketplace marketplace;
    RevenueRouter router;
    CommunityToken token;
    MockUSDC usdc;

    address admin = address(this);
    address timelock = address(0x71E10C);
    address operator = address(0x0A0A);
    address buyer = address(0xB0B);
    address random = address(0xBAD);
    address safe = address(0x5AFE);
    uint256 constant COMMUNITY_ID = 1;
    uint256 constant PRICE = 100e18;

    function setUp() public {
        usdc = new MockUSDC();
        am = new AccessManager(admin);
        MockParamController tokenParams = new MockParamController();
        token = new CommunityToken(
            address(usdc), COMMUNITY_ID, "T", "T", safe, 1_000_000e18, address(tokenParams), address(am)
        );
        ParamControllerMock routerParams = new ParamControllerMock();
        router = new RevenueRouter(
            address(am), address(routerParams), address(new CohortRegistryMock()), address(new ValuableActionSBTMock()), COMMUNITY_ID
        );
        marketplace = new Marketplace(address(am), address(0), address(router), COMMUNITY_ID);

        bytes4[] memory routerAdmin = new bytes4[](2);
        routerAdmin[0] = router.setCommunityTreasury.selector;
        routerAdmin[1] = router.setSupportedToken.selector;
        am.setTargetFunctionRole(address(router), routerAdmin, am.ADMIN_ROLE());
        bytes4[] memory routerDist = new bytes4[](2);
        routerDist[0] = bytes4(keccak256("routeRevenue(address,uint256)"));
        routerDist[1] = bytes4(keccak256("routeRevenue(address,uint256,uint256)"));
        am.setTargetFunctionRole(address(router), routerDist, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, address(marketplace), 0);

        bytes4[] memory mAdmin = new bytes4[](4);
        mAdmin[0] = marketplace.setCommunityActive.selector;
        mAdmin[1] = marketplace.setCommunityToken.selector;
        mAdmin[2] = marketplace.setCommerceDisputes.selector;
        mAdmin[3] = marketplace.setRevenueRouter.selector;
        am.setTargetFunctionRole(address(marketplace), mAdmin, am.ADMIN_ROLE());
        // the timelock is the effective admin in Governance-managed mode
        am.grantRole(am.ADMIN_ROLE(), timelock, 0);

        router.setCommunityTreasury(safe);
        router.setSupportedToken(address(token), true);
        routerParams.setRevenuePolicy(COMMUNITY_ID, 10_000, 0, 1, 0);
        marketplace.setCommunityActive(true);
        marketplace.setCommunityToken(address(token));

        usdc.mint(buyer, 1_000e18);
        vm.startPrank(buyer);
        usdc.approve(address(token), type(uint256).max);
        token.mint(1_000e18);
        token.approve(address(marketplace), type(uint256).max);
        vm.stopPrank();
    }

    function _offer() internal returns (uint256) {
        return marketplace.createOffer(Marketplace.OfferKind.GENERIC, address(0), 0, PRICE, 7, operator, "ipfs://o");
    }

    // ---- S1/S4: only governance/admin creates and updates offers

    function testRandomWalletCannotCreateOffer() public {
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        marketplace.createOffer(Marketplace.OfferKind.GENERIC, address(0), 0, PRICE, 0, operator, "x");
    }

    function testAdminAndTimelockCanCreateAndUpdateOffer() public {
        uint256 id = _offer();
        vm.prank(timelock);
        uint256 id2 = marketplace.createOffer(Marketplace.OfferKind.GENERIC, address(0), 0, PRICE, 0, operator, "x");
        assertEq(id2, id + 1);
        vm.prank(timelock);
        marketplace.updateOffer(id, false, 0);
        assertFalse(marketplace.getOffer(id).active);
    }

    function testOperatorAndRandomCannotUpdateOffer() public {
        uint256 id = _offer();
        vm.prank(operator);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, operator));
        marketplace.updateOffer(id, false, 0);
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        marketplace.updateOffer(id, false, 0);
    }

    // ---- S5/S6/S8: operator, cohortTag, kind validation

    function testOfferStoresOperatorAsSellerAndCohortTag() public {
        uint256 id = _offer();
        Marketplace.Offer memory o = marketplace.getOffer(id);
        assertEq(o.seller, operator);
        assertEq(o.cohortTag, 7);
        assertEq(o.basePrice, PRICE);
    }

    function testCreateOfferValidatesOperatorAndKind() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        marketplace.createOffer(Marketplace.OfferKind.GENERIC, address(0), 0, PRICE, 0, address(0), "x");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "HOUSING requires product"));
        marketplace.createOffer(Marketplace.OfferKind.HOUSING, address(0), 1, PRICE, 0, operator, "x");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "GENERIC has no product"));
        marketplace.createOffer(Marketplace.OfferKind.GENERIC, address(0xCAFE), 1, PRICE, 0, operator, "x");
    }

    // ---- S2/S3: one payment token, fail closed routing, 100% to router

    function testPurchaseRequiresActiveCommunity() public {
        uint256 id = _offer();
        marketplace.setCommunityActive(false);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.CommunityNotActive.selector, COMMUNITY_ID));
        marketplace.purchase(id, "");
    }

    function testPurchaseFailsClosedWhenRoutingUnavailable() public {
        uint256 id = _offer();
        router.setSupportedToken(address(token), false);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.RoutingUnavailable.selector);
        marketplace.purchase(id, "");

        router.setSupportedToken(address(token), true);
        marketplace.setRevenueRouter(address(0));
        vm.prank(buyer);
        vm.expectRevert(Marketplace.RoutingUnavailable.selector);
        marketplace.purchase(id, "");
    }

    function testPurchaseRequiresCommunityToken() public {
        uint256 id = _offer();
        marketplace.setCommunityToken(address(0));
        vm.prank(buyer);
        vm.expectRevert(Marketplace.CommunityTokenNotSet.selector);
        marketplace.purchase(id, "");
    }

    function testPurchaseEscrowsCommunityTokenAndRecordsPaymentToken() public {
        uint256 id = _offer();
        vm.prank(buyer);
        uint256 orderId = marketplace.purchase(id, "");
        Marketplace.Order memory o = marketplace.getOrder(orderId);
        assertEq(o.paymentToken, address(token));
        assertEq(o.amount, PRICE);
        assertEq(token.balanceOf(address(marketplace)), PRICE);
    }

    function _settledOrder() internal returns (uint256 orderId) {
        uint256 id = _offer();
        vm.prank(buyer);
        orderId = marketplace.purchase(id, "");
        vm.prank(operator);
        marketplace.markOrderFulfilled(orderId);
        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(operator);
        marketplace.settleOrder(orderId);
    }

    function testSettleSendsEverythingToRouterNothingToSeller() public {
        _settledOrder();
        assertEq(token.balanceOf(operator), 0);
        assertEq(token.balanceOf(address(marketplace)), 0);
        assertEq(router.treasuryAccrual(address(token)), PRICE);
    }

    function testSaleReachesSafeAsCommunityTokensAndSafeRedeemsKeepingReserve() public {
        _settledOrder();
        vm.prank(safe);
        router.withdrawTreasury(address(token), PRICE, safe);
        assertEq(token.balanceOf(safe), PRICE);
        uint256 usdcBefore = usdc.balanceOf(safe);
        vm.prank(safe);
        token.redeem(PRICE); // fee 0 in the mock param controller
        assertEq(usdc.balanceOf(safe), usdcBefore + PRICE);
        assertGe(usdc.balanceOf(address(token)), token.totalSupply());
    }
}
