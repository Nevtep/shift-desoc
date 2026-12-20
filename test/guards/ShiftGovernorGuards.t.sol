// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GovernorTimelockFixture} from "test/ShiftGovernorTimelock.t.sol";

contract ShiftGovernorGuardsTest is GovernorTimelockFixture {
    function setUp() public {
        _deployFixture();
        timelock.grantRole(timelock.PROPOSER_ROLE(), address(governor));
        membershipToken.mint(voter, 100 ether, "member");
        vm.prank(voter);
        membershipToken.delegate(voter);
        vm.warp(vm.getBlockTimestamp() + 1);
    }

    /// @dev Two options with one empty call each
    function _propose() internal returns (uint256) {
        address[][] memory targets = new address[][](2);
        uint256[][] memory values = new uint256[][](2);
        bytes[][] memory calldatas = new bytes[][](2);
        for (uint256 i = 0; i < 2; i++) {
            targets[i] = new address[](1);
            targets[i][0] = address(uint160(0xCAFE + i));
            values[i] = new uint256[](1);
            calldatas[i] = new bytes[](1);
        }
        return governor.proposeMultiChoice(targets, values, calldatas, "two options");
    }

    function _vote(uint256 proposalId) internal {
        uint256[] memory weights = new uint256[](2);
        weights[0] = 0.25e18;
        weights[1] = 0.75e18;
        vm.warp(governor.proposalSnapshot(proposalId) + 1);
        vm.prank(voter);
        governor.castVoteMultiChoice(proposalId, weights, "");
        vm.warp(governor.proposalDeadline(proposalId) + 1);
    }

    function testAQueuedProposalReportsItsFrozenWinner() public {
        uint256 proposalId = _propose();
        _vote(proposalId);
        (address[] memory t, uint256[] memory v, bytes[] memory c) =
            governor.envelopeOf(governor.optionsHashOf(proposalId));
        governor.queue(t, v, c, keccak256("two options"));

        (uint256 index, uint256 weight) = governor.getWinningOption(proposalId);
        assertEq(index, 1);
        assertEq(weight, 75 ether);
    }
}
