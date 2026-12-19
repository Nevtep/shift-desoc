// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterFixture, MockERC20Dec} from "test/mocks/RouterFixture.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @notice SHI-333 S1, S4, S6, S25: investors are paid first in the investment currency, capped at what each
///         cohort may be paid now; WORK_SHARE_BPS splits the rest between positions and the treasury.
contract RevenueRouterCohortTest is RouterFixture {
    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);
    address internal worker = address(0x3011);
    address internal worker2 = address(0x3012);

    event CohortsAllocated(uint256 indexed communityId, address indexed token, uint256 amount);
    event PositionsAllocated(uint256 indexed communityId, address indexed token, uint256 amount, uint256 indexAfter);
    event TreasuryAllocated(uint256 indexed communityId, address indexed token, uint256 amount);
    event SuspendedShareToTreasury(uint256 indexed communityId, address indexed token, uint256 amount);

    function setUp() public {
        _deployFixture(6);
        params.setRevenuePolicy(COMMUNITY_ID, 5000, 5000);
    }

    function _recovered(uint256 id) internal view returns (uint256) {
        return cohorts.getCohort(id).recovered;
    }

    function _position(address who, uint32 points) internal returns (uint256 id) {
        id = sbt.mintPosition(who, COMMUNITY_ID, points);
        router.registerPosition(id);
    }

    function testInvestmentCurrencyPaysTheCohortShareOfTheSale() public {
        (uint256 id,) = _collectingCohort(2000, 15_000, alice, 1000e6);
        vm.expectEmit(true, true, false, true, address(router));
        emit CohortsAllocated(COMMUNITY_ID, address(token), 200e6);
        _route(1000e6);
        assertEq(_recovered(id), 200e6);
        assertEq(router.cohortIndex(id, address(token)), (200e6 * 1e18) / 1000e6);
        // No positions: the whole rest is the treasury's
        assertEq(router.treasuryAccrual(address(token)), 800e6);
    }

    function testCohortPaymentIsCappedAtWhatItMayBePaidNow() public {
        (uint256 id,) = _collectingCohort(2000, 15_000, alice, 1000e6);
        _route(1000e6); // 200 paid, 1300 still payable
        _route(10_000e6); // 20% would be 2000: capped at 1300
        assertEq(_recovered(id), 1500e6);
        assertEq(uint8(cohorts.getCohort(id).status), uint8(CohortRegistry.Status.ENDED));
        assertEq(router.treasuryAccrual(address(token)), 800e6 + 8700e6);

        // A recovered cohort takes nothing more: its share goes back to work and treasury
        _route(1000e6);
        assertEq(_recovered(id), 1500e6);
        assertEq(router.treasuryAccrual(address(token)), 9500e6 + 1000e6);
    }

    function testACohortCollectsOnlyOnWhatWasReleased() public {
        uint256 id = _cohort(0, 2000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 0);
        _route(1000e6);
        assertEq(_recovered(id), 0, "nothing released, nothing collected");

        cohorts.release(id, 500e6);
        _route(1000e6);
        assertEq(_recovered(id), 100e6, "half released, half the share");
        _route(10_000e6);
        assertEq(_recovered(id), 750e6, "capped at the return target on the released half");
    }

    function testAProjectSalePaysThatProjectsCohortsAndTheGeneralOnes() public {
        (uint256 general,) = _collectingCohort(1000, 15_000, alice, 1000e6);
        uint256 project = _cohort(7, 2000, 15_000, 1000e6);
        _invest(project, bob, 1000e6);
        _close(project, 1000e6);

        _routeProject(1000e6, 7);
        assertEq(_recovered(general), 100e6);
        assertEq(_recovered(project), 200e6);

        _route(1000e6); // untagged sale: project cohorts skipped
        assertEq(_recovered(general), 200e6);
        assertEq(_recovered(project), 200e6);

        _routeProject(1000e6, 8); // another project's sale
        assertEq(_recovered(general), 300e6);
        assertEq(_recovered(project), 200e6);
    }

    function testOtherCurrenciesSkipCohorts() public {
        (uint256 id,) = _collectingCohort(2000, 15_000, alice, 1000e6);
        uint256 pos = _position(worker, 100);
        MockERC20Dec eur = new MockERC20Dec(6);
        router.setSupportedToken(address(eur), true);
        eur.mint(distributor, 1000e6);
        vm.startPrank(distributor);
        eur.approve(address(router), type(uint256).max);
        vm.expectEmit(true, true, false, true, address(router));
        emit CohortsAllocated(COMMUNITY_ID, address(eur), 0);
        router.routeRevenue(address(eur), 1000e6, 0);
        vm.stopPrank();

        assertEq(_recovered(id), 0);
        assertEq(router.getClaimablePosition(pos, address(eur)) + router.treasuryAccrual(address(eur)), 1000e6);
        assertEq(router.treasuryAccrual(address(eur)), 500e6);
        assertEq(router.cohortIndex(id, address(eur)), 0);
    }

    function testTheRestIsSplitByTheWorkShare() public {
        (uint256 id,) = _collectingCohort(2000, 15_000, alice, 1000e6);
        uint256 pos = _position(worker, 100);
        params.setRevenuePolicy(COMMUNITY_ID, 5000, 6000);
        vm.expectEmit(true, true, false, true, address(router));
        emit TreasuryAllocated(COMMUNITY_ID, address(token), 320e6);
        _route(1000e6);
        assertEq(_recovered(id), 200e6);
        assertEq(router.getClaimablePosition(pos, address(token)), 480e6);
        assertEq(router.treasuryAccrual(address(token)), 320e6);
    }

    function testWithNoPositionsTheWorkPartGoesToTheTreasury() public {
        _collectingCohort(2000, 15_000, alice, 1000e6);
        params.setRevenuePolicy(COMMUNITY_ID, 5000, 10_000);
        _route(1000e6);
        assertEq(router.treasuryAccrual(address(token)), 800e6);
        assertEq(router.positionsIndex(address(token)), 0);
    }

    function testSuspendedPositionsShareStillGoesToTheTreasury() public {
        _collectingCohort(2000, 15_000, alice, 1000e6);
        uint256 a = _position(worker, 100);
        uint256 b = _position(worker2, 100);
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = router.suspendPosition.selector;
        am.setTargetFunctionRole(address(router), sel, Roles.REVENUE_ROUTER_SANCTIONS_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_SANCTIONS_ROLE, address(this), 0);
        router.suspendPosition(b);

        vm.expectEmit(true, true, false, true, address(router));
        emit SuspendedShareToTreasury(COMMUNITY_ID, address(token), 200e6);
        _route(1000e6); // 200 cohort, 400 work (200 of it suspended), 400 treasury
        assertEq(router.getClaimablePosition(a, address(token)), 200e6);
        assertEq(router.getClaimablePosition(b, address(token)), 0);
        assertEq(router.treasuryAccrual(address(token)), 600e6);
    }

    function testInvestorsClaimProRataToTheirCommitment() public {
        uint256 id = _cohort(0, 2000, 15_000, 1000e6);
        uint256 ta = _invest(id, alice, 300e6);
        uint256 tb = _invest(id, bob, 700e6);
        _close(id, 1000e6);
        _route(1000e6); // 200 to the cohort

        assertEq(router.getClaimableInvestment(ta, address(token)), 60e6);
        assertEq(router.getClaimableInvestment(tb, address(token)), 140e6);
        vm.prank(alice);
        router.claimInvestment(ta, address(token), alice);
        vm.prank(bob);
        router.claimInvestment(tb, address(token), bob);
        assertEq(token.balanceOf(alice), 60e6);
        assertEq(token.balanceOf(bob), 140e6);
        assertEq(router.getClaimableInvestment(ta, address(token)), 0);
    }

    /// @dev Nothing is created: cohorts + positions + treasury never exceed the sale, and only index dust is lost
    function testFuzzRoutingConservesTheSale(uint256 amount, uint16 work, uint32 p1, uint32 p2, uint16 releasePct)
        public
    {
        amount = bound(amount, 1, 1e15);
        work = uint16(bound(work, 0, 10_000));
        p1 = uint32(bound(p1, 1, 1e6));
        p2 = uint32(bound(p2, 1, 1e6));
        releasePct = uint16(bound(releasePct, 0, 100));
        params.setRevenuePolicy(COMMUNITY_ID, 5000, work);

        (uint256 c1,) = _collectingCohort(1500, 12_000, alice, 777e6);
        uint256 c2 = _cohort(3, 2500, 20_000, 1000e6);
        _invest(c2, bob, 1000e6);
        _close(c2, (1000e6 * uint256(releasePct)) / 100);
        uint256 a = _position(worker, p1);
        uint256 b = _position(worker2, p2);

        _routeProject(amount, 3);

        uint256 toCohorts = _recovered(c1) + _recovered(c2);
        uint256 toPositions = router.getClaimablePosition(a, address(token)) + router.getClaimablePosition(b, address(token));
        uint256 toTreasury = router.treasuryAccrual(address(token));
        uint256 sum = toCohorts + toPositions + toTreasury;
        assertLe(sum, amount, "never more than the sale");
        assertLe(amount - sum, 2, "only index rounding dust, at most one unit per position");
        assertEq(token.balanceOf(address(router)), amount);
    }
}
