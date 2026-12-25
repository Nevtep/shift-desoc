// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterFixture} from "test/mocks/RouterFixture.sol";

/// SHI-281 T1: position accounting (late registration, claim requires registration,
/// unregister settles, idempotent claims).
contract RevenueRouterPositionsTest is RouterFixture {
    address internal alice = address(0xA1);
    address internal bob = address(0xB0B);

    function setUp() public {
        _deployFixture(18);
        // 100% of every sale to the positions pool.
        params.setRevenuePolicy(COMMUNITY_ID, 10_000, 10_000);
    }

    function _claim(uint256 id, address who) internal returns (uint256 got) {
        uint256 before = token.balanceOf(who);
        vm.prank(who);
        router.claimPosition(id, address(token), who);
        got = token.balanceOf(who) - before;
    }

    function testLatePositionClaimsOnlyRevenueAfterRegistration() public {
        uint256 a = sbt.mintPosition(alice, COMMUNITY_ID, 100);
        uint256 b = sbt.mintPosition(bob, COMMUNITY_ID, 300);
        router.registerPosition(a);
        _route(1000e18);

        router.registerPosition(b);
        assertEq(router.getClaimablePosition(b, address(token)), 0, "late position must start at 0");

        _route(1000e18);
        // second sale: alice 25%, bob 75%; alice also holds the whole first sale
        assertEq(router.getClaimablePosition(b, address(token)), 750e18);
        assertEq(router.getClaimablePosition(a, address(token)), 1000e18 + 250e18);

        assertEq(_claim(b, bob), 750e18);
        assertEq(_claim(a, alice), 1250e18);
    }

    function testNeverRegisteredPositionCannotClaim() public {
        uint256 a = sbt.mintPosition(alice, COMMUNITY_ID, 100);
        uint256 ghost = sbt.mintPosition(bob, COMMUNITY_ID, 100);
        router.registerPosition(a);
        _route(1000e18);

        assertEq(router.getClaimablePosition(ghost, address(token)), 0);
        assertEq(_claim(ghost, bob), 0);
        assertEq(_claim(a, alice), 1000e18);
    }

    function testUnregisteredPositionStopsAccruingButKeepsOwed() public {
        uint256 a = sbt.mintPosition(alice, COMMUNITY_ID, 100);
        uint256 b = sbt.mintPosition(bob, COMMUNITY_ID, 100);
        router.registerPosition(a);
        router.registerPosition(b);
        _route(1000e18); // 500 each

        router.unregisterPosition(a);
        assertEq(router.getClaimablePosition(a, address(token)), 500e18, "owed stays claimable");

        _route(1000e18); // only bob is registered now
        assertEq(router.getClaimablePosition(a, address(token)), 500e18, "nothing accrues after unregister");
        assertEq(router.getClaimablePosition(b, address(token)), 1500e18);

        assertEq(_claim(a, alice), 500e18);
        assertEq(_claim(a, alice), 0, "second claim pays zero");
        assertEq(_claim(b, bob), 1500e18);
    }

    function testReRegisterSnapshotsCurrentIndex() public {
        uint256 a = sbt.mintPosition(alice, COMMUNITY_ID, 100);
        router.registerPosition(a);
        _route(1000e18);
        router.unregisterPosition(a);
        _route(1000e18); // nobody registered: goes to treasury, never to alice

        router.registerPosition(a);
        assertEq(router.getClaimablePosition(a, address(token)), 1000e18, "only the first sale is owed");
        _route(500e18);
        assertEq(router.getClaimablePosition(a, address(token)), 1500e18);
        assertEq(_claim(a, alice), 1500e18);
    }

    function testClaimIsIdempotent() public {
        uint256 a = sbt.mintPosition(alice, COMMUNITY_ID, 100);
        router.registerPosition(a);
        _route(1000e18);
        assertEq(_claim(a, alice), 1000e18);
        uint256 bal = token.balanceOf(address(router));
        assertEq(_claim(a, alice), 0);
        assertEq(token.balanceOf(address(router)), bal);
    }

    function testFuzzLatePositionNeverEarnsHistory(uint96 first, uint96 second, uint16 pa, uint16 pb) public {
        first = uint96(bound(first, 1e6, 1e24));
        second = uint96(bound(second, 1e6, 1e24));
        uint32 pointsA = uint32(bound(pa, 1, 60_000));
        uint32 pointsB = uint32(bound(pb, 1, 60_000));
        uint256 a = sbt.mintPosition(alice, COMMUNITY_ID, pointsA);
        uint256 b = sbt.mintPosition(bob, COMMUNITY_ID, pointsB);
        router.registerPosition(a);
        _route(first);
        router.registerPosition(b);
        _route(second);

        uint256 claimB = router.getClaimablePosition(b, address(token));
        uint256 expectedB = (uint256(second) * pointsB) / (uint256(pointsA) + pointsB);
        assertApproxEqAbs(claimB, expectedB, 2);
        assertLe(
            router.getClaimablePosition(a, address(token)) + claimB,
            uint256(first) + uint256(second),
            "never overpay"
        );
    }

    /// One position of 3 points and three sales of 1 unit: each index increment floors, and the accumulated index
    /// lets the position claim 2 of the 3 units. The dust is never credited to the treasury as well.
    function testIndexRoundingDustIsNeverOwedTwice() public {
        uint256 a = sbt.mintPosition(alice, COMMUNITY_ID, 3);
        router.registerPosition(a);
        _route(1);
        _route(1);
        _route(1);
        uint256 owed = router.treasuryAccrual(address(token)) + router.getClaimablePosition(a, address(token));
        assertLe(owed, token.balanceOf(address(router)), "the router never owes more than it holds");
    }
}
