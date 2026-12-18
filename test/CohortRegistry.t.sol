// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {RouterFixture} from "test/mocks/RouterFixture.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {InvestorApproval} from "contracts/modules/InvestorApproval.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @notice SHI-333 S1-S7, S21, S22: cohort data, caps, reservations and who may write.
///         The test contract is the stored cohort manager; the router is the stored revenue router.
contract CohortRegistryTest is RouterFixture {
    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);
    address internal stranger = address(0xBAD);

    event RoundClosed(uint256 indexed cohortId, uint256 raised, uint16 reservedBps);
    event RoundFailed(uint256 indexed cohortId, uint256 raised);
    event ShareReleased(uint256 indexed cohortId, uint256 amount, uint256 releasedTotal, uint16 collectingBps);
    event CohortPaid(uint256 indexed cohortId, uint256 amount, uint256 newRecoveredTotal);
    event CohortCompleted(uint256 indexed cohortId, uint256 finalRecoveredTotal);
    event RevenueRouterUpdated(address oldRouter, address newRouter);
    event CohortManagerUpdated(address oldManager, address newManager);

    function setUp() public {
        _deployFixture(6);
        params.setRevenuePolicy(COMMUNITY_ID, 5000, 5000);
    }

    function _capError(uint256 reserved, uint256 cap) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(CohortRegistry.InvestorShareCapExceeded.selector, reserved, cap);
    }

    function _status(uint256 id) internal view returns (CohortRegistry.Status) {
        return cohorts.getCohort(id).status;
    }

    function _pay(uint256 id, uint256 amount) internal {
        vm.prank(address(router));
        cohorts.markRecovered(id, amount);
    }

    function _isActive(uint256 id) internal view returns (bool) {
        uint256[] memory a = cohorts.getActiveCohorts();
        for (uint256 i = 0; i < a.length; i++) if (a[i] == id) return true;
        return false;
    }

    function _approval() internal returns (InvestorApproval a) {
        a = new InvestorApproval(address(am), address(cohorts));
        cohorts.setInvestorApproval(address(a));
    }

    /*//////////////////////////////////////////////////////////////
                              CAP PER SALE (S3)
    //////////////////////////////////////////////////////////////*/

    function testGeneralCohortsShareTheCap() public {
        _cohort(0, 3000, 15_000, 1000e6);
        vm.expectRevert(_capError(5001, 5000));
        _cohort(0, 2001, 15_000, 1000e6);
        _cohort(0, 2000, 15_000, 1000e6);
        assertEq(cohorts.reservedFor(0), 5000);
    }

    function testProjectCohortsCountOnlyAgainstTheirOwnProjectSales() public {
        _cohort(0, 2000, 15_000, 1000e6);
        _cohort(1, 3000, 15_000, 1000e6);
        _cohort(2, 3000, 15_000, 1000e6); // another project's sale: its own room under the cap
        vm.expectRevert(_capError(5001, 5000));
        _cohort(1, 1, 15_000, 1000e6);

        assertEq(cohorts.reservedFor(0), 2000, "an untagged sale owes only the general cohorts");
        assertEq(cohorts.reservedFor(1), 5000);
        assertEq(cohorts.reservedFor(2), 5000);
    }

    function testGeneralCohortIsCheckedAgainstTheProjectWithMostReserved() public {
        _cohort(1, 4000, 15_000, 1000e6);
        _cohort(2, 1000, 15_000, 1000e6);
        vm.expectRevert(_capError(5001, 5000));
        _cohort(0, 1001, 15_000, 1000e6);
        _cohort(0, 1000, 15_000, 1000e6);
        assertEq(cohorts.reservedFor(1), 5000);
    }

    function testLoweringTheCapKeepsExistingCohorts() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        params.setRevenuePolicy(COMMUNITY_ID, 3000, 5000);

        // The existing cohort keeps its whole share and collects it
        _close(id, 1000e6);
        assertEq(cohorts.reservedBps(id), 4000);
        assertEq(cohorts.collectingBps(id), 4000);
        assertTrue(_isActive(id));
        // New cohorts are checked against the lower cap
        vm.expectRevert(_capError(4001, 3000));
        _cohort(0, 1, 15_000, 1000e6);
    }

    /*//////////////////////////////////////////////////////////////
                        RESERVATIONS AND SHARES (S2, S5)
    //////////////////////////////////////////////////////////////*/

    function testReservationShrinksAtCloseToWhatWasRaised() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 500e6);
        assertEq(cohorts.reservedBps(id), 4000, "the whole share is reserved while raising");

        vm.expectEmit(true, false, false, true, address(cohorts));
        emit RoundClosed(id, 500e6, 2000);
        cohorts.closeRound(id);

        assertEq(cohorts.reservedBps(id), 2000, "half raised, half the share");
        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.COLLECTING));
        // The freed half fits a new cohort
        _cohort(0, 3000, 15_000, 1000e6);
        assertEq(cohorts.reservedFor(0), 5000);
    }

    function testAFailedRoundFreesTheWholeReservation() public {
        uint256 id = _cohort(0, 5000, 15_000, 1000e6);
        _invest(id, alice, 100e6);
        vm.expectEmit(true, false, false, true, address(cohorts));
        emit RoundFailed(id, 100e6);
        cohorts.failRound(id);

        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.FAILED));
        assertEq(cohorts.reservedBps(id), 0);
        assertEq(cohorts.reservedFor(0), 0);
        assertFalse(_isActive(id));
        assertEq(cohorts.owedTotal(id), 0);
        _cohort(0, 5000, 15_000, 1000e6);
    }

    function testCannotInvestAboveTheTarget() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _invest(id, alice, 900e6);
        uint256 tokenId = sbt.mintInvestmentToken(bob, COMMUNITY_ID, id);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Above target"));
        cohorts.addInvestment(id, bob, 100e6 + 1, tokenId);
        cohorts.addInvestment(id, bob, 100e6, tokenId);
        assertEq(cohorts.getCohort(id).raised, 1000e6);
    }

    function testCollectingShareFollowsWhatWasReleased() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        cohorts.closeRound(id);
        assertEq(cohorts.collectingBps(id), 0, "nothing released, nothing collected");
        assertEq(cohorts.payableNow(id), 0);

        vm.expectEmit(true, false, false, true, address(cohorts));
        emit ShareReleased(id, 250e6, 250e6, 1000);
        cohorts.release(id, 250e6);
        assertEq(cohorts.collectingBps(id), 1000);
        assertEq(cohorts.payableNow(id), 375e6, "return target on what was released");

        cohorts.release(id, 750e6);
        assertEq(cohorts.collectingBps(id), 4000);
        assertEq(cohorts.payableNow(id), 1500e6);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid release"));
        cohorts.release(id, 1);
    }

    function testPayableNowCapsWhatTheRouterRecords() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 250e6);

        vm.prank(address(router));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Above what is owed"));
        cohorts.markRecovered(id, 375e6 + 1);

        vm.expectEmit(true, false, false, true, address(cohorts));
        emit CohortPaid(id, 375e6, 375e6);
        _pay(id, 375e6);
        assertEq(cohorts.payableNow(id), 0);
        assertEq(cohorts.getCohort(id).recovered, 375e6);
        // Paid everything owed on the released part, but more will be released: still collecting
        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.COLLECTING));
        assertEq(cohorts.owedTotal(id), 1500e6 - 375e6);
    }

    function testEndsAfterFullRecoveryWithEverythingReleased() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 1000e6);
        _pay(id, 1000e6);
        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.COLLECTING));

        vm.expectEmit(true, false, false, true, address(cohorts));
        emit CohortCompleted(id, 1500e6);
        _pay(id, 500e6);

        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.ENDED));
        assertFalse(_isActive(id));
        assertEq(cohorts.reservedFor(0), 0, "a recovered cohort's share goes back to work and treasury");
        assertEq(cohorts.owedTotal(id), 0);
        (uint256[] memory ids,,,) = cohorts.collecting(0);
        assertEq(ids.length, 0);
    }

    function testStopReleasesMakesTheBasisWhatWasReleased() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 400e6);
        _pay(id, 100e6);

        cohorts.stopReleases(id);
        assertTrue(cohorts.getCohort(id).releasesStopped);
        assertEq(cohorts.reservedBps(id), 1600, "only the released part stays reserved");
        assertEq(cohorts.owedTotal(id), 600e6 - 100e6);
        assertEq(cohorts.collectingBps(id), 1600);

        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.InvalidStatus.selector, CohortRegistry.Status.COLLECTING));
        cohorts.release(id, 1);

        _pay(id, 500e6);
        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.ENDED));
    }

    function testStopReleasesEndsACohortAlreadyPaidOnItsReleasedPart() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 400e6);
        _pay(id, 600e6);
        cohorts.stopReleases(id);
        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.ENDED));
        assertFalse(_isActive(id));
    }

    function testOwedToIsProRataToInvestment() public {
        uint256 id = _cohort(0, 4000, 15_000, 1000e6);
        _invest(id, alice, 300e6);
        _invest(id, bob, 700e6);
        assertEq(cohorts.owedTo(id, alice), 450e6);
        assertEq(cohorts.owedTo(id, bob), 1050e6);
    }

    /*//////////////////////////////////////////////////////////////
                         WHO MAY WRITE (S7, S22)
    //////////////////////////////////////////////////////////////*/

    function testOnlyTheStoredCohortManagerWritesEvenWithTheRole() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        am.grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, stranger, 0);
        bytes memory notManager = abi.encodeWithSelector(CohortRegistry.NotCohortManager.selector, stranger);

        vm.startPrank(stranger);
        vm.expectRevert(notManager);
        cohorts.createCohort(0, 1000, 15_000, 1000e6, 1, FIXTURE_TERMS);
        vm.expectRevert(notManager);
        cohorts.addInvestment(id, stranger, 1, 99);
        vm.expectRevert(notManager);
        cohorts.closeRound(id);
        vm.expectRevert(notManager);
        cohorts.failRound(id);
        vm.stopPrank();

        address other = address(0x0DD);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, other));
        cohorts.createCohort(0, 1000, 15_000, 1000e6, 1, FIXTURE_TERMS);
    }

    function testOnlyTheStoredRouterRecordsPaymentsEvenWithTheRole() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 1000e6);
        am.grantRole(Roles.COHORT_REVENUE_ROUTER_ROLE, stranger, 0);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.NotRevenueRouter.selector, stranger));
        cohorts.markRecovered(id, 1);

        address other = address(0x0DD);
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, other));
        cohorts.markRecovered(id, 1);
    }

    function testEachCohortFinishesWithTheManagerThatCreatedIt() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _approval(); // nobody owed yet: governance replaces the manager alone
        address next = address(0x2E7);
        am.grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, next, 0);
        cohorts.setCohortManager(next);
        assertEq(cohorts.cohortManager(), next);

        vm.prank(next);
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.NotCohortManager.selector, next));
        cohorts.closeRound(id);
        // The old manager still finishes its own round, but cannot open new ones
        _invest(id, alice, 1000e6);
        _close(id, 1000e6);
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.NotCohortManager.selector, address(this)));
        _cohort(0, 1000, 15_000, 1000e6);
        vm.prank(next);
        cohorts.createCohort(0, 1000, 15_000, 1000e6, 1, FIXTURE_TERMS);
    }

    function testNoFunctionDeactivatesAnOwedCohort() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 500e6);
        bytes memory collectingErr =
            abi.encodeWithSelector(CohortRegistry.InvalidStatus.selector, CohortRegistry.Status.COLLECTING);

        vm.expectRevert(collectingErr);
        cohorts.failRound(id);
        vm.expectRevert(collectingErr);
        cohorts.closeRound(id);
        cohorts.stopReleases(id); // investors take back the unreleased part; the released part is still owed
        cohorts.pause();
        cohorts.unpause();

        (bool ok,) = address(cohorts).call(abi.encodeWithSignature("setCohortActive(uint256,bool)", id, false));
        assertFalse(ok, "the deactivation entry point is gone");
        assertTrue(_isActive(id));
        assertEq(uint8(_status(id)), uint8(CohortRegistry.Status.COLLECTING));
        assertEq(cohorts.owedTotal(id), 750e6);
    }

    /*//////////////////////////////////////////////////////////////
                    REPLACING THE CONTRACTS THAT PAY (S21)
    //////////////////////////////////////////////////////////////*/

    function testFirstSettingIsFree() public {
        CohortRegistry fresh = new CohortRegistry(address(am), COMMUNITY_ID);
        _wireCohortRegistry(am, fresh, address(this), address(router)); // no approval contract at all
        fresh.setRevenueRouter(address(0x1));
        fresh.setCohortManager(address(0x2));
        assertEq(fresh.revenueRouter(), address(0x1));
        assertEq(fresh.cohortManager(), address(0x2));
    }

    function testReplacingWithoutAnApprovalContractRevertsOnceACohortExists() public {
        _cohort(0, 1000, 15_000, 1000e6);
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.InvestorApprovalRequired.selector, 1, address(0x1)));
        cohorts.setRevenueRouter(address(0x1));
    }

    function testSettersNeedMajorityApprovalWhileACohortIsOwed() public {
        InvestorApproval a = _approval();
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _invest(id, alice, 600e6);
        _invest(id, bob, 400e6);
        _close(id, 1000e6);
        address newRouter = address(0x7E7);
        address newManager = address(0x3A6);

        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.InvestorApprovalRequired.selector, 1, newRouter));
        cohorts.setRevenueRouter(newRouter);
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.InvestorApprovalRequired.selector, 2, newManager));
        cohorts.setCohortManager(newManager);

        vm.prank(bob);
        a.approve(id, 1, newRouter); // 40%: not a majority
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.InvestorApprovalRequired.selector, 1, newRouter));
        cohorts.setRevenueRouter(newRouter);

        vm.prank(alice);
        a.approve(id, 1, newRouter);
        vm.expectEmit(false, false, false, true, address(cohorts));
        emit RevenueRouterUpdated(address(router), newRouter);
        cohorts.setRevenueRouter(newRouter);
        assertEq(cohorts.revenueRouter(), newRouter);

        // Approving the router never approves the manager
        vm.expectRevert(abi.encodeWithSelector(CohortRegistry.InvestorApprovalRequired.selector, 2, newManager));
        cohorts.setCohortManager(newManager);
        vm.prank(alice);
        a.approve(id, 2, newManager);
        vm.expectEmit(false, false, false, true, address(cohorts));
        emit CohortManagerUpdated(address(this), newManager);
        cohorts.setCohortManager(newManager);
    }

    function testGovernanceDecidesAloneWhenNobodyIsOwed() public {
        _approval();
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _invest(id, alice, 1000e6);
        _close(id, 1000e6);
        _pay(id, 1500e6); // recovered: ended
        cohorts.setRevenueRouter(address(0x7E7));
        assertEq(cohorts.revenueRouter(), address(0x7E7));
    }

    function testInvestorApprovalIsSetOnce() public {
        _approval();
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already set"));
        cohorts.setInvestorApproval(address(0x1));
    }

    /*//////////////////////////////////////////////////////////////
                              MAX ACTIVE
    //////////////////////////////////////////////////////////////*/

    function testMaxActiveCohorts() public {
        params.setCohortParams(COMMUNITY_ID, 2);
        _cohort(0, 1000, 15_000, 1000e6);
        uint256 second = _cohort(0, 1000, 15_000, 1000e6);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Too many active cohorts"));
        _cohort(0, 1000, 15_000, 1000e6);

        cohorts.failRound(second); // a failed round frees its slot
        _cohort(0, 1000, 15_000, 1000e6);
        assertEq(cohorts.getActiveCohorts().length, 2);
    }

    function testZeroMaxActiveMeansNoLimit() public {
        for (uint256 i = 0; i < 5; i++) _cohort(0, 1000, 15_000, 1000e6);
        assertEq(cohorts.getActiveCohorts().length, 5);
    }

    function testCreateCohortValidatesInputs() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid share"));
        cohorts.createCohort(0, 0, 15_000, 1000e6, 1, FIXTURE_TERMS);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Target ROI must be >= 100%"));
        cohorts.createCohort(0, 1000, 9_999, 1000e6, 1, FIXTURE_TERMS);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid amounts"));
        cohorts.createCohort(0, 1000, 15_000, 1000e6, 1000e6 + 1, FIXTURE_TERMS);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Terms hash cannot be empty"));
        cohorts.createCohort(0, 1000, 15_000, 1000e6, 1, bytes32(0));
    }
}
