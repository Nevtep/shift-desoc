// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {CohortStack} from "test/mocks/CohortStack.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice SHI-342: what rounds and their milestones must refuse
contract InvestmentCohortManagerGuardsTest is CohortStack {
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        _deployStack();
    }

    function _invalid(string memory reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Errors.InvalidInput.selector, reason);
    }

    function _badMilestone(InvestmentCohortManager.MilestoneStatus status) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(InvestmentCohortManager.InvalidMilestoneStatus.selector, status);
    }

    function _newManager(address[6] memory a, uint256 communityId) internal returns (InvestmentCohortManager) {
        return new InvestmentCohortManager(a[0], a[1], a[2], a[3], communityId, a[4], a[5]);
    }

    function _dependencies() internal view returns (address[6] memory) {
        return [
            address(am),
            address(cohortRegistry),
            address(vaRegistry),
            address(sbt),
            address(communityRegistry),
            address(usdc)
        ];
    }

    /// @dev Three tranches (50/30/20), fully raised by `investor` and closed: milestone 1 is next
    function _funded() internal returns (uint256 id) {
        id = _round(0, 1000, 1000e6, 100e6, _three());
        _invest(investor, id, 1000e6);
        manager.closeRound(id);
    }

    function _expectRefused(InvestmentCohortManager.RoundTerms memory t, string memory reason) internal {
        vm.expectRevert(_invalid(reason));
        manager.createRound(t);
    }

    /*//////////////////////////////////////////////////////////////
                                  ROUNDS
    //////////////////////////////////////////////////////////////*/

    function testConstructorRejectsMissingDependencies() public {
        for (uint256 i = 0; i < 6; i++) {
            address[6] memory a = _dependencies();
            a[i] = address(0);
            vm.expectRevert(Errors.ZeroAddress.selector);
            _newManager(a, COMMUNITY_ID);
        }
        address[6] memory all = _dependencies();
        vm.expectRevert(_invalid("Invalid communityId"));
        _newManager(all, 0);
    }

    function testCreateRoundRejectsInvalidTranches() public {
        InvestmentCohortManager.RoundTerms memory t = _terms(0, 1000, 1000e6, 100e6, _one());
        t.trancheBps = new uint16[](0);
        _expectRefused(t, "Invalid tranche count");
        t.trancheBps = new uint16[](manager.MAX_TRANCHES() + 1);
        _expectRefused(t, "Invalid tranche count");

        uint16[] memory withZero = _three();
        (withZero[0], withZero[1]) = (8000, 0);
        _expectRefused(_terms(0, 1000, 1000e6, 100e6, withZero), "Zero tranche");
    }

    function testCreateRoundRejectsIncompleteMilestones() public {
        InvestmentCohortManager.RoundTerms memory t = _terms(0, 1000, 1000e6, 100e6, _three());
        t.dueDates = new uint64[](1);
        _expectRefused(t, "Length mismatch");

        t = _terms(0, 1000, 1000e6, 100e6, _three());
        t.milestoneHashes = new bytes32[](1);
        _expectRefused(t, "Length mismatch");

        t = _terms(0, 1000, 1000e6, 100e6, _three());
        t.milestoneHashes[1] = bytes32(0);
        _expectRefused(t, "Empty milestone");

        t = _terms(0, 1000, 1000e6, 100e6, _three());
        t.objectionWindow = 0;
        _expectRefused(t, "Zero objection window");
    }

    function testCreateRoundRejectsADeadlineThatAlreadyPassed() public {
        InvestmentCohortManager.RoundTerms memory t = _terms(0, 1000, 1000e6, 100e6, _one());
        t.deadline = uint64(block.timestamp);
        _expectRefused(t, "Invalid deadline");
    }

    function testInvestRejectsAnEmptyOrOversizedAmount() public {
        uint256 id = _round(0, 1000, type(uint256).max / 1e5, 1, _one());
        bytes32 h = cohortRegistry.getCohort(id).termsHash;
        vm.startPrank(investor);
        vm.expectRevert(_invalid("Invalid amount"));
        manager.invest(id, 0, h, "");
        // The SBT stores the amount in 128 bits: a larger one would be recorded truncated
        vm.expectRevert(_invalid("Invalid amount"));
        manager.invest(id, uint256(type(uint128).max) + 1, h, "");
        vm.stopPrank();
    }

    function testAManagerOnlyTakesInvestmentsForItsOwnRounds() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        bytes32 h = cohortRegistry.getCohort(id).termsHash;
        InvestmentCohortManager other = _newManager(_dependencies(), COMMUNITY_ID);
        vm.prank(investor);
        vm.expectRevert(_invalid("Not a round of this manager"));
        other.invest(id, 1e6, h, "");
    }

    function testARoundClosesOnlyOnce() public {
        uint256 id = _funded();
        vm.expectRevert(_invalid("Round not open"));
        manager.closeRound(id);
        assertEq(usdc.balanceOf(safe), 500e6, "only the first tranche was released");
    }

    function testMoneyStaysInEscrowWhenTheCommunityHasNoTreasury() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        _invest(investor, id, 1000e6);
        ICommunityRegistry.ModuleAddresses memory none;
        communityRegistry.setCommunityModules(COMMUNITY_ID, none);
        vm.expectRevert(Errors.ZeroAddress.selector);
        manager.closeRound(id);
        assertEq(manager.escrowOf(id), 1000e6);
    }

    function testUnknownRoundsAndMilestones() public {
        vm.expectRevert(_invalid("Unknown round"));
        manager.closeRound(99);
        assertEq(manager.escrowOf(99), 0);

        uint256 id = _funded();
        vm.expectRevert(_invalid("No such milestone"));
        manager.dueDate(id, 0);
        vm.expectRevert(_invalid("No such milestone"));
        manager.dueDate(id, 3);
    }

    /*//////////////////////////////////////////////////////////////
                                MILESTONES
    //////////////////////////////////////////////////////////////*/

    function testAMilestoneIsSubmittedOnlyOnce() public {
        uint256 id = _funded();
        manager.submitMilestone(id, keccak256("evidence"));
        vm.expectRevert(_badMilestone(InvestmentCohortManager.MilestoneStatus.SUBMITTED));
        manager.submitMilestone(id, keccak256("other evidence"));
        assertEq(manager.getMilestone(id, 1).evidenceHash, keccak256("evidence"));
    }

    function testOnlyInvestorsObjectAndOnlyWithinTheWindow() public {
        uint256 id = _funded();
        vm.prank(investor);
        vm.expectRevert(_badMilestone(InvestmentCohortManager.MilestoneStatus.NONE));
        manager.objectMilestone(id);

        manager.submitMilestone(id, keccak256("evidence"));
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        manager.objectMilestone(id);

        vm.warp(manager.getMilestone(id, 1).windowEnd + 1);
        vm.prank(investor);
        vm.expectRevert(_invalid("Window ended"));
        manager.objectMilestone(id);
    }

    function testTheJuryIsOnlyForObjectedMilestones() public {
        uint256 id = _funded();
        manager.submitMilestone(id, keccak256("evidence"));
        vm.expectRevert(_badMilestone(InvestmentCohortManager.MilestoneStatus.SUBMITTED));
        manager.requestArbitration(id);
    }

    function testARoundWithoutMilestonesHasNoJury() public {
        uint256 id = _round(0, 1000, 1000e6, 100e6, _one());
        vm.expectRevert(InvestmentCohortManager.NoArbitrator.selector);
        manager.arbitrationCost(id);
    }

    function testTheJuryRequestIsUndoneWhenTheExcessCannotBeReturned() public {
        uint256 id = _funded();
        arbitrator.setCost(1 ether);
        manager.submitMilestone(id, keccak256("evidence"));
        vm.prank(investor);
        manager.objectMilestone(id);

        // This contract has no receive function, so returning the excess fails
        vm.deal(address(this), 2 ether);
        vm.expectRevert(_invalid("Refund failed"));
        manager.requestArbitration{value: 2 ether}(id);
        assertEq(
            uint8(manager.getMilestone(id, 1).status), uint8(InvestmentCohortManager.MilestoneStatus.OBJECTED)
        );
        assertEq(address(this).balance, 2 ether);
    }
}
