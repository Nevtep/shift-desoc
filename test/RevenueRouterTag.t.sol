// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {RouterFixture} from "test/mocks/RouterFixture.sol";

/// SHI-292 T1: `cohortTag` directs the investor-pool share to one cohort first.
contract RevenueRouterTagTest is RouterFixture {
    address internal invA = address(0x11);
    address internal invB = address(0x22);
    uint256 internal cA;
    uint256 internal cB;
    uint256 internal tA;
    uint256 internal tB;

    event TaggedRevenueRouted(
        uint256 indexed communityId,
        address indexed token,
        uint256 cohortTag,
        uint256 toTagged,
        uint256 toOthers,
        bool applied
    );

    function setUp() public {
        _deployFixture(6);
        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 1, 0); // pool = whole sale, spill to treasury
        cA = _cohort(15_000, 1); // target 150
        cB = _cohort(15_000, 1); // target 150
        tA = _invest(cA, invA, 100e6);
        tB = _invest(cB, invB, 100e6);
    }

    function _rec(uint256 id) internal view returns (uint256) {
        return cohorts.getCohort(id).recoveredTotal;
    }

    function testTaggedSalePaysTaggedCohortFirst() public {
        _routeTagged(100e6, cA);
        assertEq(_rec(cA), 100e6);
        assertEq(_rec(cB), 0);
    }

    function testTagAboveUnrecoveredSpillsToOthers() public {
        _routeTagged(250e6, cA);
        assertEq(_rec(cA), 150e6, "A capped at its target");
        assertEq(_rec(cB), 100e6, "B gets the rest");
        assertEq(router.treasuryAccrual(address(token)), 0);
        assertApproxEqAbs(router.getClaimableInvestment(tB, address(token)), 100e6, 1);
    }

    function testExcessBeyondEveryTargetFollowsSpilloverPolicy() public {
        _routeTagged(1000e6, cA);
        assertEq(_rec(cA), 150e6);
        assertEq(_rec(cB), 150e6);
        assertEq(router.treasuryAccrual(address(token)), 700e6);
    }

    function testTagAfterCohortCompletedBehavesUntagged() public {
        _routeTagged(150e6, cA); // completes A
        assertFalse(cohorts.isCohortActive(cA));
        _routeTagged(100e6, cA);
        assertEq(_rec(cB), 100e6);
    }

    function testInvalidTagsAreIgnoredNeverRevert() public {
        cohorts.setCohortActive(cB, false);
        uint256 inactive = cB;
        uint256[3] memory bad = [uint256(999), inactive, type(uint256).max];
        for (uint256 i = 0; i < bad.length; i++) {
            uint256 before = _rec(cA);
            vm.expectEmit(true, true, false, true, address(router));
            emit TaggedRevenueRouted(COMMUNITY_ID, address(token), bad[i], 0, 10e6, false);
            _routeTagged(10e6, bad[i]);
            assertEq(_rec(cA) - before, 10e6, "treated as untagged: only active cohort A");
        }
    }

    function testTaggedEventReportsSplit() public {
        vm.expectEmit(true, true, false, true, address(router));
        emit TaggedRevenueRouted(COMMUNITY_ID, address(token), cA, 150e6, 50e6, true);
        _routeTagged(200e6, cA);
    }

    function testTagZeroEqualsUntaggedOverload() public {
        uint256 snap = vm.snapshotState();
        _route(120e6);
        uint256 a1 = _rec(cA);
        uint256 b1 = _rec(cB);
        vm.revertToState(snap);
        _routeTagged(120e6, 0);
        assertEq(_rec(cA), a1);
        assertEq(_rec(cB), b1);
    }

    function testNoActiveCohortsFollowsSpilloverTarget() public {
        cohorts.setCohortActive(cA, false);
        cohorts.setCohortActive(cB, false);
        uint256 pos = sbt.mintPosition(address(0xA1), COMMUNITY_ID, 100);
        router.registerPosition(pos);

        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 1, 0); // treasury
        _routeTagged(100e6, cA);
        assertEq(router.treasuryAccrual(address(token)), 100e6);

        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 0, 0); // positions
        _routeTagged(100e6, cA);
        assertEq(router.getClaimablePosition(pos, address(token)), 100e6);

        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 2, 4000); // split 40% treasury
        _routeTagged(100e6, cA);
        assertEq(router.treasuryAccrual(address(token)), 140e6);
        assertEq(router.getClaimablePosition(pos, address(token)), 160e6);
    }

    function testTagNeverChangesTreasuryOrPositionsShares() public {
        params.setRevenuePolicy(COMMUNITY_ID, 1000, 2000, 1, 0);
        uint256 pos = sbt.mintPosition(address(0xA1), COMMUNITY_ID, 100);
        router.registerPosition(pos);
        uint256 snap = vm.snapshotState();
        _routeTagged(1000e6, 0);
        uint256 treas = router.treasuryAccrual(address(token));
        uint256 posClaim = router.getClaimablePosition(pos, address(token));
        vm.revertToState(snap);
        _routeTagged(1000e6, cB);
        assertEq(router.treasuryAccrual(address(token)), treas);
        assertEq(router.getClaimablePosition(pos, address(token)), posClaim);
    }

    function testFuzzTaggedConservation(uint96 amount, uint8 tagPick, uint16 tBps, uint16 pBps, uint8 target) public {
        tBps = uint16(bound(tBps, 0, 10_000));
        pBps = uint16(bound(pBps, 0, 10_000 - tBps));
        params.setRevenuePolicy(COMMUNITY_ID, tBps, pBps, uint8(bound(target, 0, 2)), 3000);
        amount = uint96(bound(amount, 1, 1e13));
        uint256 pos = sbt.mintPosition(address(0xA1), COMMUNITY_ID, 100);
        router.registerPosition(pos);
        uint256 tag = tagPick % 3 == 0 ? 0 : (tagPick % 3 == 1 ? cA : 777);
        _routeTagged(amount, tag);

        uint256 owed = router.treasuryAccrual(address(token)) + router.getClaimablePosition(pos, address(token))
            + router.getClaimableInvestment(tA, address(token)) + router.getClaimableInvestment(tB, address(token));
        uint256 bal = token.balanceOf(address(router));
        assertEq(bal, amount);
        assertLe(owed, bal);
        assertLe(bal - owed, 8);
        assertLe(_rec(cA), 150e6);
        assertLe(_rec(cB), 150e6);
    }
}
