// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CohortStack} from "test/mocks/CohortStack.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @notice SHI-292 T5 (integration): a sale on a tagged offer gives that cohort first claim on the investor pool
contract MarketplaceCohortTagTest is CohortStack, StorefrontFixture {
    Marketplace market;
    CommerceDisputes disputes;
    address buyer = makeAddr("buyer");
    address operator = makeAddr("operator");
    uint256 cohortB;

    function setUp() public {
        _deployStack();
        disputes = new CommerceDisputes(address(am), COMMUNITY_ID);
        market = _newStore(address(am), address(disputes), address(router), COMMUNITY_ID, address(usdc));
        market.setCommunityActive(true);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, address(market), 0);

        am.grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, address(this), 0);
        cohortB = manager.createCohort(15_000, 1, TERMS, 0, 0, true);
        cohortRegistry.addInvestment(cohortId, investor, 1_000e6, 1);
        cohortRegistry.addInvestment(cohortB, investor, 1_000e6, 2);

        usdc.mint(buyer, 1_000e6);
        vm.prank(buyer);
        usdc.approve(address(market), type(uint256).max);
    }

    function _sell(uint256 tag) internal {
        uint256 offerId =
            _list(market, 100e6, tag);
        vm.prank(buyer);
        uint256 orderId = market.purchase(offerId, "", type(uint256).max);
        vm.prank(operator);
        market.markOrderDelivered(orderId, _courier(operator));
        vm.warp(block.timestamp + 3 days + 1);
        market.settleOrder(orderId);
    }

    function testTaggedOfferGivesItsCohortFirstClaim() public {
        _sell(cohortB);
        assertEq(cohortRegistry.getCohort(cohortB).recoveredTotal, 100e6);
        assertEq(cohortRegistry.getCohort(cohortId).recoveredTotal, 0);
    }

    function testUntaggedOfferStillSpreadsAcrossCohorts() public {
        _sell(0);
        uint256 a = cohortRegistry.getCohort(cohortId).recoveredTotal;
        uint256 b = cohortRegistry.getCohort(cohortB).recoveredTotal;
        assertEq(a + b, 100e6);
        assertGt(a, 0);
        assertGt(b, 0);
    }
}
