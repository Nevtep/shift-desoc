// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {GovernorCountingSimple} from "@openzeppelin/contracts/governance/extensions/GovernorCountingSimple.sol";
import {GovernorTimelockFixture} from "./ShiftGovernorTimelock.t.sol";

/// @notice SHI-285 T4: 51% participation quorum with OpenZeppelin standard counting, no clamp on delegated power.
contract ShiftGovernorQuorumTest is GovernorTimelockFixture {
    address internal a = address(0xA1);
    address internal b = address(0xB1);
    address internal c = address(0xC1);

    function setUp() public {
        _deployFixture();
        // 3 holders: below CAP_MIN_MEMBERS so the holdings cap does not interfere with this test
        membershipToken.mint(a, 30 ether, "a");
        membershipToken.mint(b, 21 ether, "b");
        membershipToken.mint(c, 49 ether, "c");
        vm.warp(vm.getBlockTimestamp() + 1);
        timelock.grantRole(timelock.PROPOSER_ROLE(), address(governor));
        timelock.grantRole(timelock.EXECUTOR_ROLE(), address(governor));
        timelock.grantRole(timelock.CANCELLER_ROLE(), address(governor));
    }

    uint256 internal nonce;

    function _propose(address proposer) internal returns (uint256 id, address[] memory t, uint256[] memory v, bytes[] memory d) {
        t = new address[](1);
        v = new uint256[](1);
        d = new bytes[](1);
        t[0] = address(governor);
        d[0] = abi.encodeCall(governor.setVotingDelay, (2 days));
        vm.prank(proposer);
        id = governor.propose(t, v, d, string.concat("p", vm.toString(nonce++)));
    }

    function _active(uint256 id) internal {
        vm.warp(governor.proposalSnapshot(id) + 1);
    }

    function _end(uint256 id) internal {
        vm.warp(governor.proposalDeadline(id) + 1);
    }

    function testQuorumIs51PercentOfTotalSupply() public view {
        assertEq(governor.quorumNumerator(), 51);
        assertEq(governor.quorum(vm.getBlockTimestamp() - 1), 51 ether);
    }

    function testFortyPercentParticipationIsDefeatedWithZeroAgainst() public {
        (uint256 id2,,,) = _propose(b);
        _active(id2);
        vm.prank(a);
        governor.castVote(id2, 1);
        _end(id2);
        assertEq(uint8(governor.state(id2)), uint8(IGovernor.ProposalState.Defeated));
        (uint256 against, uint256 forVotes,) = governor.proposalVotes(id2);
        assertEq(against, 0, "nobody voted is not against");
        assertEq(forVotes, 30 ether);
    }

    function testForPlusAbstainReachesQuorumAndSucceeds() public {
        (uint256 id,,,) = _propose(a);
        _active(id);
        vm.prank(a);
        governor.castVote(id, 1); // for 30
        vm.prank(b);
        governor.castVote(id, 2); // abstain 21
        _end(id);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Succeeded));
    }

    function testAgainstAloneDoesNotReachQuorum() public {
        (uint256 id,,,) = _propose(a);
        _active(id);
        vm.prank(c);
        governor.castVote(id, 0); // against 49 < 51
        vm.prank(a);
        governor.castVote(id, 0); // against 79 total
        _end(id);
        // Against does not count toward quorum: 0 for + 0 abstain < 51 -> Defeated either way
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Defeated));
        (uint256 against,,) = governor.proposalVotes(id);
        assertEq(against, 79 ether);
    }

    function testUndelegatedSupplyStaysInTheDenominator() public {
        vm.prank(c);
        membershipToken.delegate(address(0));
        vm.warp(vm.getBlockTimestamp() + 1);
        (uint256 id,,,) = _propose(a);
        _active(id);
        vm.prank(a);
        governor.castVote(id, 1);
        vm.prank(b);
        governor.castVote(id, 1); // 51 of 100 total supply: exactly the quorum
        _end(id);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Succeeded));

        // but with only a (30) and b (21)... the denominator includes c's undelegated 49: a alone fails
        (uint256 id2,,,) = _propose(a);
        _active(id2);
        vm.prank(a);
        governor.castVote(id2, 1);
        _end(id2);
        assertEq(uint8(governor.state(id2)), uint8(IGovernor.ProposalState.Defeated));
    }

    function testDelegatedPowerAboveOneThirdVotesInFull() public {
        vm.prank(a);
        membershipToken.delegate(c);
        vm.prank(b);
        membershipToken.delegate(c);
        vm.warp(vm.getBlockTimestamp() + 1);
        assertEq(membershipToken.getVotes(c), 100 ether, "no clamp on delegated power");
        (uint256 id,,,) = _propose(c);
        _active(id);
        vm.prank(c);
        governor.castVote(id, 1);
        _end(id);
        (, uint256 forVotes,) = governor.proposalVotes(id);
        assertEq(forVotes, 100 ether);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Succeeded));
    }

    function testExistingCommunityMigratesQuorumThroughAProposal() public {
        // Execute `updateQuorumNumerator(60)` through the timelock; applies only to later snapshots.
        address[] memory t = new address[](1);
        uint256[] memory v = new uint256[](1);
        bytes[] memory d = new bytes[](1);
        t[0] = address(governor);
        d[0] = abi.encodeCall(governor.updateQuorumNumerator, (60));
        vm.prank(c);
        uint256 id = governor.propose(t, v, d, "migrate");
        _active(id);
        vm.prank(c);
        governor.castVote(id, 1);
        vm.prank(a);
        governor.castVote(id, 1);
        _end(id);
        governor.queue(t, v, d, keccak256("migrate"));
        vm.warp(vm.getBlockTimestamp() + MIN_DELAY + 1);
        governor.execute(t, v, d, keccak256("migrate"));
        assertEq(governor.quorumNumerator(), 60);
        // earlier snapshot keeps its 51%
        assertEq(governor.quorum(governor.proposalSnapshot(id)), 51 ether);
    }
}
