// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {ShiftGovernor} from "contracts/core/ShiftGovernor.sol";
import {GovernorTimelockFixture} from "./ShiftGovernorTimelock.t.sol";

/// @dev Target recording which calls executed.
contract MultiChoiceTarget {
    mapping(uint256 => uint256) public slots;

    function set(uint256 slot, uint256 value) external {
        slots[slot] = value;
    }

    function boom() external pure {
        revert("boom");
    }
}

contract ShiftGovernorMultiChoiceTest is GovernorTimelockFixture {
    MultiChoiceTarget internal target;
    address internal voterB = address(0xB0B);
    address internal voterC = address(0xC0C);

    event MultiChoiceWinnerSelected(uint256 indexed proposalId, uint256 winnerIndex, uint256 winnerWeight);

    struct Opts {
        address[][] t;
        uint256[][] v;
        bytes[][] c;
    }

    function setUp() public {
        _deployFixture();
        target = new MultiChoiceTarget();

        membershipToken.mint(voter, 60 ether, "a");
        membershipToken.mint(voterB, 40 ether, "b");
        membershipToken.mint(voterC, 1, "dust");
        vm.prank(voter);
        membershipToken.delegate(voter);
        vm.prank(voterB);
        membershipToken.delegate(voterB);
        vm.prank(voterC);
        membershipToken.delegate(voterC);
        vm.warp(vm.getBlockTimestamp() + 1);

        timelock.grantRole(timelock.PROPOSER_ROLE(), address(governor));
        timelock.grantRole(timelock.EXECUTOR_ROLE(), address(governor));
        timelock.grantRole(timelock.CANCELLER_ROLE(), address(governor));
        timelock.revokeRole(timelock.DEFAULT_ADMIN_ROLE(), deployer);
    }

    // ---------------------------------------------------------------- helpers

    function _call(uint256 slot, uint256 value) internal view returns (address, uint256, bytes memory) {
        return (address(target), 0, abi.encodeCall(MultiChoiceTarget.set, (slot, value)));
    }

    /// @dev 3 options with 2 / 3 / 1 calls writing slots (10,11) / (20,21,22) / (30).
    function _threeOptions() internal view returns (Opts memory o) {
        o.t = new address[][](3);
        o.v = new uint256[][](3);
        o.c = new bytes[][](3);
        uint256[3] memory sizes = [uint256(2), 3, 1];
        uint256[3] memory bases = [uint256(10), 20, 30];
        for (uint256 i = 0; i < 3; i++) {
            o.t[i] = new address[](sizes[i]);
            o.v[i] = new uint256[](sizes[i]);
            o.c[i] = new bytes[](sizes[i]);
            for (uint256 j = 0; j < sizes[i]; j++) {
                (o.t[i][j], o.v[i][j], o.c[i][j]) = _call(bases[i] + j, i + 1);
            }
        }
    }

    function _propose(Opts memory o, string memory description) internal returns (uint256) {
        vm.prank(voter);
        return governor.proposeMultiChoice(o.t, o.v, o.c, description);
    }

    function _w(uint256 a, uint256 b, uint256 c) internal pure returns (uint256[] memory w) {
        w = new uint256[](3);
        w[0] = a;
        w[1] = b;
        w[2] = c;
    }

    function _toActive(uint256 id) internal {
        vm.warp(governor.proposalSnapshot(id) + 1);
    }

    function _envelope(Opts memory o) internal view returns (address[] memory t, uint256[] memory v, bytes[] memory c) {
        return governor.envelopeOf(keccak256(abi.encode(o.t, o.v, o.c)));
    }

    function _queueAndExecute(uint256 id, Opts memory o, string memory description) internal {
        (address[] memory t, uint256[] memory v, bytes[] memory c) = _envelope(o);
        bytes32 dh = keccak256(bytes(description));
        governor.queue(t, v, c, dh);
        vm.warp(vm.getBlockTimestamp() + MIN_DELAY);
        governor.execute(t, v, c, dh);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Executed));
    }

    // ------------------------------------------------------------- S1 / S2 creation

    function testProposeStoresNestedBundlesAndCommitment() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");

        assertTrue(governor.isMultiChoice(id));
        assertEq(governor.numOptionsOf(id), 3);
        assertEq(governor.optionsHashOf(id), keccak256(abi.encode(o.t, o.v, o.c)));

        uint256[3] memory sizes = [uint256(2), 3, 1];
        for (uint256 i = 0; i < 3; i++) {
            (address[] memory t, uint256[] memory v, bytes[] memory c) = governor.multiChoiceOption(id, i);
            assertEq(t.length, sizes[i]);
            assertEq(v.length, sizes[i]);
            assertEq(c.length, sizes[i]);
            assertEq(keccak256(abi.encode(t, v, c)), keccak256(abi.encode(o.t[i], o.v[i], o.c[i])));
        }

        // The OZ proposal id is the standard hash of the envelope.
        (address[] memory et, uint256[] memory ev, bytes[] memory ec) = _envelope(o);
        assertEq(id, governor.hashProposal(et, ev, ec, keccak256(bytes("mc"))));
    }

    function testProposeRejectsFewerThanTwoOrMoreThanTenOptions() public {
        Opts memory o = _threeOptions();
        Opts memory one;
        one.t = new address[][](1);
        one.v = new uint256[][](1);
        one.c = new bytes[][](1);
        one.t[0] = o.t[0];
        one.v[0] = o.v[0];
        one.c[0] = o.c[0];
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidOptionsCount.selector, uint8(1)));
        governor.proposeMultiChoice(one.t, one.v, one.c, "x");

        Opts memory many;
        many.t = new address[][](11);
        many.v = new uint256[][](11);
        many.c = new bytes[][](11);
        for (uint256 i = 0; i < 11; i++) {
            many.t[i] = o.t[2];
            many.v[i] = o.v[2];
            many.c[i] = o.c[2];
        }
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidOptionsCount.selector, uint8(11)));
        governor.proposeMultiChoice(many.t, many.v, many.c, "x");
    }

    function testProposeRejectsMismatchedOuterArrays() public {
        Opts memory o = _threeOptions();
        o.v = new uint256[][](2);
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidMultiChoiceBundle.selector, uint256(0)));
        governor.proposeMultiChoice(o.t, o.v, o.c, "x");
    }

    function testProposeRejectsEmptyAndMisalignedInnerBundles() public {
        Opts memory o = _threeOptions();
        o.t[1] = new address[](0);
        o.v[1] = new uint256[](0);
        o.c[1] = new bytes[](0);
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidMultiChoiceBundle.selector, uint256(1)));
        governor.proposeMultiChoice(o.t, o.v, o.c, "x");

        Opts memory p = _threeOptions();
        p.v[2] = new uint256[](2);
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidMultiChoiceBundle.selector, uint256(2)));
        governor.proposeMultiChoice(p.t, p.v, p.c, "x");
    }

    function testProposeRejectsZeroAndSelfTargets() public {
        Opts memory o = _threeOptions();
        o.t[0][1] = address(0);
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidMultiChoiceBundle.selector, uint256(0)));
        governor.proposeMultiChoice(o.t, o.v, o.c, "x");

        Opts memory p = _threeOptions();
        p.t[1][0] = address(governor);
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.MultiChoiceSelfTarget.selector, uint256(1)));
        governor.proposeMultiChoice(p.t, p.v, p.c, "x");
    }

    function testEnvelopeMarkerCanNeverExecute() public {
        vm.expectRevert(Errors.MultiChoiceEnvelopeNotExecutable.selector);
        governor.multiChoiceEnvelope(bytes32(uint256(1)));
    }

    // ----------------------------------------------------------------- S3 voting

    function testWeightedVotesAccumulatePerOptionAndSumToSnapshotPower() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");
        _toActive(id);

        vm.prank(voter); // 60 ether: 50% / 25% / 25%
        governor.castVoteMultiChoice(id, _w(0.5 ether, 0.25 ether, 0.25 ether), "a");
        vm.prank(voterB); // 40 ether: 0 / 100% / 0
        governor.castVoteMultiChoice(id, _w(0, 1 ether, 0), "b");

        uint256[] memory totals = governor.getMultiChoiceTotals(id);
        assertEq(totals[0], 30 ether);
        assertEq(totals[1], 15 ether + 40 ether);
        assertEq(totals[2], 15 ether);
        assertEq(totals[0] + totals[1] + totals[2], 100 ether);
        assertTrue(governor.hasVoted(id, voter));
        assertEq(governor.getVoterMultiChoiceWeights(id, voter)[0], 0.5 ether);
    }

    function testRemainderGoesToLargestWeightSoCreditedEqualsPower() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");
        _toActive(id);

        // voterC has 1 wei of power: a three-way split would credit zero everywhere without remainder handling.
        vm.prank(voterC);
        governor.castVoteMultiChoice(id, _w(0.2 ether, 0.5 ether, 0.3 ether), "dust");
        uint256[] memory totals = governor.getMultiChoiceTotals(id);
        assertEq(totals[0] + totals[1] + totals[2], 1);
        assertEq(totals[1], 1);
    }

    function testVoteRejections() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");

        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.ProposalNotActive.selector, id, uint8(IGovernor.ProposalState.Pending)));
        governor.castVoteMultiChoice(id, _w(1 ether, 0, 0), "");

        _toActive(id);

        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidWeightsLength.selector, uint256(2), uint8(3)));
        governor.castVoteMultiChoice(id, new uint256[](2), "");

        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidWeightsSum.selector, 0.9 ether));
        governor.castVoteMultiChoice(id, _w(0.9 ether, 0, 0), "");

        vm.prank(address(0xDEAD));
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVotingPower.selector, address(0xDEAD), uint256(1), uint256(0)));
        governor.castVoteMultiChoice(id, _w(1 ether, 0, 0), "");

        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.WrongVotingMode.selector, id));
        governor.castVote(id, 1);

        vm.prank(voter);
        governor.castVoteMultiChoice(id, _w(1 ether, 0, 0), "");
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.MultiChoiceAlreadyVoted.selector, id, voter));
        governor.castVoteMultiChoice(id, _w(0, 1 ether, 0), "");
    }

    function testMultiChoiceVoteRejectedOnBinaryProposal() public {
        address[] memory t = new address[](1);
        uint256[] memory v = new uint256[](1);
        bytes[] memory c = new bytes[](1);
        (t[0], v[0], c[0]) = _call(1, 1);
        vm.prank(voter);
        uint256 id = governor.propose(t, v, c, "bin");
        _toActive(id);
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(Errors.MultiChoiceNotEnabled.selector, id));
        governor.castVoteMultiChoice(id, _w(1 ether, 0, 0), "");
    }

    // ---------------------------------------------------- S4 / S5 outcome + execution

    function testWinnerBundleExecutesAtomicallyAndLosersNever() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");
        _toActive(id);
        vm.prank(voter);
        governor.castVoteMultiChoice(id, _w(0.1 ether, 0.8 ether, 0.1 ether), "");
        vm.prank(voterB);
        governor.castVoteMultiChoice(id, _w(0, 1 ether, 0), "");
        vm.warp(governor.proposalDeadline(id) + 1);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Succeeded));

        (uint256 idx, uint256 weight) = governor.getWinningOption(id);
        assertEq(idx, 1);
        assertEq(weight, 48 ether + 40 ether);

        (address[] memory et, uint256[] memory ev, bytes[] memory ec) = _envelope(o);
        vm.expectEmit(true, false, false, true, address(governor));
        emit MultiChoiceWinnerSelected(id, 1, 88 ether);
        governor.queue(et, ev, ec, keccak256(bytes("mc")));
        vm.warp(vm.getBlockTimestamp() + MIN_DELAY);
        governor.execute(et, ev, ec, keccak256(bytes("mc")));

        assertEq(target.slots(20), 2);
        assertEq(target.slots(21), 2);
        assertEq(target.slots(22), 2);
        assertEq(target.slots(10), 0);
        assertEq(target.slots(11), 0);
        assertEq(target.slots(30), 0);
    }

    function testTieResolvesToLowestIndex() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");
        _toActive(id);
        vm.prank(voter);
        governor.castVoteMultiChoice(id, _w(0, 1 ether, 0), "");
        vm.prank(voterB);
        governor.castVoteMultiChoice(id, _w(0, 0, 1 ether), "");
        // 60 vs 40: not a tie yet; equalise with a split vote from a fresh account is unnecessary, assert winner instead.
        (uint256 idx,) = governor.getWinningOption(id);
        assertEq(idx, 1);

        // True tie: same power on options 0 and 2 resolves to option 0.
        Opts memory p = _threeOptions();
        uint256 id2 = _propose(p, "mc2");
        _toActive(id2);
        vm.prank(voter);
        governor.castVoteMultiChoice(id2, _w(0.5 ether, 0, 0.5 ether), "");
        (uint256 idx2, uint256 w2) = governor.getWinningOption(id2);
        assertEq(idx2, 0);
        assertEq(w2, 30 ether);
    }

    function testNoParticipationOrNoQuorumDefeatsAndHasNoWinner() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");
        vm.warp(governor.proposalDeadline(id) + 1);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Defeated));
        vm.expectRevert(abi.encodeWithSelector(Errors.NoMultiChoiceWinner.selector, id));
        governor.getWinningOption(id);

        // 1 wei out of ~100 ether is below the 51% quorum.
        Opts memory p = _threeOptions();
        uint256 id2 = _propose(p, "mc2");
        _toActive(id2);
        vm.prank(voterC);
        governor.castVoteMultiChoice(id2, _w(1 ether, 0, 0), "");
        vm.warp(governor.proposalDeadline(id2) + 1);
        assertEq(uint8(governor.state(id2)), uint8(IGovernor.ProposalState.Defeated));
    }

    function testMultiChoiceFortyPercentParticipationIsDefeatedAndSixtyPassesQuorum() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc40");
        _toActive(id);
        vm.prank(voterB); // 40 of 100
        governor.castVoteMultiChoice(id, _w(0, 0, 1 ether), "");
        vm.warp(governor.proposalDeadline(id) + 1);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Defeated));

        Opts memory p = _threeOptions();
        uint256 id2 = _propose(p, "mc60");
        _toActive(id2);
        vm.prank(voter); // 60 of 100 reaches the 51% quorum
        governor.castVoteMultiChoice(id2, _w(0, 0, 1 ether), "");
        vm.warp(governor.proposalDeadline(id2) + 1);
        assertEq(uint8(governor.state(id2)), uint8(IGovernor.ProposalState.Succeeded));
    }

    function testRevertingWinnerCallRollsBackTheWholeBundle() public {
        Opts memory o = _threeOptions();
        // Option 1: write slot 20 then revert.
        o.c[1][1] = abi.encodeCall(MultiChoiceTarget.boom, ());
        uint256 id = _propose(o, "mc");
        _toActive(id);
        vm.prank(voter);
        governor.castVoteMultiChoice(id, _w(0, 1 ether, 0), "");
        vm.warp(governor.proposalDeadline(id) + 1);

        (address[] memory et, uint256[] memory ev, bytes[] memory ec) = _envelope(o);
        bytes32 dh = keccak256(bytes("mc"));
        governor.queue(et, ev, ec, dh);
        vm.warp(vm.getBlockTimestamp() + MIN_DELAY);
        vm.expectRevert();
        governor.execute(et, ev, ec, dh);
        assertEq(target.slots(20), 0);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Queued));
    }

    function testCancelAfterQueueClearsTheTimelockOperation() public {
        Opts memory o = _threeOptions();
        uint256 id = _propose(o, "mc");
        _toActive(id);
        vm.prank(voter);
        governor.castVoteMultiChoice(id, _w(1 ether, 0, 0), "");
        vm.warp(governor.proposalDeadline(id) + 1);
        (address[] memory et, uint256[] memory ev, bytes[] memory ec) = _envelope(o);
        bytes32 dh = keccak256(bytes("mc"));
        governor.queue(et, ev, ec, dh);

        // The Governor only lets the proposer cancel while Pending; a queued winner bundle is cancelled
        // by a CANCELLER_ROLE holder on the timelock, exactly like a binary proposal.
        vm.prank(voter);
        vm.expectRevert(abi.encodeWithSelector(IGovernor.GovernorUnableToCancel.selector, id, voter));
        governor.cancel(et, ev, ec, dh);

        bytes32 opId = timelock.hashOperationBatch(o.t[0], o.v[0], o.c[0], 0, bytes20(address(governor)) ^ dh);
        assertTrue(timelock.isOperationPending(opId));
        vm.prank(address(governor));
        timelock.cancel(opId);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Canceled));
        vm.warp(vm.getBlockTimestamp() + MIN_DELAY);
        vm.expectRevert();
        governor.execute(et, ev, ec, dh);
    }

    // ---------------------------------------------------------------- S6 regression

    function testBinaryProposalStillExecutesItsWholeBatch() public {
        address[] memory t = new address[](2);
        uint256[] memory v = new uint256[](2);
        bytes[] memory c = new bytes[](2);
        (t[0], v[0], c[0]) = _call(1, 7);
        (t[1], v[1], c[1]) = _call(2, 8);
        vm.prank(voter);
        uint256 id = governor.propose(t, v, c, "bin");
        _toActive(id);
        vm.prank(voter);
        governor.castVote(id, 1);
        vm.warp(governor.proposalDeadline(id) + 1);
        bytes32 dh = keccak256(bytes("bin"));
        governor.queue(t, v, c, dh);
        vm.warp(vm.getBlockTimestamp() + MIN_DELAY);
        governor.execute(t, v, c, dh);
        assertEq(target.slots(1), 7);
        assertEq(target.slots(2), 8);
        assertFalse(governor.isMultiChoice(id));
    }

    function testExternalCounterApiIsGone() public {
        (bool ok,) = address(governor).call(abi.encodeWithSignature("multiCounter()"));
        assertFalse(ok);
        (ok,) = address(governor).call(abi.encodeWithSignature("initCountingMulti(address)", address(1)));
        assertFalse(ok);
    }
}
