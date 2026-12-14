// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterFixture} from "test/mocks/RouterFixture.sol";

/// SHI-292 T2: COHORT_PRIORITY_SCHEME is read by the router.
contract RevenueRouterSchemeTest is RouterFixture {
    uint256 internal cA;
    uint256 internal cB;

    function setUp() public {
        _deployFixture(6);
        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 1, 0);
        cA = _cohort(60_000, 1); // target 600, priority 1
        cB = _cohort(60_000, 5); // target 600, priority 5
        _invest(cA, address(0x11), 100e6);
        _invest(cB, address(0x22), 100e6);
    }

    function _rec(uint256 id) internal view returns (uint256) {
        return cohorts.getCohort(id).recoveredTotal;
    }

    function testUnsetSchemeIsUnweighted() public {
        _route(120e6);
        assertEq(_rec(cA), 60e6);
        assertEq(_rec(cB), 60e6);
    }

    function testScheme0IsUnweighted() public {
        params.setCohortParams(COMMUNITY_ID, 10, 0);
        _route(120e6);
        assertEq(_rec(cA), 60e6);
        assertEq(_rec(cB), 60e6);
    }

    function testScheme1UsesPriorityWeights() public {
        params.setCohortParams(COMMUNITY_ID, 10, 1);
        _route(120e6);
        assertEq(_rec(cA), 20e6);
        assertEq(_rec(cB), 100e6);
    }

    function testSchemesAgreeWhenAllPrioritiesAreOne() public {
        uint256 c1 = _cohort(60_000, 1);
        uint256 c2 = _cohort(60_000, 1);
        cohorts.setCohortActive(cA, false);
        cohorts.setCohortActive(cB, false);
        _invest(c1, address(0x33), 100e6);
        _invest(c2, address(0x44), 300e6);
        uint256 snap = vm.snapshotState();
        params.setCohortParams(COMMUNITY_ID, 10, 0);
        _route(80e6);
        uint256 r1 = _rec(c1);
        uint256 r2 = _rec(c2);
        vm.revertToState(snap);
        params.setCohortParams(COMMUNITY_ID, 10, 1);
        _route(80e6);
        assertEq(_rec(c1), r1);
        assertEq(_rec(c2), r2);
        assertEq(r1, 20e6);
    }
}
