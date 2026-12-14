// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CohortStack} from "test/mocks/CohortStack.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// SHI-293: staged release of invested capital by milestones (escrow in the cohort manager).
contract StagedCapitalReleaseTest is CohortStack {
    address internal a = address(0xA1);
    address internal b = address(0xB2);
    address internal c = address(0xC3);
    address internal attestor = address(0xA77E57);

    function setUp() public {
        _deployStack();
        address[3] memory all = [a, b, c];
        for (uint256 i = 0; i < 3; i++) _fund(all[i]);
    }

    function _fund(address who) internal {
        usdc.mint(who, 1_000_000e6);
        vm.prank(who);
        usdc.approve(address(manager), type(uint256).max);
    }

    function _err(string memory m) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Errors.InvalidInput.selector, m);
    }

    function _cohorts(uint256 n) internal returns (uint256[] memory ids) {
        ids = new uint256[](n);
        for (uint256 i = 0; i < n; i++) ids[i] = manager.createCohort(15_000, 1, keccak256("plan-cohort"), 0, 0, false);
    }

    function _terms(uint16[] memory bps, InvestmentCohortManager.ValidationMode mode, uint16 th)
        internal
        returns (InvestmentCohortManager.PlanTerms memory t)
    {
        t.cohortIds = _cohorts(bps.length);
        t.trancheBps = bps;
        t.milestoneHashes = new bytes32[](bps.length - 1);
        for (uint256 i = 0; i < bps.length - 1; i++) t.milestoneHashes[i] = keccak256(abi.encode("milestone", i + 1));
        t.mode = mode;
        t.thresholdBps = th;
        t.voteWindow = 3 days;
        t.deadline = uint64(block.timestamp + 90 days);
        t.maxInvestors = 20;
        t.attestor = attestor;
        t.minCommit = 1e6;
    }

    function _bps3() internal pure returns (uint16[] memory bps) {
        bps = new uint16[](3);
        bps[0] = 4000;
        bps[1] = 3000;
        bps[2] = 3000;
    }

    function _plan(InvestmentCohortManager.ValidationMode mode, uint16 th) internal returns (uint256 id) {
        id = manager.createPlan(_terms(_bps3(), mode, th));
    }

    function _hash(uint256 planId) internal view returns (bytes32 h) {
        (h,,,,,,) = manager.getPlan(planId);
    }

    function _commit(uint256 planId, address who, uint256 amt) internal {
        bytes32 h = _hash(planId);
        vm.prank(who);
        manager.commit(planId, amt, h);
    }

    function _commitAll(uint256 planId) internal {
        _commit(planId, a, 1_000e6);
        _commit(planId, b, 2_000e6);
        _commit(planId, c, 3_333e6 + 7);
    }

    function _cohortOf(uint256 planId, uint256 k) internal view returns (uint256) {
        return manager.getPlanTerms(planId).cohortIds[k];
    }

    /// Walk tranche k through investor approval.
    function _approveByInvestors(uint256 planId, uint256 k) internal {
        manager.submitMilestone(planId, k, keccak256("evidence"));
        address[3] memory voters = [a, b, c];
        for (uint256 i = 0; i < 3; i++) {
            if (manager.getMilestone(planId, k).status != InvestmentCohortManager.MilestoneStatus.OPEN) break;
            vm.prank(voters[i]);
            manager.voteMilestone(planId, k, true);
        }
        assertEq(uint256(manager.getMilestone(planId, k).status), uint256(InvestmentCohortManager.MilestoneStatus.APPROVED));
    }

    // ---------------------------------------------------------------- T1
    function testCreatePlanValidation() public {
        InvestmentCohortManager.PlanTerms memory t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        t.trancheBps[2] = 2999;
        vm.expectRevert(_err("Tranches must sum to 10000"));
        manager.createPlan(t);

        t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 5000);
        vm.expectRevert(_err("Invalid threshold"));
        manager.createPlan(t);

        t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        t.maxInvestors = 21;
        vm.expectRevert(_err("Invalid maxInvestors"));
        manager.createPlan(t);

        t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        t.cohortIds[0] = cohortId; // active ordinary cohort
        vm.expectRevert(_err("Cohort must be inactive and empty"));
        manager.createPlan(t);

        t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.ATTESTOR, 6000);
        t.attestor = address(0);
        vm.expectRevert(Errors.ZeroAddress.selector);
        manager.createPlan(t);
    }

    function testCohortCannotBelongToTwoPlans() public {
        InvestmentCohortManager.PlanTerms memory t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        manager.createPlan(t);
        vm.expectRevert(_err("Cohort already bound"));
        manager.createPlan(t);
    }

    function testDuplicateCohortInsideOnePlanIsRejected() public {
        InvestmentCohortManager.PlanTerms memory t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        t.cohortIds[1] = t.cohortIds[0];
        vm.expectRevert(_err("Cohort already bound"));
        manager.createPlan(t);
    }

    function testOnlyAdminCreatesPlan() public {
        InvestmentCohortManager.PlanTerms memory t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        vm.prank(a);
        vm.expectRevert();
        manager.createPlan(t);
    }

    function testCommitIsEscrowedNotSentToTheSafe() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commit(p, a, 1_000e6);
        assertEq(usdc.balanceOf(address(manager)), 1_000e6);
        assertEq(usdc.balanceOf(safe), 0);
        assertEq(sbt.balanceOf(a), 0, "nothing minted at commit");
        assertEq(manager.escrowBalanceOf(p), 1_000e6);
    }

    function testCommitGuards() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        vm.prank(a);
        vm.expectRevert(_err("Terms mismatch"));
        manager.commit(p, 1e6, keccak256("x"));
        bytes32 hp = _hash(p);
        vm.prank(a);
        vm.expectRevert(_err("Zero amount"));
        manager.commit(p, 0, hp);

        InvestmentCohortManager.PlanTerms memory t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        t.minCommit = 100e6;
        t.maxTotalCommit = 500e6;
        t.maxInvestors = 1;
        uint256 q = manager.createPlan(t);
        bytes32 h = _hash(q);
        vm.prank(a);
        vm.expectRevert(_err("Below minimum"));
        manager.commit(q, 99e6, h);
        _commit(q, a, 400e6);
        vm.prank(a);
        vm.expectRevert(_err("Above maximum"));
        manager.commit(q, 101e6, h);
        vm.prank(b);
        vm.expectRevert(_err("Too many investors"));
        manager.commit(q, 100e6, h);
    }

    function testOrdinaryInvestRejectsPlanCohort() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        uint256 planCohort = _cohortOf(p, 0);
        vm.prank(a);
        vm.expectRevert(_err("Staged cohort"));
        manager.invest(planCohort, 1e6, keccak256("plan-cohort"), "");
    }

    // ---------------------------------------------------------------- T2
    function testCloseReleasesTrancheZeroOnly() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        uint256 total = 6_333e6 + 7;
        manager.closeCommitments(p);

        uint256 expected = uint256(400e6) + 800e6 + (uint256(3_333e6 + 7) * 4000) / 10_000;
        assertEq(usdc.balanceOf(safe), expected, "tranche 0 total at the Safe");
        assertEq(usdc.balanceOf(address(manager)), total - expected, "remainder stays in escrow");
        assertEq(manager.escrowBalanceOf(p), total - expected);

        assertTrue(cohortRegistry.isCohortActive(_cohortOf(p, 0)));
        assertFalse(cohortRegistry.isCohortActive(_cohortOf(p, 1)));
        assertFalse(cohortRegistry.isCohortActive(_cohortOf(p, 2)));
        assertEq(cohortRegistry.getCohort(_cohortOf(p, 0)).investedTotal, expected, "weight == released capital");
        assertEq(cohortRegistry.getInvestmentAmount(_cohortOf(p, 0), a), 400e6);
        assertEq(sbt.balanceOf(a), 1);

        bytes32 h = _hash(p);
        vm.expectRevert(_err("Commitments closed"));
        vm.prank(a);
        manager.commit(p, 1e6, h);
        vm.expectRevert(_err("Already closed"));
        manager.closeCommitments(p);
    }

    function testCloseWithoutCommitmentsReverts() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        vm.expectRevert(_err("No commitments"));
        manager.closeCommitments(p);
    }

    function testGasForTwentyInvestors() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        for (uint256 i = 0; i < 20; i++) {
            address who = address(uint160(0x1000 + i));
            _fund(who);
            _commit(p, who, 100e6 + i);
        }
        uint256 g = gasleft();
        manager.closeCommitments(p);
        uint256 used = g - gasleft();
        emit log_named_uint("gas: closeCommitments with 20 investors", used);
        assertLt(used, 7_000_000, "20-investor release must fit comfortably in a block");
    }

    // ---------------------------------------------------------------- T3
    function testInvestorApprovalReleasesNextTrancheInOrder() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        manager.closeCommitments(p);

        vm.expectRevert(_err("Not approved"));
        manager.releaseTranche(p, 1);
        vm.expectRevert(_err("Out of order"));
        manager.releaseTranche(p, 2);
        vm.expectRevert(_err("Not the next tranche"));
        manager.submitMilestone(p, 2, keccak256("e"));

        manager.submitMilestone(p, 1, keccak256("e"));
        // a (1000) + b (2000) = 3000 of 6333.000007 < 60%: still open
        vm.prank(a);
        manager.voteMilestone(p, 1, true);
        vm.prank(b);
        manager.voteMilestone(p, 1, true);
        assertEq(uint256(manager.getMilestone(p, 1).status), uint256(InvestmentCohortManager.MilestoneStatus.OPEN));
        vm.prank(c);
        manager.voteMilestone(p, 1, true);
        assertEq(uint256(manager.getMilestone(p, 1).status), uint256(InvestmentCohortManager.MilestoneStatus.APPROVED));

        uint256 safeBefore = usdc.balanceOf(safe);
        assertFalse(cohortRegistry.isCohortActive(_cohortOf(p, 1)));
        manager.releaseTranche(p, 1);
        assertGt(usdc.balanceOf(safe), safeBefore);
        assertTrue(cohortRegistry.isCohortActive(_cohortOf(p, 1)));
        assertFalse(cohortRegistry.isCohortActive(_cohortOf(p, 2)), "tranche 2 stays locked");

        vm.expectRevert(_err("Out of order"));
        manager.releaseTranche(p, 1);
    }

    function testVoteGuards() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        manager.submitMilestone(p, 1, keccak256("e"));
        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(0xBAD)));
        manager.voteMilestone(p, 1, true);
        vm.startPrank(a);
        manager.voteMilestone(p, 1, true);
        vm.expectRevert(_err("Already voted"));
        manager.voteMilestone(p, 1, true);
        vm.stopPrank();
        vm.warp(block.timestamp + 3 days + 1);
        vm.prank(b);
        vm.expectRevert(_err("Window ended"));
        manager.voteMilestone(p, 1, true);
    }

    function testAgainstWeightMakesApprovalUnreachableAndBlocksLaterTranches() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        manager.submitMilestone(p, 1, keccak256("e"));
        vm.prank(c); // 52% against > 40% allowed
        manager.voteMilestone(p, 1, false);
        assertEq(uint256(manager.getMilestone(p, 1).status), uint256(InvestmentCohortManager.MilestoneStatus.FAILED));
        vm.expectRevert(_err("Not approved"));
        manager.releaseTranche(p, 1);
        vm.expectRevert(_err("Not the next tranche"));
        manager.submitMilestone(p, 2, keccak256("e"));
        assertFalse(cohortRegistry.isCohortActive(_cohortOf(p, 1)));
    }

    function testWindowExpiryFailsMilestone() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        manager.submitMilestone(p, 1, keccak256("e"));
        vm.expectRevert(_err("Window open"));
        manager.finalizeMilestone(p, 1);
        vm.warp(block.timestamp + 3 days + 1);
        manager.finalizeMilestone(p, 1);
        assertEq(uint256(manager.getMilestone(p, 1).status), uint256(InvestmentCohortManager.MilestoneStatus.FAILED));
    }

    function testAttestorMode() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.ATTESTOR, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        manager.submitMilestone(p, 1, keccak256("e"));
        vm.prank(a);
        vm.expectRevert(_err("Investors do not vote"));
        manager.voteMilestone(p, 1, true);
        vm.prank(a);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, a));
        manager.attest(p, 1, true);
        vm.prank(attestor);
        manager.attest(p, 1, true);
        manager.releaseTranche(p, 1);
        assertTrue(cohortRegistry.isCohortActive(_cohortOf(p, 1)));
    }

    function testBothModeNeedsInvestorsAndAttestor() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.BOTH, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        manager.submitMilestone(p, 1, keccak256("e"));
        vm.prank(attestor);
        manager.attest(p, 1, true);
        vm.expectRevert(_err("Not approved"));
        manager.releaseTranche(p, 1);
        vm.prank(a);
        manager.voteMilestone(p, 1, true);
        vm.prank(b);
        manager.voteMilestone(p, 1, true);
        vm.prank(c);
        manager.voteMilestone(p, 1, true);
        manager.releaseTranche(p, 1);
    }

    function testAttestorRejectionFailsBothMode() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.BOTH, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        manager.submitMilestone(p, 1, keccak256("e"));
        vm.prank(attestor);
        manager.attest(p, 1, false);
        assertEq(uint256(manager.getMilestone(p, 1).status), uint256(InvestmentCohortManager.MilestoneStatus.FAILED));
    }

    // ---------------------------------------------------------------- T4
    function testFullPathAccountsEveryUnitAndFinalTrancheIsExact() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        uint256 total = 6_333e6 + 7;
        manager.closeCommitments(p);
        _approveByInvestors(p, 1);
        manager.releaseTranche(p, 1);
        _approveByInvestors(p, 2);
        manager.releaseTranche(p, 2);
        assertEq(usdc.balanceOf(safe), total, "everything reached the Safe");
        assertEq(usdc.balanceOf(address(manager)), 0);
        assertEq(manager.escrowBalanceOf(p), 0);
        // weights over the three tranche cohorts add up to the commitment
        assertEq(
            cohortRegistry.getInvestmentAmount(_cohortOf(p, 0), c) + cohortRegistry.getInvestmentAmount(_cohortOf(p, 1), c)
                + cohortRegistry.getInvestmentAmount(_cohortOf(p, 2), c),
            3_333e6 + 7
        );
    }

    function testRefundAfterFailureReturnsOnlyUnreleasedShare() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        manager.closeCommitments(p);

        vm.prank(a);
        vm.expectRevert(_err("Refund not enabled"));
        manager.claimRefund(p);
        vm.expectRevert(_err("Refund not allowed"));
        manager.enableRefund(p); // no failure, deadline not reached

        manager.submitMilestone(p, 1, keccak256("e"));
        vm.prank(c);
        manager.voteMilestone(p, 1, false); // fails
        vm.prank(a);
        vm.expectRevert();
        manager.enableRefund(p); // not governance
        manager.enableRefund(p);

        vm.expectRevert(_err("Refund enabled"));
        manager.releaseTranche(p, 1);

        uint256 beforeA = usdc.balanceOf(a);
        vm.prank(a);
        manager.claimRefund(p);
        assertEq(usdc.balanceOf(a) - beforeA, 1_000e6 - 400e6, "commit minus released share");
        vm.prank(a);
        vm.expectRevert(_err("Already claimed"));
        manager.claimRefund(p);

        vm.prank(b);
        manager.claimRefund(p);
        vm.prank(c);
        manager.claimRefund(p);
        assertEq(usdc.balanceOf(address(manager)), 0, "escrow fully drained");
        assertEq(manager.escrowBalanceOf(p), 0);
        // released capital never comes back and its SBTs stay
        assertEq(sbt.balanceOf(a), 1);
    }

    function testRefundAfterDeadlineWithoutAnySubmission() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        vm.warp(block.timestamp + 91 days);
        manager.enableRefund(p);
        vm.prank(b);
        manager.claimRefund(p);
    }

    function testRefundBeforeCloseReturnsFullCommitment() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commit(p, a, 1_000e6);
        vm.warp(block.timestamp + 91 days);
        manager.enableRefund(p);
        uint256 before = usdc.balanceOf(a);
        vm.prank(a);
        manager.claimRefund(p);
        assertEq(usdc.balanceOf(a) - before, 1_000e6);
    }

    function testNoInvestorWithdrawalBeforeGovernanceEnablesRefund() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commit(p, a, 1_000e6);
        vm.prank(a);
        vm.expectRevert(_err("Refund not enabled"));
        manager.claimRefund(p);
        (bool ok,) = address(manager).call(abi.encodeWithSignature("withdraw(uint256)", p));
        assertFalse(ok);
    }

    function testFuzzConservation(uint96 x, uint96 y, uint96 z, bool fullPath) public {
        uint256 ca = bound(x, 1e6, 1e12);
        uint256 cb = bound(y, 1e6, 1e12);
        uint256 cc = bound(z, 1e6, 1e12);
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commit(p, a, ca);
        _commit(p, b, cb);
        _commit(p, c, cc);
        uint256 total = ca + cb + cc;
        manager.closeCommitments(p);
        assertEq(usdc.balanceOf(safe) + usdc.balanceOf(address(manager)), total);
        assertEq(usdc.balanceOf(address(manager)), manager.escrowBalanceOf(p));
        if (fullPath) {
            _approveByInvestors(p, 1);
            manager.releaseTranche(p, 1);
            _approveByInvestors(p, 2);
            manager.releaseTranche(p, 2);
            assertEq(usdc.balanceOf(safe), total);
            assertEq(usdc.balanceOf(address(manager)), 0);
        } else {
            manager.submitMilestone(p, 1, keccak256("e"));
            vm.prank(c);
            manager.voteMilestone(p, 1, false);
            if (uint256(manager.getMilestone(p, 1).status) == uint256(InvestmentCohortManager.MilestoneStatus.FAILED)) {
                manager.enableRefund(p);
                vm.prank(a);
                manager.claimRefund(p);
                vm.prank(b);
                manager.claimRefund(p);
                vm.prank(c);
                manager.claimRefund(p);
                assertEq(usdc.balanceOf(address(manager)), 0);
                uint256 refunds = usdc.balanceOf(a) + usdc.balanceOf(b) + usdc.balanceOf(c) - (3_000_000e6 - total);
                assertEq(usdc.balanceOf(safe) + refunds, total, "released + refunded == committed");
            }
        }
    }

    // ---------------------------------------------------------------- T6
    function testEndToEndTaggedSaleRepaysTrancheZeroFirst() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        manager.closeCommitments(p);
        _approveByInvestors(p, 1);
        manager.releaseTranche(p, 1);

        uint256 c0 = _cohortOf(p, 0);
        uint256 c1 = _cohortOf(p, 1);
        uint256 need0 = cohortRegistry.getUnrecoveredAmount(c0);
        // a sale smaller than cohort 0's unrecovered amount, tagged to cohort 0
        uint256 sale = need0 / 2;
        usdc.mint(distributor, sale);
        vm.startPrank(distributor);
        usdc.approve(address(router), sale);
        router.routeRevenue(address(usdc), sale, c0);
        vm.stopPrank();
        assertEq(cohortRegistry.getCohort(c0).recoveredTotal, sale);
        assertEq(cohortRegistry.getCohort(c1).recoveredTotal, 0);
    }

    // ------------------------------------------------- review follow-ups (PR #183)
    function testRefundThenCloseIsRejected() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commit(p, a, 1_000e6);
        _commit(p, b, 2_000e6);
        vm.warp(block.timestamp + 91 days);
        manager.enableRefund(p);
        vm.prank(a);
        manager.claimRefund(p);
        vm.expectRevert(_err("Refund enabled"));
        manager.closeCommitments(p);
        // b can still be refunded in full
        uint256 before = usdc.balanceOf(b);
        vm.prank(b);
        manager.claimRefund(p);
        assertEq(usdc.balanceOf(b) - before, 2_000e6);
        assertEq(usdc.balanceOf(address(manager)), 0);
    }

    function testCommitAfterRefundEnabledIsRejected() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commit(p, a, 1_000e6);
        bytes32 h = _hash(p);
        vm.warp(block.timestamp + 91 days);
        manager.enableRefund(p);
        vm.prank(b);
        vm.expectRevert(_err("Refund enabled"));
        manager.commit(p, 1e6, h);
    }

    function testContractInvestorRejectingSbtCannotBlockRelease() public {
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        RejectingReceiver bad = new RejectingReceiver();
        _fund(address(bad));
        bytes32 h = _hash(p);
        vm.prank(address(bad));
        manager.commit(p, 500e6, h);
        _commit(p, a, 1_000e6);
        manager.closeCommitments(p); // must not revert
        assertEq(sbt.balanceOf(address(bad)), 1);
        _approveByInvestorsOf(p, 1);
        manager.releaseTranche(p, 1);
    }

    function testMinCommitIsRequired() public {
        InvestmentCohortManager.PlanTerms memory t = _terms(_bps3(), InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        t.minCommit = 0;
        vm.expectRevert(_err("Min commit required"));
        manager.createPlan(t);
    }

    function testReleaseIsNotBlockedByActiveCohortCap() public {
        cohortRegistry.setParamController(address(params));
        uint256 p = _plan(InvestmentCohortManager.ValidationMode.INVESTORS, 6000);
        _commitAll(p);
        params.setCohortParams(COMMUNITY_ID, 1, 0); // the ordinary cohort already fills the cap
        assertEq(cohortRegistry.getActiveCohorts().length, 1);
        manager.closeCommitments(p); // tranche 0 must still activate its cohort
        assertTrue(cohortRegistry.isCohortActive(_cohortOf(p, 0)));
        _approveByInvestors(p, 1);
        manager.releaseTranche(p, 1);
        assertTrue(cohortRegistry.isCohortActive(_cohortOf(p, 1)));
    }

    function _approveByInvestorsOf(uint256 planId, uint256 k) internal {
        manager.submitMilestone(planId, k, keccak256("evidence"));
        vm.prank(a);
        manager.voteMilestone(planId, k, true);
    }
}

/// Contract investor whose onERC721Received always reverts.
contract RejectingReceiver {
    function onERC721Received(address, address, uint256, bytes calldata) external pure returns (bytes4) {
        revert("no SBTs");
    }
}
