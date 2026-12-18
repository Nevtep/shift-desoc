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
