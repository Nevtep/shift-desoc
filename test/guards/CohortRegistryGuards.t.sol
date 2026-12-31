// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterFixture} from "test/mocks/RouterFixture.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {InvestorApproval} from "contracts/modules/InvestorApproval.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice SHI-342: what the cohort registry and the investor approval contract must refuse.
///         The test contract is the cohort manager.
contract CohortRegistryGuardsTest is RouterFixture {
    address internal investor = makeAddr("investor");

    function setUp() public {
        _deployFixture(6);
    }

    function _invalid(string memory reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Errors.InvalidInput.selector, reason);
    }

    function _badStatus(CohortRegistry.Status status) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(CohortRegistry.InvalidStatus.selector, status);
    }

    function testConstructorsRejectMissingDependencies() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CohortRegistry(address(0), COMMUNITY_ID);
        vm.expectRevert(_invalid("Community ID cannot be zero"));
        new CohortRegistry(address(am), 0);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new InvestorApproval(address(0), address(cohorts));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new InvestorApproval(address(am), address(0));
    }

    function testSettersRejectTheZeroAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        cohorts.setInvestorApproval(address(0));
        vm.expectRevert(Errors.ZeroAddress.selector);
        cohorts.setRevenueRouter(address(0));
        vm.expectRevert(Errors.ZeroAddress.selector);
        cohorts.setCohortManager(address(0));
        vm.expectRevert(Errors.ZeroAddress.selector);
        cohorts.setParamController(address(0));
    }

    function testNoCohortIsCreatedBeforeTheInvestorCapIsConfigured() public {
        CohortRegistry fresh = new CohortRegistry(address(am), COMMUNITY_ID);
        _wireCohortRegistry(am, fresh, address(this), address(router));
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.createCohort(0, 1000, 15_000, 1000e6, 1, FIXTURE_TERMS);
    }

    function testInvestmentsNeedAnInvestorAnAmountAndAToken() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        vm.expectRevert(Errors.ZeroAddress.selector);
        cohorts.addInvestment(id, address(0), 1e6, 1);
        vm.expectRevert(_invalid("Invalid investment"));
        cohorts.addInvestment(id, investor, 0, 1);
        vm.expectRevert(_invalid("Invalid investment"));
        cohorts.addInvestment(id, investor, 1e6, 0);
        assertEq(cohorts.getCohort(id).raised, 0);
    }

    function testARoundBelowItsMinimumCannotClose() public {
        uint256 id = cohorts.createCohort(0, 1000, 15_000, 1000e6, 100e6, FIXTURE_TERMS);
        _invest(id, investor, 100e6 - 1);
        vm.expectRevert(_invalid("Below minimum"));
        cohorts.closeRound(id);
        assertEq(uint8(cohorts.getCohort(id).status), uint8(CohortRegistry.Status.OPEN));
    }

    function testReleasesStopOnceAndOnlyAfterTheRoundCloses() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _invest(id, investor, 1000e6);
        vm.expectRevert(_badStatus(CohortRegistry.Status.OPEN));
        cohorts.stopReleases(id);

        _close(id, 500e6);
        cohorts.stopReleases(id);
        vm.expectRevert(_badStatus(CohortRegistry.Status.COLLECTING));
        cohorts.stopReleases(id);
    }

    function testPaymentsAreOnlyRecordedWhileCollecting() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        _invest(id, investor, 1000e6);
        vm.prank(address(router));
        vm.expectRevert(_badStatus(CohortRegistry.Status.OPEN));
        cohorts.markRecovered(id, 1);
    }

    function testAZeroPaymentRecordsNothing() public {
        (uint256 id,) = _collectingCohort(1000, 15_000, investor, 1000e6);
        vm.recordLogs();
        vm.prank(address(router));
        cohorts.markRecovered(id, 0);
        assertEq(vm.getRecordedLogs().length, 0);
        assertEq(cohorts.getCohort(id).recovered, 0);
    }

    function testUnknownCohortsAreRejected() public {
        vm.expectRevert(_invalid("Invalid cohort ID"));
        cohorts.closeRound(99);
        vm.expectRevert(_invalid("Invalid cohort ID"));
        cohorts.getCohort(99);
    }

    function testACohortThatIsNotCollectingHoldsNoShare() public {
        uint256 id = _cohort(0, 1000, 15_000, 1000e6);
        assertEq(cohorts.collectingBps(id), 0, "nothing is collected while raising");
        assertEq(cohorts.payableNow(id), 0);
        assertEq(cohorts.owedTo(id, investor), 0, "nobody invested yet");
        assertEq(cohorts.reservedBps(id), 1000, "the whole share is reserved while raising");

        _invest(id, investor, 500e6);
        cohorts.failRound(id);
        assertEq(cohorts.reservedBps(id), 0, "a failed round frees its reservation");
        assertEq(cohorts.owedTo(id, investor), 0);
    }
}
