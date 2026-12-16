// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {VerifierElection} from "../contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "../contracts/tokens/VerifierPowerToken1155.sol";
import {Errors} from "../contracts/libs/Errors.sol";

contract MockElectionVotes {
    mapping(address => mapping(uint256 => uint256)) public pastVotes;
    uint256 public time = 100;

    function clock() external view returns (uint48) {
        return uint48(time);
    }

    function advance(uint256 n) external {
        time += n;
    }

    function setVotes(address a, uint256 t, uint256 v) external {
        pastVotes[a][t] = v;
    }

    function getPastVotes(address a, uint256 t) external view returns (uint256) {
        require(t < time, "future lookup");
        return pastVotes[a][t];
    }
}

contract MockElectionRegistry {
    address public token;

    constructor(address t) {
        token = t;
    }

    // Matches the first two words of CommunityRegistry.ModuleAddresses
    function getCommunityModules(uint256) external view returns (address, address) {
        return (address(0), token);
    }
}

contract MockElectionParams {
    mapping(bytes32 => uint256) public values;

    function set(bytes32 k, uint256 v) external {
        values[k] = v;
    }

    function getUint256(uint256, bytes32 k) external view returns (uint256) {
        return values[k];
    }
}

contract VerifierElectionLifecycleTest is Test {
    event ElectionFinalized(uint256 indexed communityId, uint256 indexed electionId, address[] winners);

    VerifierElection election;
    VerifierPowerToken1155 vpt;
    AccessManager am;
    MockElectionVotes votes;
    MockElectionRegistry registry;
    MockElectionParams params;

    address admin = makeAddr("admin");
    address alice = makeAddr("alice");
    address bob = makeAddr("bob");
    address carol = makeAddr("carol");
    address v1 = makeAddr("v1");
    address v2 = makeAddr("v2");
    address v3 = makeAddr("v3");
    address stranger = makeAddr("stranger");

    uint256 constant CID = 1;

    function setUp() public {
        am = new AccessManager(admin);
        vpt = new VerifierPowerToken1155(address(am), "uri/", CID);
        votes = new MockElectionVotes();
        registry = new MockElectionRegistry(address(votes));
        params = new MockElectionParams();
        election = new VerifierElection(address(am), address(vpt), CID, address(params), address(registry));

        vm.startPrank(admin);
        bytes4[] memory sel = new bytes4[](5);
        sel[0] = election.setVerifierSet.selector;
        sel[1] = election.banVerifiers.selector;
        sel[2] = election.unbanVerifier.selector;
        sel[3] = election.adjustVerifierPower.selector;
        sel[4] = election.createElection.selector;
        am.setTargetFunctionRole(address(election), sel, am.ADMIN_ROLE());
        bytes4[] memory vs = new bytes4[](5);
        vs[0] = bytes4(keccak256("initializeCommunity(string)"));
        vs[1] = bytes4(keccak256("mint(address,uint256,string)"));
        vs[2] = bytes4(keccak256("burn(address,uint256,string)"));
        vs[3] = bytes4(keccak256("batchMint(address[],uint256[],string)"));
        vs[4] = bytes4(keccak256("batchBurn(address[],uint256[],string)"));
        am.setTargetFunctionRole(address(vpt), vs, am.ADMIN_ROLE());
        am.grantRole(am.ADMIN_ROLE(), address(election), 0);
        vpt.initializeCommunity("m");
        vm.stopPrank();
    }

    function _create(uint8 seats) internal returns (uint256 id) {
        vm.prank(admin);
        id = election.createElection(seats, 1 days, 2 days, 90 days, "cid-meta");
    }

    function _open(uint8 seats) internal returns (uint256 id) {
        id = _create(seats);
        // snapshot was taken at creation (clock 100); make it readable
        votes.advance(1);
    }

    // S1: createElection is restricted and records the election
    function testCreateElectionRestricted() public {
        vm.prank(stranger);
        vm.expectRevert();
        election.createElection(2, 1 days, 2 days, 90 days, "m");
    }

    function testCreateElectionStoresWindowsAndSnapshot() public {
        uint256 id = _create(2);
        (uint8 seats, uint64 applyEnd, uint64 voteEnd, uint64 term, uint256 snapshot,,,) = election.getElection(id);
        assertEq(id, 1);
        assertEq(seats, 2);
        assertEq(applyEnd, uint64(block.timestamp + 1 days));
        assertEq(voteEnd, uint64(block.timestamp + 3 days));
        assertEq(term, 90 days);
        assertEq(snapshot, 100);
    }

    function testCreateElectionRejectsZeroSeatsAndEnforcesParamCaps() public {
        vm.startPrank(admin);
        vm.expectRevert();
        election.createElection(0, 1 days, 2 days, 90 days, "m");
        vm.stopPrank();

        params.set(keccak256("ELECTION_MAX_SEATS"), 3);
        vm.prank(admin);
        vm.expectRevert();
        election.createElection(4, 1 days, 2 days, 90 days, "m");

        params.set(keccak256("ELECTION_MIN_WINDOW"), 2 days);
        vm.prank(admin);
        vm.expectRevert();
        election.createElection(2, 1 days, 2 days, 90 days, "m");
        // vote window ok, apply window too short
        vm.prank(admin);
        vm.expectRevert();
        election.createElection(2, 1 days, 3 days, 90 days, "m");
    }

    // S2: apply
    function testApplyRecordsCandidateOnceWithinWindow() public {
        uint256 id = _open(2);
        votes.setVotes(alice, 100, 5);
        vm.prank(alice);
        election.applyAsCandidate(id, "platform-alice");
        (address[] memory cands,) = election.getCandidates(id);
        assertEq(cands.length, 1);
        assertEq(cands[0], alice);

        vm.prank(alice);
        vm.expectRevert();
        election.applyAsCandidate(id, "again");

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(bob);
        vm.expectRevert();
        election.applyAsCandidate(id, "late");
    }

    function testApplyRequiresMinVotesBannedAndCid() public {
        params.set(keccak256("ELECTION_MIN_CANDIDATE_VOTES"), 3);
        uint256 id = _open(2);
        votes.setVotes(alice, 100, 2);
        vm.prank(alice);
        vm.expectRevert();
        election.applyAsCandidate(id, "x");

        votes.setVotes(bob, 100, 3);
        vm.prank(bob);
        vm.expectRevert();
        election.applyAsCandidate(id, "");

        vm.prank(admin);
        election.banVerifiers(_arr(bob), "ban");
        vm.prank(bob);
        vm.expectRevert();
        election.applyAsCandidate(id, "x");
    }

    // S3: vote
    function _applyAll(uint256 id) internal {
        votes.setVotes(alice, 100, 1);
        votes.setVotes(bob, 100, 1);
        votes.setVotes(carol, 100, 1);
        vm.prank(alice);
        election.applyAsCandidate(id, "a");
        vm.prank(bob);
        election.applyAsCandidate(id, "b");
        vm.prank(carol);
        election.applyAsCandidate(id, "c");
        vm.warp(block.timestamp + 1 days + 1);
    }

    function testVoteUsesSnapshotWeightAndOneVotePerVoter() public {
        uint256 id = _open(2);
        _applyAll(id);
        votes.setVotes(v1, 100, 7);
        vm.prank(v1);
        election.vote(id, alice);
        assertEq(election.tally(id, alice), 7);

        vm.prank(v1);
        vm.expectRevert();
        election.vote(id, bob);
    }

    function testVoteRejectsOutsideWindowNonCandidateAndZeroWeight() public {
        uint256 id = _open(2);
        votes.setVotes(v1, 100, 4);
        vm.prank(alice);
        election.applyAsCandidate(id, "a");
        // still in application window
        vm.prank(v1);
        vm.expectRevert();
        election.vote(id, alice);

        vm.warp(block.timestamp + 1 days + 1);
        vm.prank(v1);
        vm.expectRevert();
        election.vote(id, bob); // not a candidate
        vm.prank(stranger);
        vm.expectRevert();
        election.vote(id, alice); // zero weight

        vm.warp(block.timestamp + 2 days + 1);
        vm.prank(v1);
        vm.expectRevert();
        election.vote(id, alice); // closed
    }

    // S4: finalize
    function _voteAndClose(uint256 id) internal {
        votes.setVotes(v1, 100, 10);
        votes.setVotes(v2, 100, 6);
        votes.setVotes(v3, 100, 3);
        vm.prank(v1);
        election.vote(id, bob);
        vm.prank(v2);
        election.vote(id, alice);
        vm.prank(v3);
        election.vote(id, carol);
        vm.warp(block.timestamp + 2 days + 1);
    }

    function testFinalizeBeforeWindowEndReverts() public {
        uint256 id = _open(2);
        _applyAll(id);
        vm.expectRevert();
        election.finalize(id);
    }

    function testFinalizeGrantsVptToTopSeatsViaSetVerifierSet() public {
        uint256 id = _open(2);
        _applyAll(id);
        _voteAndClose(id);

        vm.prank(stranger); // permissionless
        election.finalize(id);

        assertEq(vpt.balanceOf(bob, CID), 1);
        assertEq(vpt.balanceOf(alice, CID), 1);
        assertEq(vpt.balanceOf(carol, CID), 0);
        (address[] memory vers,,,,) = election.getVerifierSet();
        assertEq(vers.length, 2);
        (,,,,, bool finalized, address[] memory winners,) = election.getElection(id);
        assertTrue(finalized);
        assertEq(winners.length, 2);
        assertEq(winners[0], bob);
        assertEq(winners[1], alice);

        vm.expectRevert();
        election.finalize(id);
    }

    function testFinalizeEmitsWinnersWithoutTermEnd() public {
        uint256 id = _open(2);
        _applyAll(id);
        _voteAndClose(id);
        address[] memory winners = new address[](2);
        winners[0] = bob;
        winners[1] = alice;

        vm.expectEmit(true, true, false, true, address(election));
        emit ElectionFinalized(election.communityId(), id, winners);
        election.finalize(id);
    }

    function testFinalizeSkipsCandidatesBannedAfterApplying() public {
        uint256 id = _open(2);
        _applyAll(id);
        _voteAndClose(id);
        vm.prank(admin);
        election.banVerifiers(_arr(bob), "ban");

        election.finalize(id);
        assertEq(vpt.balanceOf(bob, CID), 0);
        assertEq(vpt.balanceOf(alice, CID), 1);
        assertEq(vpt.balanceOf(carol, CID), 1);
    }

    function testFinalizeWithNoVotesLeavesRosterUntouched() public {
        uint256 id = _open(2);
        _applyAll(id);
        vm.prank(admin);
        election.setVerifierSet(_arr(v1), _w(1), "seed");
        vm.warp(block.timestamp + 3 days + 1);

        election.finalize(id);
        assertEq(vpt.balanceOf(v1, CID), 1);
        (,,,,, bool finalized, address[] memory winners,) = election.getElection(id);
        assertTrue(finalized);
        assertEq(winners.length, 0);
    }

    function testTieBrokenByEarlierApplication() public {
        uint256 id = _open(1);
        _applyAll(id);
        votes.setVotes(v1, 100, 5);
        votes.setVotes(v2, 100, 5);
        vm.prank(v1);
        election.vote(id, carol);
        vm.prank(v2);
        election.vote(id, alice);
        vm.warp(block.timestamp + 2 days + 1);
        election.finalize(id);
        assertEq(vpt.balanceOf(alice, CID), 1); // applied first
        assertEq(vpt.balanceOf(carol, CID), 0);
    }

    function testSetVerifierSetStillRestricted() public {
        vm.prank(stranger);
        vm.expectRevert();
        election.setVerifierSet(_arr(v1), _w(1), "x");
    }

    function _arr(address a) internal pure returns (address[] memory r) {
        r = new address[](1);
        r[0] = a;
    }

    function _w(uint256 w) internal pure returns (uint256[] memory r) {
        r = new uint256[](1);
        r[0] = w;
    }
}
