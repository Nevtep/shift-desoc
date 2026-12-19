// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {RouterFixture} from "test/mocks/RouterFixture.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";

/// SHI-281 T3/T4: withdrawTreasury never touches worker or investor entitlements (N-08).
contract RevenueRouterTreasuryTest is RouterFixture {
    address internal worker = address(0xA1);
    address internal investor = address(0x11);

    function setUp() public {
        _deployFixture(6);
        params.setRevenuePolicy(COMMUNITY_ID, 10_000, 6000); // positions take 60% of what investors leave
    }

    function _setup() internal returns (uint256 pos, uint256 inv) {
        pos = sbt.mintPosition(worker, COMMUNITY_ID, 100);
        router.registerPosition(pos);
        (, inv) = _collectingCohort(5000, 15_000, investor, 1000e6);
        _route(1000e6); // 500 cohort, then 300 positions and 200 treasury
    }

    function testWithdrawMaxLeavesEveryEntitlementClaimable() public {
        (uint256 pos, uint256 inv) = _setup();
        uint256 accrual = router.treasuryAccrual(address(token));
        assertEq(accrual, 200e6);

        vm.prank(treasury);
        router.withdrawTreasury(address(token), accrual, treasury);
        assertEq(token.balanceOf(treasury), 200e6);

        vm.prank(worker);
        router.claimPosition(pos, address(token), worker);
        vm.prank(investor);
        router.claimInvestment(inv, address(token), investor);
        assertEq(token.balanceOf(worker), 300e6);
        assertEq(token.balanceOf(investor), 500e6);
        assertLe(token.balanceOf(address(router)), 2, "only dust remains");
    }

    function testWithdrawAboveAccrualReverts() public {
        _setup();
        vm.prank(treasury);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientBalance.selector, address(router), 200e6 + 1, 200e6));
        router.withdrawTreasury(address(token), 200e6 + 1, treasury);
    }

    function testOnlyTreasuryCanWithdraw() public {
        _setup();
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(this)));
        router.withdrawTreasury(address(token), 1, address(this));
    }

    function testWithdrawEmitsWithdrawnNotAllocated() public {
        _setup();
        vm.recordLogs();
        vm.prank(treasury);
        router.withdrawTreasury(address(token), 50e6, treasury);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 allocated = keccak256("TreasuryAllocated(uint256,address,uint256)");
        bytes32 withdrawn = keccak256("TreasuryWithdrawn(uint256,address,uint256,address)");
        bool sawWithdrawn;
        for (uint256 i = 0; i < logs.length; i++) {
            assertTrue(logs[i].topics[0] != allocated, "must not re-emit TreasuryAllocated");
            if (logs[i].topics[0] == withdrawn) sawWithdrawn = true;
        }
        assertTrue(sawWithdrawn);
    }

    function testRouteEventsUnchanged() public {
        vm.recordLogs();
        _setup();
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 allocated = keccak256("TreasuryAllocated(uint256,address,uint256)");
        uint256 n;
        for (uint256 i = 0; i < logs.length; i++) {
            if (logs[i].topics[0] == allocated) n++;
        }
        assertEq(n, 1, "routeRevenue still emits TreasuryAllocated once");
    }
}
