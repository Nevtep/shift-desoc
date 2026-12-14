// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterFixture} from "test/mocks/RouterFixture.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// SHI-281 T2: cohort divisor, pro rata, cap at target, closed cohorts, conservation.
/// Uses the REAL CohortRegistry (the legacy mock hid the divisor mismatch).
contract RevenueRouterCohortMathTest is RouterFixture {
    address internal inv1 = address(0x11);
    address internal inv2 = address(0x22);
    address internal inv3 = address(0x33);

    function setUp() public {
        _deployFixture(6); // USDC-like decimals
        // 100% of each sale to the investor pool; spill leftovers to treasury.
        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 1, 0);
    }

    function _claimable(uint256 id) internal view returns (uint256) {
        return router.getClaimableInvestment(id, address(token));
    }

    function _recovered(uint256 cohortId) internal view returns (uint256) {
        return cohorts.getCohort(cohortId).recoveredTotal;
    }

    function testClaimsEqualPaymentForAnyPriority() public {
        uint32[3] memory prios = [uint32(1), 2, 10];
        for (uint256 i = 0; i < prios.length; i++) {
            uint256 c = _cohort(15_000, prios[i]);
            uint256 t = _invest(c, inv1, 100e6);
            uint256 before = _claimable(t);
            _route(60e6);
            assertApproxEqAbs(_claimable(t) - before, 60e6, 1, "claims must equal the cohort payment");
            // retire this cohort so the next iteration is isolated
            cohorts.setCohortActive(c, false);
        }
    }

    function testClaimsEqualPaymentAfterPartialRecovery() public {
        uint256 c = _cohort(15_000, 3);
        uint256 t = _invest(c, inv1, 100e6);
        _route(50e6);
        _route(50e6);
        assertEq(_recovered(c), 100e6);
        assertApproxEqAbs(_claimable(t), 100e6, 2, "no overpay, no stranded funds");
    }

    function testTwoCohortsSumOfClaimsEqualsDistributed() public {
        uint256 c1 = _cohort(15_000, 1);
        uint256 c2 = _cohort(20_000, 5);
        uint256 t1 = _invest(c1, inv1, 100e6);
        uint256 t2 = _invest(c2, inv2, 300e6);
        _route(200e6);
        uint256 distributed = _recovered(c1) + _recovered(c2);
        assertGt(distributed, 0);
        assertApproxEqAbs(_claimable(t1) + _claimable(t2), distributed, 2);
        assertApproxEqAbs(_claimable(t1), _recovered(c1), 1);
        assertApproxEqAbs(_claimable(t2), _recovered(c2), 1);
    }

    function testProRataByWeightInEitherOrder() public {
        uint256 c = _cohort(15_000, 1);
        uint256 tBig = _invest(c, inv1, 300e6);
        uint256 tSmall = _invest(c, inv2, 100e6);
        _route(80e6);
        assertApproxEqAbs(_claimable(tSmall), 20e6, 1);
        assertApproxEqAbs(_claimable(tBig), 60e6, 1);
    }

    function testPaymentNeverExceedsUnrecoveredTarget() public {
        uint256 c = _cohort(10_000, 1); // target = invested
        uint256 t = _invest(c, inv1, 100e6);
        _route(500e6);
        assertEq(_recovered(c), 100e6, "cohort capped at its target");
        assertApproxEqAbs(_claimable(t), 100e6, 1);
        // the excess follows the spillover policy (treasury here)
        assertEq(router.treasuryAccrual(address(token)), 400e6);
        assertFalse(cohorts.isCohortActive(c));
    }

    function testHighPriorityCohortCannotOvershootNextToOthers() public {
        uint256 c1 = _cohort(10_000, 10);
        uint256 c2 = _cohort(10_000, 1);
        _invest(c1, inv1, 100e6);
        _invest(c2, inv2, 100e6);
        _route(1_000e6);
        assertLe(_recovered(c1), 100e6);
        assertLe(_recovered(c2), 100e6);
    }

    function testCohortClosedToNewMoneyAfterFirstRecovery() public {
        uint256 c = _cohort(15_000, 1);
        _invest(c, inv1, 100e6);
        _route(10e6);
        uint256 late = sbt.mintInvestmentToken(inv2, COMMUNITY_ID, c);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cohort closed to new investment"));
        cohorts.addInvestment(c, inv2, 50e6, late);
    }

    function testFuzzConservationLaw(uint96 amount, uint16 tBps, uint16 pBps, uint8 target, uint16 split, uint96 invA, uint96 invB)
        public
    {
        tBps = uint16(bound(tBps, 0, 10_000));
        pBps = uint16(bound(pBps, 0, 10_000 - tBps));
        target = uint8(bound(target, 0, 2));
        split = uint16(bound(split, 0, 10_000));
        amount = uint96(bound(amount, 1, 1e15));
        params.setRevenuePolicy(COMMUNITY_ID, tBps, pBps, target, split);

        uint256 a = sbt.mintPosition(inv3, COMMUNITY_ID, 700);
        router.registerPosition(a);
        uint256 c1 = _cohort(15_000, 2);
        uint256 c2 = _cohort(12_000, 7);
        uint256 t1 = _invest(c1, inv1, bound(invA, 1e6, 1e12));
        uint256 t2 = _invest(c2, inv2, bound(invB, 1e6, 1e12));

        _route(amount);

        uint256 owed = _claimable(t1) + _claimable(t2) + router.getClaimablePosition(a, address(token))
            + router.treasuryAccrual(address(token));
        uint256 bal = token.balanceOf(address(router));
        assertEq(bal, amount);
        assertLe(owed, bal, "never promise more than the balance");
        assertLe(bal - owed, 8, "dust bound: one routing, 3 claimants");
    }
}
