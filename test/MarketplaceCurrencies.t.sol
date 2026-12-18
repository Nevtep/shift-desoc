// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CohortStack} from "test/mocks/CohortStack.sol";
import {MockERC20Dec} from "test/mocks/RouterFixture.sol";
import {StorefrontFixture, StoreParamsMock} from "test/utils/StorefrontFixture.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @notice SHI-331 + SHI-333 S8, S23, S25: accepted currencies, the investor objection window and the router guard,
///         over the real router, cohort registry, rounds manager and investor approval
contract MarketplaceCurrenciesTest is CohortStack, StorefrontFixture {
    uint256 internal constant PRICE = 100e6;

    Marketplace internal store;
    MockERC20Dec internal eur;
    address internal buyer = makeAddr("buyer");
    address internal courier = makeAddr("courier");

    event CurrencyProposed(address indexed currency, bytes32 objectionKey);
    event CurrencyAccepted(address indexed currency);
    event CurrencyRemoved(address indexed currency);
    event RevenueRouterUpdated(address oldRouter, address newRouter);

    function setUp() public {
        _deployStack();
        store = _newStore(address(am), address(0), COMMUNITY_ID, address(usdc));
        store.setRevenueRouter(address(router)); // the first setting is free
        store.setInvestorApproval(address(approval));
        am.grantRole(Roles.INVESTOR_APPROVAL_OBJECTION_ROLE, address(store), 0);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, address(store), 0);
        catalog.setCommunityActive(true);

        eur = new MockERC20Dec(6);
        router.setSupportedToken(address(eur), true);
        usdc.mint(buyer, 1_000_000e6);
        eur.mint(buyer, 1_000_000e6);
        vm.startPrank(buyer);
        usdc.approve(address(store), type(uint256).max);
        eur.approve(address(store), type(uint256).max);
        vm.stopPrank();
    }

    function _offer(address currency) internal returns (uint256) {
        return catalog.createOffer(
            IStoreCatalog.OfferParams(
                IStoreCatalog.StockType.UNLIMITED, address(0), 0, PRICE, 0, 0, currency, FIXTURE_DELIVERY_ROLE, "ipfs://o"
            ),
            0
        );
    }

    function _buy(uint256 offerId) internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = store.purchase(offerId, "", PRICE);
    }

    function _sell(uint256 offerId) internal returns (uint256 orderId) {
        orderId = _buy(offerId);
        vm.prank(courier);
        store.markOrderDelivered(orderId, _courier(courier));
        vm.warp(block.timestamp + 3 days + 1);
        store.settleOrder(orderId);
    }

    /// @dev A collecting cohort fully owned by `investor`, share 10%
    function _owedCohort() internal returns (uint256 id) {
        id = _round(0, 1000, 1000e6, 100e6, _one());
        _invest(investor, id, 1000e6);
        manager.closeRound(id);
    }

    function _propose(address currency) internal returns (bytes32 key) {
        store.proposeCurrency(currency);
        key = store.pendingCurrency(currency);
    }

    function testOnlyInvestmentCurrencySalesPayCohorts() public {
        store.proposeCurrency(address(eur)); // nobody owed yet: accepted at once
        uint256 id = _owedCohort();
        uint256 inUsdc = _offer(address(0));
        uint256 inEur = _offer(address(eur));

        _sell(inUsdc);
        assertEq(cohortRegistry.getCohort(id).recovered, 10e6, "10% of an investment-currency sale");

        uint256 orderId = _sell(inEur);
        assertEq(store.getOrder(orderId).currency, address(eur));
        assertEq(cohortRegistry.getCohort(id).recovered, 10e6, "other currencies never pay cohorts");
        assertEq(router.treasuryAccrual(address(eur)), PRICE, "no positions: work and treasury both to the treasury");
        assertEq(router.treasuryAccrual(address(usdc)), PRICE - 10e6);
    }

    function testAnOfferDefaultsToTheInvestmentCurrency() public {
        uint256 orderId = _buy(_offer(address(0)));
        assertEq(store.getOrder(orderId).currency, address(usdc));
    }

    function testProposeIsAcceptedAtOnceWithNobodyOwed() public {
        vm.expectEmit(true, false, false, false, address(store));
        emit CurrencyAccepted(address(eur));
        store.proposeCurrency(address(eur));
        assertTrue(store.acceptedCurrency(address(eur)));
        assertEq(store.pendingCurrency(address(eur)), bytes32(0));
        _buy(_offer(address(eur)));
    }

    function testProposeOpensTheInvestorWindowWhileACohortIsOwed() public {
        _owedCohort();
        bytes32 key = _propose(address(eur));
        assertTrue(key != bytes32(0));
        assertFalse(store.acceptedCurrency(address(eur)));
        assertEq(approval.objectionEnd(key), block.timestamp + 7 days, "default window");

        uint256 offerId = _offer(address(eur));
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.CurrencyNotAccepted.selector, address(eur)));
        store.purchase(offerId, "", PRICE);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Window open"));
        store.acceptCurrency(address(eur));
        vm.warp(block.timestamp + 7 days);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Window open"));
        store.acceptCurrency(address(eur));
    }

    function testTheWindowComesFromTheParamController() public {
        _owedCohort();
        StoreParamsMock(address(store.paramController())).setUint256(
            COMMUNITY_ID, store.CURRENCY_OBJECTION_WINDOW(), 3 days
        );
        bytes32 key = _propose(address(eur));
        assertEq(approval.objectionEnd(key), block.timestamp + 3 days);
    }

    function testACohortMajorityBlocksTheCurrency() public {
        uint256 id = _owedCohort();
        bytes32 key = _propose(address(eur));
        vm.prank(investor);
        approval.object(id, key);
        vm.warp(block.timestamp + 7 days + 1);

        // The veto settles the proposal as rejected; it needs a new proposal and window to come back
        store.acceptCurrency(address(eur));
        assertFalse(store.acceptedCurrency(address(eur)));
        assertEq(store.pendingCurrency(address(eur)), bytes32(0));
    }

    function testSilencePassesAfterTheWindow() public {
        _owedCohort();
        _propose(address(eur));
        vm.warp(block.timestamp + 7 days + 1);
        vm.expectEmit(true, false, false, false, address(store));
        emit CurrencyAccepted(address(eur));
        vm.prank(buyer); // anyone
        store.acceptCurrency(address(eur));
        assertTrue(store.acceptedCurrency(address(eur)));
        assertEq(store.pendingCurrency(address(eur)), bytes32(0));

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not proposed"));
        store.acceptCurrency(address(eur));
    }

    function testRemoveCurrencyStopsNewSalesButOpenOrdersSettle() public {
        store.proposeCurrency(address(eur));
        uint256 offerId = _offer(address(eur));
        uint256 open = _buy(offerId);

        vm.expectEmit(true, false, false, false, address(store));
        emit CurrencyRemoved(address(eur));
        store.removeCurrency(address(eur));
        assertFalse(store.acceptedCurrency(address(eur)));

        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.CurrencyNotAccepted.selector, address(eur)));
        store.purchase(offerId, "", PRICE);

        vm.prank(courier);
        store.markOrderDelivered(open, _courier(courier));
        vm.warp(block.timestamp + 3 days + 1);
        store.settleOrder(open);
        assertEq(router.treasuryAccrual(address(eur)), PRICE);

        vm.expectRevert(abi.encodeWithSelector(Marketplace.CurrencyNotAccepted.selector, address(usdc)));
        store.removeCurrency(address(usdc)); // the investment currency is never removed
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid currency"));
        store.proposeCurrency(address(usdc));
    }

    function testReplacingTheRouterNeedsInvestorApprovalWhileOwed() public {
        uint256 id = _owedCohort();
        address next = address(0x7E7);
        vm.expectRevert(abi.encodeWithSelector(Marketplace.InvestorApprovalRequired.selector, next));
        store.setRevenueRouter(next);

        uint8 kind = store.ROUTER_KIND();
        vm.prank(investor);
        approval.approve(id, kind, next);
        vm.expectEmit(false, false, false, true, address(store));
        emit RevenueRouterUpdated(address(router), next);
        store.setRevenueRouter(next);
        assertEq(address(store.revenueRouter()), next);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already set"));
        store.setInvestorApproval(address(0x1));
    }

    function testARefundReturnsTheOrdersCurrency() public {
        store.proposeCurrency(address(eur));
        uint256 orderId = _buy(_offer(address(eur)));
        uint256 eurBefore = eur.balanceOf(buyer);
        uint256 usdcBefore = usdc.balanceOf(buyer);
        vm.warp(block.timestamp + 14 days + 1);
        vm.prank(buyer);
        store.cancelUndeliveredOrder(orderId);
        assertEq(eur.balanceOf(buyer), eurBefore + PRICE);
        assertEq(usdc.balanceOf(buyer), usdcBefore);
        assertEq(eur.balanceOf(address(store)), 0);
    }
}
