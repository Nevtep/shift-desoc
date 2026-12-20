// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {Votes} from "@openzeppelin/contracts/governance/utils/Votes.sol";
import {GovernorTimelockFixture} from "./ShiftGovernorTimelock.t.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {MembershipTokenERC20Votes} from "contracts/tokens/MembershipTokenERC20Votes.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice SHI-347: voting is measured in seconds, not in blocks, with the real Shift contracts.
abstract contract VotingClockFixture is GovernorTimelockFixture {
    uint256 internal constant START = 1_800_000_000;

    address internal lender = makeAddr("lender");
    address internal borrower = makeAddr("borrower");
    address internal memberC = makeAddr("memberC");
    address internal memberD = makeAddr("memberD");

    /// @dev Four members of 25 each: the holdings cap (33.33%) is active.
    function _deployMembers() internal {
        vm.warp(START);
        _deployFixture();
        address[] memory members = new address[](4);
        uint256[] memory amounts = new uint256[](4);
        (members[0], members[1], members[2], members[3]) = (voter, lender, memberC, memberD);
        for (uint256 i = 0; i < 4; i++) amounts[i] = 25 ether;
        membershipToken.batchMint(members, amounts, "members");
        timelock.grantRole(timelock.PROPOSER_ROLE(), address(governor));
        timelock.grantRole(timelock.EXECUTOR_ROLE(), address(governor));
        _pass(1);
    }

    function _pass(uint256 secondsPassed) internal {
        vm.warp(vm.getBlockTimestamp() + secondsPassed);
    }

    function _mine(uint256 blocks) internal {
        vm.roll(vm.getBlockNumber() + blocks);
    }
}

contract VotingClockTest is VotingClockFixture {
    function setUp() public {
        _deployMembers();
    }

    function _propose() internal returns (uint256) {
        address[] memory targets = new address[](1);
        targets[0] = address(0xCAFE);
        vm.prank(voter);
        return governor.propose(targets, new uint256[](1), new bytes[](1), "proposal");
    }

    function _proposeTwoOptions() internal returns (uint256) {
        address[][] memory targets = new address[][](2);
        uint256[][] memory values = new uint256[][](2);
        bytes[][] memory calldatas = new bytes[][](2);
        for (uint256 i = 0; i < 2; i++) {
            targets[i] = new address[](1);
            targets[i][0] = address(uint160(0xCAFE + i));
            values[i] = new uint256[](1);
            calldatas[i] = new bytes[](1);
        }
        vm.prank(voter);
        return governor.proposeMultiChoice(targets, values, calldatas, "two options");
    }

    function _assertState(uint256 id, IGovernor.ProposalState expected) internal view {
        assertEq(uint8(governor.state(id)), uint8(expected));
    }

    function _notActive(uint256 id) internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            IGovernor.GovernorUnexpectedProposalState.selector,
            id,
            governor.state(id),
            bytes32(uint256(1) << uint8(IGovernor.ProposalState.Active))
        );
    }

    // ------------------------------------------------------------------ S1 clock

    function testTokenAndGovernorReportSeconds() public {
        assertEq(membershipToken.CLOCK_MODE(), "mode=timestamp");
        assertEq(governor.CLOCK_MODE(), "mode=timestamp");

        _mine(5_000_000);
        assertEq(membershipToken.clock(), START + 1);
        assertEq(governor.clock(), START + 1);

        _pass(123);
        assertEq(membershipToken.clock(), START + 124);
        assertEq(governor.clock(), START + 124);
    }

    // --------------------------------------------------------------- S2 deadlines

    function testVotingOpensAfterOneDayAndClosesFiveDaysLaterWhateverTheBlocks() public {
        uint256 created = vm.getBlockTimestamp();
        uint256 id = _propose();
        uint256 opens = created + 86_400;
        uint256 closes = opens + 432_000;
        assertEq(governor.proposalSnapshot(id), opens);
        assertEq(governor.proposalDeadline(id), closes);

        // Millions of blocks in the same second do not open the vote.
        _mine(5_000_000);
        _assertState(id, IGovernor.ProposalState.Pending);
        vm.warp(opens);
        _mine(5_000_000);
        bytes memory notActive = _notActive(id);
        vm.prank(voter);
        vm.expectRevert(notActive);
        governor.castVote(id, 1);

        vm.warp(opens + 1);
        _assertState(id, IGovernor.ProposalState.Active);
        vm.prank(voter);
        governor.castVote(id, 1);

        // Nor do they close it.
        _mine(5_000_000);
        _assertState(id, IGovernor.ProposalState.Active);
        vm.warp(closes);
        _mine(5_000_000);
        _assertState(id, IGovernor.ProposalState.Active);
        vm.prank(lender);
        governor.castVote(id, 1);

        // Without a single new block, the vote closes when the time is over.
        vm.warp(closes + 1);
        notActive = _notActive(id);
        vm.prank(memberC);
        vm.expectRevert(notActive);
        governor.castVote(id, 1);
        _assertState(id, IGovernor.ProposalState.Defeated); // 50 of 100, below the 51% quorum
        assertEq(governor.proposalSnapshot(id), opens);
        assertEq(governor.proposalDeadline(id), closes);
    }

    // ----------------------------------------------------------- S3 borrowed votes

    /// @dev Borrow and return within the second whose power the proposals read, over several blocks.
    function _borrowAndReturnAt(uint256 snapshot) internal {
        vm.warp(snapshot);
        vm.prank(lender);
        membershipToken.transfer(borrower, 25 ether);
        _mine(2);
        // The automatic delegation gives the borrower live votes at once.
        assertEq(membershipToken.delegates(borrower), borrower);
        assertEq(membershipToken.getVotes(borrower), 25 ether);
        _mine(2);
        vm.prank(borrower);
        membershipToken.transfer(lender, 25 ether);
        _mine(1);
        assertEq(vm.getBlockTimestamp(), snapshot);
    }

    function testVotesBorrowedAndReturnedWithinASecondAreWorthZero() public {
        uint256 id = _propose();
        uint256 snapshot = governor.proposalSnapshot(id);
        _borrowAndReturnAt(snapshot);

        vm.warp(snapshot + 1);
        assertEq(membershipToken.getPastVotes(borrower, snapshot), 0);
        assertEq(membershipToken.getPastVotes(lender, snapshot), 25 ether);
        assertEq(membershipToken.getPastTotalSupply(snapshot), 100 ether);

        vm.prank(borrower);
        assertEq(governor.castVote(id, 1), 0);
        (, uint256 forVotes,) = governor.proposalVotes(id);
        assertEq(forVotes, 0);
        vm.prank(lender);
        assertEq(governor.castVote(id, 1), 25 ether);
    }

    function testBorrowedVotesCannotBackAMultiChoiceOption() public {
        uint256 id = _proposeTwoOptions();
        uint256 snapshot = governor.proposalSnapshot(id);
        _borrowAndReturnAt(snapshot);

        vm.warp(snapshot + 1);
        uint256[] memory weights = new uint256[](2);
        weights[0] = 1e18;
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVotingPower.selector, borrower, 1, 0));
        governor.castVoteMultiChoice(id, weights, "");
    }

    function testBorrowedVotesCannotBeUsedDuringTheSameSecond() public {
        uint256 id = _propose();
        uint256 snapshot = governor.proposalSnapshot(id);
        vm.warp(snapshot);
        vm.prank(lender);
        membershipToken.transfer(borrower, 25 ether);
        _mine(1);

        bytes memory notActive = _notActive(id);
        vm.prank(borrower);
        vm.expectRevert(notActive);
        governor.castVote(id, 1);
        vm.expectRevert(abi.encodeWithSelector(Votes.ERC5805FutureLookup.selector, snapshot, snapshot));
        membershipToken.getPastVotes(borrower, snapshot);
    }

    function testTheHoldingsCapStillLimitsWhatCanBeBorrowed() public {
        vm.prank(lender);
        membershipToken.transfer(borrower, 25 ether);
        vm.prank(memberC);
        vm.expectRevert(
            abi.encodeWithSelector(
                MembershipTokenERC20Votes.HoldingCapExceeded.selector, borrower, 35 ether, 33.33 ether
            )
        );
        membershipToken.transfer(borrower, 10 ether);
    }

    function testFuzzThePowerOfAnEndedSecondNeverChanges(uint96 amount, uint32 blocks, uint32 later) public {
        amount = uint96(bound(amount, 1, 8 ether));
        uint256 second = vm.getBlockTimestamp();
        vm.prank(lender);
        membershipToken.transfer(memberC, amount);

        vm.warp(second + 1);
        uint256 lenderVotes = membershipToken.getPastVotes(lender, second);
        uint256 memberVotes = membershipToken.getPastVotes(memberC, second);
        assertEq(lenderVotes, 25 ether - amount);
        assertEq(memberVotes, 25 ether + amount);

        _mine(blocks);
        vm.prank(memberC);
        membershipToken.transfer(lender, amount);
        _pass(later);
        assertEq(membershipToken.getPastVotes(lender, second), lenderVotes);
        assertEq(membershipToken.getPastVotes(memberC, second), memberVotes);
    }
}

/// @notice Verifier elections weigh votes with the same clock, through the real registry and token.
contract VotingClockElectionTest is VotingClockFixture {
    VerifierElection internal election;

    function setUp() public {
        _deployMembers();
        communityRegistry.setModuleAddress(communityId, keccak256("membershipToken"), address(membershipToken));
        VerifierPowerToken1155 vpt = new VerifierPowerToken1155(address(accessManager), "uri/", communityId);
        election = new VerifierElection(
            address(accessManager), address(vpt), communityId, address(paramController), address(communityRegistry)
        );
        vpt.initializeCommunity("m");
        accessManager.grantRole(accessManager.ADMIN_ROLE(), address(election), 0);
    }

    function _createElection() internal returns (uint256 id, uint256 snapshot) {
        id = election.createElection(1, 1 days, 2 days, "rules");
        (,,, snapshot,,,) = election.getElection(id);
        assertEq(snapshot, vm.getBlockTimestamp());
    }

    function testElectionWeighsVotesAtTheSecondItWasCreated() public {
        (uint256 id, uint256 snapshot) = _createElection();
        // Borrowed and returned within the creation second: worth nothing.
        vm.prank(lender);
        membershipToken.transfer(borrower, 25 ether);
        _mine(3);
        vm.prank(borrower);
        membershipToken.transfer(lender, 25 ether);

        vm.warp(snapshot + 1);
        vm.prank(memberC);
        election.applyAsCandidate(id, "c");
        vm.prank(memberD);
        election.applyAsCandidate(id, "d");
        // Moved after the snapshot: the weight stays with the lender.
        vm.prank(lender);
        membershipToken.transfer(borrower, 25 ether);

        vm.warp(snapshot + 1 days + 1);
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No voting power at snapshot"));
        election.vote(id, memberC);
        vm.prank(lender);
        election.vote(id, memberC);
        assertEq(election.tally(id, memberC), 25 ether);

        vm.warp(snapshot + 3 days + 1);
        election.finalize(id);
        (,,,,, address[] memory winners,) = election.getElection(id);
        assertEq(winners.length, 1);
        assertEq(winners[0], memberC);
    }

    /// @dev The power of a second can only be read once that second has ended.
    function testMinimumVotesAreCheckedFromTheNextSecond() public {
        paramController.setUint256(communityId, election.ELECTION_MIN_CANDIDATE_VOTES(), 25 ether);
        (uint256 id, uint256 snapshot) = _createElection();
        _mine(10);
        vm.prank(memberC);
        vm.expectRevert(abi.encodeWithSelector(Votes.ERC5805FutureLookup.selector, snapshot, snapshot));
        election.applyAsCandidate(id, "c");

        vm.warp(snapshot + 1);
        vm.prank(memberC);
        election.applyAsCandidate(id, "c");
        vm.prank(borrower);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Below minimum membership votes"));
        election.applyAsCandidate(id, "b");
    }
}
