// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CohortStack} from "test/mocks/CohortStack.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice SHI-333 S10-S19: rounds escrow, close, refunds, milestones and the ERC-792 jury
contract InvestmentCohortManagerTest is CohortStack {
    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");
    address internal anyone = makeAddr("anyone");

    event Invested(uint256 indexed cohortId, address indexed investor, uint256 indexed tokenId, uint256 amount);
    event TrancheReleased(uint256 indexed cohortId, uint256 indexed tranche, uint256 amount, address treasury);
    event MilestoneSubmitted(uint256 indexed cohortId, uint256 indexed tranche, bytes32 evidenceHash, uint64 windowEnd);
    event MilestoneResolved(
        uint256 indexed cohortId, uint256 indexed tranche, InvestmentCohortManager.MilestoneStatus status
    );
    event RefundOpened(uint256 indexed cohortId);
    event Withdrawn(uint256 indexed cohortId, address indexed investor, uint256 amount);

    function setUp() public {
        _deployStack();
        arbitrator.setCost(1 ether);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    /// @dev Three tranches (50/30/20), target 1000 fully raised by alice (600) and bob (400), closed: 500 released
    function _funded() internal returns (uint256 id) {
        id = _round(0, 1000, 1000e6, 100e6, _three());
        _invest(alice, id, 600e6);
        _invest(bob, id, 400e6);
        vm.prank(anyone);
        manager.closeRound(id);
    }

    function _status(uint256 id, uint256 k) internal view returns (InvestmentCohortManager.MilestoneStatus) {
        return manager.getMilestone(id, k).status;
    }

    function _due(uint256 id, uint256 k) internal view returns (uint64) {
        (InvestmentCohortManager.RoundTerms memory t,,,,,) = manager.getRound(id);
        return t.dueDates[k - 1];
    }

    function _submit(uint256 id) internal {
        manager.submitMilestone(id, keccak256("evidence"));
    }

    function _passWindow() internal {
        vm.warp(block.timestamp + WINDOW + 1);
    }

    function _objectAndRequest(uint256 id) internal returns (uint256 disputeId) {
        vm.prank(alice);
        manager.objectMilestone(id);
        vm.deal(alice, 1 ether);
        vm.prank(alice);
        manager.requestArbitration{value: 1 ether}(id);
        disputeId = manager.getMilestone(id, 1).disputeId;
    }

    function _withdraw(address who, uint256 id) internal returns (uint256 got) {
        uint256 before = usdc.balanceOf(who);
        vm.prank(who);
        manager.withdraw(id);
        got = usdc.balanceOf(who) - before;
    }

    function _endedAt(uint256 tokenId) internal view returns (uint64) {
        return sbt.getTokenData(tokenId).endedAt;
    }

    function _assertRefundsOpenWithUnreleased(uint256 id) internal {
        (,,, bool refundOpen,,) = manager.getRound(id);
        assertTrue(refundOpen);
        assertTrue(cohortRegistry.getCohort(id).releasesStopped);
        assertEq(_withdraw(alice, id), 300e6, "600 of 1000 of the 500 not released");
        assertEq(_withdraw(bob, id), 200e6);
        assertEq(manager.escrowOf(id), 0);
        assertEq(usdc.balanceOf(address(manager)), 0);
        // A partial refund keeps the investment collecting on the released part
        assertEq(_endedAt(manager.tokensOf(id, alice)[0]), 0);
        assertEq(cohortRegistry.owedTotal(id), 750e6);
    }

    /*//////////////////////////////////////////////////////////////
                                  ROUNDS
    //////////////////////////////////////////////////////////////*/

    function testInvestEscrowsTheMoneyAndMintsTheSbtAtInvestment() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        usdc.mint(alice, 400e6);
        bytes32 h = cohortRegistry.getCohort(id).termsHash;
        vm.startPrank(alice);
        usdc.approve(address(manager), 400e6);
        vm.expectEmit(true, true, false, true, address(manager));
        emit Invested(id, alice, 1, 400e6);
        uint256 tokenId = manager.invest(id, 400e6, h, "");
        vm.stopPrank();

        assertEq(usdc.balanceOf(address(manager)), 400e6);
        assertEq(usdc.balanceOf(safe), 0, "nothing reaches the community before close");
        assertEq(sbt.ownerOf(tokenId), alice);
        ValuableActionSBT.TokenData memory d = sbt.getTokenData(tokenId);
        assertEq(uint8(d.kind), uint8(ValuableActionSBT.TokenKind.INVESTMENT));
        assertEq(d.cohortId, id);
        assertEq(d.weight, 400e6);
        assertEq(cohortRegistry.investedBy(id, alice), 400e6);
        assertEq(cohortRegistry.getInvestmentAmountByToken(tokenId), 400e6);
        assertEq(manager.tokensOf(id, alice).length, 1);
        assertEq(manager.escrowOf(id), 400e6);
    }

    function testInvestRejectsWrongTermsAndAmountsAboveTheTarget() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        usdc.mint(alice, 2000e6);
        vm.startPrank(alice);
        usdc.approve(address(manager), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Terms mismatch"));
        manager.invest(id, 100e6, keccak256("other terms"), "");
        bytes32 h = cohortRegistry.getCohort(id).termsHash;
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Above target"));
        manager.invest(id, 1000e6 + 1, h, "");
        vm.stopPrank();
    }

    function testNobodyClosesBeforeTargetOrDeadline() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        _invest(alice, id, 500e6);
        vm.warp(block.timestamp + 10 days);
        vm.prank(anyone);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Round still open"));
        manager.closeRound(id);
        assertEq(usdc.balanceOf(safe), 0);
    }

    function testAnyoneClosesOnceTheTargetIsReached() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        _invest(alice, id, 1000e6);
        vm.expectEmit(true, true, false, true, address(manager));
        emit TrancheReleased(id, 0, 1000e6, safe);
        vm.prank(anyone);
        manager.closeRound(id);

        assertEq(uint8(cohortRegistry.getCohort(id).status), uint8(CohortRegistry.Status.COLLECTING));
        assertEq(usdc.balanceOf(safe), 1000e6, "a direct investment is released whole at close");
        assertEq(cohortRegistry.collectingBps(id), 1000);
        assertEq(manager.escrowOf(id), 0);
    }

    function testAnyoneClosesAfterTheDeadlineAboveTheMinimum() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        _invest(alice, id, 600e6);
        vm.warp(block.timestamp + 10 days + 1);

        usdc.mint(bob, 1e6);
        bytes32 h = cohortRegistry.getCohort(id).termsHash;
        vm.startPrank(bob);
        usdc.approve(address(manager), 1e6);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Round not open"));
        manager.invest(id, 1e6, h, "");
        vm.stopPrank();

        vm.prank(anyone);
        manager.closeRound(id);
        assertEq(usdc.balanceOf(safe), 600e6);
        assertEq(cohortRegistry.collectingBps(id), 600, "60% raised, 60% of the share");
        assertEq(cohortRegistry.reservedBps(id), 600);
    }

    function testBelowTheMinimumTheRoundFailsAndEveryoneWithdrawsAll() public {
        uint256 id = _round(0, 1000, 1000e6, 500e6, _three());
        uint256 ta = _invest(alice, id, 200e6);
        _invest(bob, id, 100e6);
        vm.warp(block.timestamp + 10 days + 1);
        vm.prank(anyone);
        manager.closeRound(id);

        assertEq(uint8(cohortRegistry.getCohort(id).status), uint8(CohortRegistry.Status.FAILED));
        assertEq(usdc.balanceOf(safe), 0);
        assertEq(cohortRegistry.reservedFor(0), 0, "the reservation is freed");

        vm.expectEmit(true, true, false, true, address(manager));
        emit Withdrawn(id, alice, 200e6);
        assertEq(_withdraw(alice, id), 200e6);
        assertEq(_withdraw(bob, id), 100e6);
        assertEq(_endedAt(ta), block.timestamp, "a full refund ends the investment");
        assertEq(usdc.balanceOf(address(manager)), 0);

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already withdrawn"));
        manager.withdraw(id);
        vm.prank(anyone);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, anyone));
        manager.withdraw(id);
    }

    function testNothingToWithdrawFromAHealthyRound() public {
        uint256 id = _funded();
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Nothing to withdraw"));
        manager.withdraw(id);
    }

    function testARoundWithMilestonesNeedsAnArbitrator() public {
        manager.setArbitrator(address(0), "");
        InvestmentCohortManager.RoundTerms memory t = _terms(0, 1000, 1000e6, 100e6, _three());
        vm.expectRevert(InvestmentCohortManager.NoArbitrator.selector);
        manager.createRound(t);
        _round(0, 1000, 1000e6, 100e6, _one()); // a direct investment needs none
    }

    function testRoundTermsAreValidated() public {
        uint16[] memory bad = _three();
        bad[2] = 1000;
        InvestmentCohortManager.RoundTerms memory t = _terms(0, 1000, 1000e6, 100e6, bad);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Tranches must sum to 10000"));
        manager.createRound(t);

        t = _terms(0, 1000, 1000e6, 100e6, _three());
        t.dueDates[1] = t.dueDates[0];
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Due dates must increase"));
        manager.createRound(t);
    }

    function testFirstTrancheIsReleasedAtClose() public {
        uint256 id = _funded();
        assertEq(usdc.balanceOf(safe), 500e6);
        assertEq(manager.escrowOf(id), 500e6);
        assertEq(cohortRegistry.collectingBps(id), 500);
        assertEq(cohortRegistry.payableNow(id), 750e6);
    }

    /*//////////////////////////////////////////////////////////////
                                MILESTONES
    //////////////////////////////////////////////////////////////*/

    function testWithoutObjectionTheMilestoneIsMetAndReleasesTheNextTranche() public {
        uint256 id = _funded();
        vm.expectEmit(true, true, false, true, address(manager));
        emit MilestoneSubmitted(id, 1, keccak256("evidence"), uint64(block.timestamp + WINDOW));
        _submit(id);

        vm.expectRevert(
            abi.encodeWithSelector(
                InvestmentCohortManager.InvalidMilestoneStatus.selector, InvestmentCohortManager.MilestoneStatus.SUBMITTED
            )
        );
        manager.finalizeMilestone(id);

        _passWindow();
        vm.expectEmit(true, true, false, true, address(manager));
        emit MilestoneResolved(id, 1, InvestmentCohortManager.MilestoneStatus.MET);
        vm.prank(anyone);
        manager.finalizeMilestone(id);

        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));
        assertEq(usdc.balanceOf(safe), 800e6);
        assertEq(cohortRegistry.collectingBps(id), 800, "a release raises the share the cohort collects");
    }

    function testAMinorityObjectionDoesNotStopTheMilestone() public {
        uint256 id = _funded();
        _submit(id);
        vm.prank(bob);
        manager.objectMilestone(id);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.SUBMITTED));
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already objected"));
        manager.objectMilestone(id);
        _passWindow();
        manager.finalizeMilestone(id);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));
    }

    function testAMajorityObjectionGoesToTheJuryAtTheRequestersCost() public {
        uint256 id = _funded();
        _submit(id);
        vm.prank(alice);
        manager.objectMilestone(id);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.OBJECTED));

        vm.deal(alice, 2 ether);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientBalance.selector, alice, 1 ether, 0.5 ether));
        manager.requestArbitration{value: 0.5 ether}(id);

        vm.prank(alice);
        manager.requestArbitration{value: 1.5 ether}(id);
        assertEq(alice.balance, 1 ether, "the excess is returned");
        assertEq(address(arbitrator).balance, 1 ether);
        assertEq(address(manager).balance, 0);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.DISPUTED));
        assertEq(arbitrator.lastChoices(), 2);
    }

    function testRulingForTheInvestorsOpensRefundsOfWhatWasNotReleased() public {
        uint256 id = _funded();
        _submit(id);
        uint256 disputeId = _objectAndRequest(id);
        vm.expectEmit(true, false, false, false, address(manager));
        emit RefundOpened(id);
        arbitrator.giveRuling(disputeId, 2);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.NOT_MET));
        assertEq(usdc.balanceOf(safe), 500e6, "no further tranche");
        _assertRefundsOpenWithUnreleased(id);
    }

    function testRulingForTheCommunityReleases() public {
        uint256 id = _funded();
        _submit(id);
        arbitrator.giveRuling(_objectAndRequest(id), 1);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));
        assertEq(usdc.balanceOf(safe), 800e6);
    }

    function testRefusalToRuleCountsForTheCommunity() public {
        uint256 id = _funded();
        _submit(id);
        arbitrator.giveRuling(_objectAndRequest(id), 0);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));
        assertEq(usdc.balanceOf(safe), 800e6);
    }

    function testOnlyTheRoundsArbitratorRules() public {
        uint256 id = _funded();
        _submit(id);
        uint256 disputeId = _objectAndRequest(id);
        vm.prank(anyone);
        vm.expectRevert(abi.encodeWithSelector(InvestmentCohortManager.NotArbitrator.selector, anyone));
        manager.rule(disputeId, 2);
    }

    function testAnObjectionNobodyTakesToTheJuryIsMet() public {
        uint256 id = _funded();
        _submit(id);
        vm.prank(alice);
        manager.objectMilestone(id);
        vm.warp(block.timestamp + manager.ARBITRATION_TIMEOUT() + 1);

        vm.deal(alice, 1 ether);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Too late to request"));
        manager.requestArbitration{value: 1 ether}(id);

        vm.prank(anyone);
        manager.finalizeMilestone(id);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));
        assertEq(usdc.balanceOf(safe), 800e6);
    }

    function testAJuryThatDoesNotRuleInTimeCountsForTheCommunity() public {
        uint256 id = _funded();
        _submit(id);
        uint256 disputeId = _objectAndRequest(id);
        vm.warp(block.timestamp + manager.ARBITRATION_TIMEOUT());
        vm.expectRevert(
            abi.encodeWithSelector(
                InvestmentCohortManager.InvalidMilestoneStatus.selector, InvestmentCohortManager.MilestoneStatus.DISPUTED
            )
        );
        manager.finalizeMilestone(id);
        vm.warp(block.timestamp + 1);
        manager.finalizeMilestone(id);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));

        // A late ruling changes nothing: the round moved on to the next milestone, which has no dispute
        vm.expectRevert(
            abi.encodeWithSelector(
                InvestmentCohortManager.InvalidMilestoneStatus.selector, InvestmentCohortManager.MilestoneStatus.NONE
            )
        );
        arbitrator.giveRuling(disputeId, 2);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));
        assertEq(usdc.balanceOf(safe), 800e6);
    }

    function testAMilestoneNotSubmittedByItsDueDateOpensRefunds() public {
        uint256 id = _funded();
        vm.warp(_due(id, 1) + 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Due date passed"));
        _submit(id);

        vm.prank(anyone); // nobody's permission needed
        manager.finalizeMilestone(id);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.LATE));
        _assertRefundsOpenWithUnreleased(id);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No milestone pending"));
        _submit(id);
    }

    function testAMilestoneSubmittedOnTimeStaysValidAfterItsDueDate() public {
        uint256 id = _funded();
        vm.warp(_due(id, 1));
        _submit(id);
        _passWindow();
        assertGt(block.timestamp, _due(id, 1));
        manager.finalizeMilestone(id);
        assertEq(uint8(_status(id, 1)), uint8(InvestmentCohortManager.MilestoneStatus.MET));
    }

    function testTheLastTrancheReleasesTheExactRest() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _three());
        uint256 raised = 999_999_999;
        _invest(alice, id, raised);
        vm.warp(block.timestamp + 10 days + 1);
        manager.closeRound(id);
        assertEq(usdc.balanceOf(safe), 499_999_999);

        _submit(id);
        _passWindow();
        manager.finalizeMilestone(id);
        assertEq(usdc.balanceOf(safe), 499_999_999 + 299_999_999);

        _submit(id);
        _passWindow();
        vm.expectEmit(true, true, false, true, address(manager));
        emit TrancheReleased(id, 2, 200_000_001, safe);
        manager.finalizeMilestone(id);

        assertEq(usdc.balanceOf(safe), raised);
        assertEq(usdc.balanceOf(address(manager)), 0);
        assertEq(manager.escrowOf(id), 0);
        assertEq(cohortRegistry.getCohort(id).released, raised);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No milestone pending"));
        _submit(id);
    }

    function testReleasedMilestonesLetTheCohortCollectMoreFromSales() public {
        uint256 id = _funded();
        _routeSale(1000e6, 0);
        assertEq(cohortRegistry.getCohort(id).recovered, 50e6, "5% while half is released");
        _submit(id);
        _passWindow();
        manager.finalizeMilestone(id);
        _routeSale(1000e6, 0);
        assertEq(cohortRegistry.getCohort(id).recovered, 50e6 + 80e6);
    }
}
