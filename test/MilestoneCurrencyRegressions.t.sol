// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CohortStack} from "test/mocks/CohortStack.sol";
import {MockERC20Dec} from "test/mocks/RouterFixture.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// Regressions found by the SHI-333 independent verifier
contract MilestoneReviewTimeTest is CohortStack {
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");

    function setUp() public {
        _deployStack();
        arbitrator.setCost(1 ether);
    }

    function _funded() internal returns (uint256 id) {
        id = _round(0, 1000, 1000e6, 100e6, _three());
        _invest(alice, id, 600e6);
        _invest(bob, id, 400e6);
        manager.closeRound(id);
    }

    /// S17/S18: time a milestone spends in review (window, objection, jury) moves the next due date out, so an
    /// objection nobody takes to the jury cannot make the next milestone late.
    function testAnObjectionNeverTakenToTheJuryDoesNotMakeTheNextMilestoneLate() public {
        uint256 id = _funded();
        uint64 due2 = manager.dueDate(id, 2);
        vm.warp(manager.dueDate(id, 1) - 1);
        uint256 submittedAt = vm.getBlockTimestamp();
        manager.submitMilestone(id, keccak256("evidence"));
        vm.warp(vm.getBlockTimestamp() + WINDOW - 1);
        vm.prank(alice);
        manager.objectMilestone(id);
        vm.warp(vm.getBlockTimestamp() + 30 days + 1);
        manager.finalizeMilestone(id);
        assertEq(uint8(manager.getMilestone(id, 1).status), uint8(InvestmentCohortManager.MilestoneStatus.MET));

        assertEq(manager.dueDate(id, 2), due2 + (vm.getBlockTimestamp() - submittedAt));
        vm.expectRevert(
            abi.encodeWithSelector(
                InvestmentCohortManager.InvalidMilestoneStatus.selector, InvestmentCohortManager.MilestoneStatus.NONE
            )
        );
        manager.finalizeMilestone(id);
        manager.submitMilestone(id, keccak256("evidence 2"));
        assertEq(uint8(manager.getMilestone(id, 2).status), uint8(InvestmentCohortManager.MilestoneStatus.SUBMITTED));
    }

    /// S17: a milestone never submitted is still late at its (moved) due date
    function testAMilestoneNeverSubmittedIsStillLate() public {
        uint256 id = _funded();
        manager.submitMilestone(id, keccak256("evidence"));
        vm.warp(vm.getBlockTimestamp() + WINDOW + 1);
        manager.finalizeMilestone(id);
        vm.warp(manager.dueDate(id, 2) + 1);
        manager.finalizeMilestone(id);
        assertEq(uint8(manager.getMilestone(id, 2).status), uint8(InvestmentCohortManager.MilestoneStatus.LATE));
    }
}

/// Regressions found by the PR #233 review
contract RoundEdgeCasesTest is CohortStack {
    address alice = makeAddr("alice");

    function setUp() public {
        _deployStack();
        arbitrator.setCost(1 ether);
    }

    /// A small cohort share of a partly released round still collects: no flooring to whole basis points
    function testASmallShareOfAPartlyReleasedRoundStillCollects() public {
        uint256 id = _round(0, 1, 1000e6, 100e6, _three());
        _invest(alice, id, 1000e6);
        manager.closeRound(id); // tranche 0 = 50% released: a 0.5 bps share
        assertEq(cohortRegistry.collectingBps(id), 0); // the display value floors
        _routeSale(1_000_000e6, 0);
        // 1,000,000 * 0.5 bps = 50 USDC
        assertEq(cohortRegistry.getCohort(id).recovered, 50e6);
    }

    /// Reservations round up, so the exact shares cohorts collect never add up past the cap (or the sale)
    function testExactSharesNeverExceedTheCap() public {
        params.setRevenuePolicy(COMMUNITY_ID, 10_000, 5000);
        uint256 a = _round(0, 5000, 3000e6, 100e6, _one());
        _invest(alice, a, 1000e6);
        vm.warp(vm.getBlockTimestamp() + 11 days);
        manager.closeRound(a); // holds 1666.67 bps: reserved as 1667
        assertEq(cohortRegistry.reservedBps(a), 1667);
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.InvestorShareCapExceeded.selector, 10_001, 10_000));
        _round(0, 8334, 1000e6, 100e6, _one());

        uint256 b = _round(0, 8333, 1000e6, 100e6, _one());
        _invest(alice, b, 1000e6);
        manager.closeRound(b);
        _routeSale(1000e6, 0);
        uint256 paid = cohortRegistry.getCohort(a).recovered + cohortRegistry.getCohort(b).recovered;
        assertLe(paid, 1000e6);
    }

    /// A minimum that cannot fund a non-final tranche is refused up front, so close can never be stuck
    function testAMinimumThatCannotFundEveryTrancheIsRefused() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Minimum too small for tranches"));
        _round(0, 1000, 1000e6, 1, _three());
    }

    /// The jury has 90 days; the objectors' 30 days to request it do not shorten that
    function testARulingInTheLastSecondStillCounts() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _three());
        _invest(alice, id, 1000e6);
        manager.closeRound(id);
        manager.submitMilestone(id, keccak256("evidence"));
        vm.prank(alice);
        manager.objectMilestone(id);
        vm.deal(alice, 1 ether);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        vm.prank(alice);
        manager.requestArbitration{value: 1 ether}(id);
        uint256 disputeId = manager.getMilestone(id, 1).disputeId;
        vm.warp(vm.getBlockTimestamp() + 90 days);
        arbitrator.giveRuling(disputeId, 2);
        assertEq(uint8(manager.getMilestone(id, 1).status), uint8(InvestmentCohortManager.MilestoneStatus.NOT_MET));
    }

    /// A ruling that arrives after the arbitration timeout cannot override the community default
    function testALateRulingCountsAsMet() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _three());
        _invest(alice, id, 1000e6);
        manager.closeRound(id);
        manager.submitMilestone(id, keccak256("evidence"));
        vm.prank(alice);
        manager.objectMilestone(id);
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        manager.requestArbitration{value: 1 ether}(id);
        uint256 disputeId = manager.getMilestone(id, 1).disputeId;
        vm.warp(vm.getBlockTimestamp() + 90 days + 1);
        arbitrator.giveRuling(disputeId, 2);
        assertEq(uint8(manager.getMilestone(id, 1).status), uint8(InvestmentCohortManager.MilestoneStatus.MET));
    }
}

contract BlockedCurrencyTest is CohortStack, StorefrontFixture {
    Marketplace store;
    MockERC20Dec eur;

    function setUp() public {
        _deployStack();
        store = _newStore(address(am), address(0), COMMUNITY_ID, address(usdc));
        store.setRevenueRouter(address(router));
        store.setInvestorApproval(address(approval));
        am.grantRole(Roles.INVESTOR_APPROVAL_OBJECTION_ROLE, address(store), 0);
        eur = new MockERC20Dec(6);
        router.setSupportedToken(address(eur), true);
    }

    function _blockedProposal() internal returns (uint256 id) {
        id = _round(0, 1000, 1000e6, 100e6, _one());
        _invest(investor, id, 1000e6);
        manager.closeRound(id);
        store.proposeCurrency(address(eur));
        bytes32 key = store.pendingCurrency(address(eur));
        vm.prank(investor);
        approval.object(id, key);
        vm.warp(vm.getBlockTimestamp() + 7 days + 1);
    }

    /// S8: a vetoed currency is rejected for good; nobody accepts it later without a new proposal and window
    function testAVetoedCurrencyIsRejectedAndCannotBeAcceptedLater() public {
        uint256 id = _blockedProposal();
        vm.expectEmit(true, false, false, false, address(store));
        emit Marketplace.CurrencyRejected(address(eur));
        store.acceptCurrency(address(eur));
        assertFalse(store.acceptedCurrency(address(eur)));
        assertEq(store.pendingCurrency(address(eur)), bytes32(0));

        _routeSale(15_000e6, 0);
        assertEq(uint8(cohortRegistry.getCohort(id).status), uint8(CohortRegistry.Status.ENDED));
        vm.prank(makeAddr("stranger"));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not proposed"));
        store.acceptCurrency(address(eur));
    }

    /// S8: a pending proposal is not overwritten by proposing again
    function testAPendingCurrencyCannotBeProposedAgain() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        _invest(investor, id, 1000e6);
        manager.closeRound(id);
        store.proposeCurrency(address(eur));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already proposed"));
        store.proposeCurrency(address(eur));
    }
}
