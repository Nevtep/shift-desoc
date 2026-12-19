// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCapParams} from "test/mocks/MockCapParams.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";

/// @notice Failure paths of the verifier roster and of the election lifecycle
contract VerifierElectionGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;

    AccessManager internal am;
    VerifierPowerToken1155 internal vpt;
    VerifierElection internal election;
    address internal params;
    address internal registry;

    address internal alice = makeAddr("alice");

    /// @dev This test contract is the admin of every restricted function
    function setUp() public {
        am = new AccessManager(address(this));
        vpt = new VerifierPowerToken1155(address(am), "uri", COMMUNITY_ID);
        params = address(new MockCapParams());
        registry = address(new MockCommunityRegistry());
        election = _electionWith(registry);
        vpt.initializeCommunity("metadata");
    }

    function _electionWith(address registry_) internal returns (VerifierElection deployed) {
        deployed = new VerifierElection(address(am), address(vpt), COMMUNITY_ID, params, registry_);
        am.grantRole(am.ADMIN_ROLE(), address(deployed), 0);
    }

    function _setOne(address verifier, uint256 weight) internal {
        address[] memory addrs = new address[](1);
        uint256[] memory weights = new uint256[](1);
        addrs[0] = verifier;
        weights[0] = weight;
        election.setVerifierSet(addrs, weights, "cid");
    }

    function testConstructorRejectsAnyMissingAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new VerifierElection(address(0), address(vpt), COMMUNITY_ID, params, registry);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new VerifierElection(address(am), address(vpt), COMMUNITY_ID, address(0), registry);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new VerifierElection(address(am), address(vpt), COMMUNITY_ID, params, address(0));
    }

    function testRosterChangesRejectTheZeroAddress() public {
        // The token rejects the zero address too: silence its mint so only the election's guard can fail
        vm.mockCall(address(vpt), abi.encodeWithSelector(vpt.mint.selector), "");
        vm.expectRevert(Errors.ZeroAddress.selector);
        _setOne(address(0), 1);

        vm.expectRevert(Errors.ZeroAddress.selector);
        election.adjustVerifierPower(address(0), 0, "cid");

        vm.expectRevert(Errors.ZeroAddress.selector);
        election.banVerifiers(new address[](1), "cid");

        vm.expectRevert(Errors.ZeroAddress.selector);
        election.unbanVerifier(address(0), "cid");
    }

    function testSettingALowerWeightBurnsTheExcess() public {
        _setOne(alice, 10);
        _setOne(alice, 4);
        assertEq(vpt.balanceOf(alice, COMMUNITY_ID), 4);
        assertEq(vpt.totalSupply(), 4);
    }

    function testSettingTheSameWeightMovesNoPower() public {
        _setOne(alice, 10);

        vm.recordLogs();
        _setOne(alice, 10);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1, "no mint or burn");
        assertEq(logs[0].topics[0], VerifierElection.VerifierSetUpdated.selector);
        assertEq(vpt.balanceOf(alice, COMMUNITY_ID), 10);
    }

    function testAdjustingToTheSamePowerMovesNoPower() public {
        _setOne(alice, 10);

        vm.recordLogs();
        election.adjustVerifierPower(alice, 10, "cid");

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1, "no mint or burn");
        assertEq(logs[0].topics[0], VerifierElection.VerifierPowerAdjusted.selector);
        assertEq(vpt.balanceOf(alice, COMMUNITY_ID), 10);
    }

    function testAnElectionNeedsBothWindows() public {
        bytes memory windowsRequired = abi.encodeWithSelector(Errors.InvalidInput.selector, "Windows required");
        vm.expectRevert(windowsRequired);
        election.createElection(1, 0, 1 days, "cid");
        vm.expectRevert(windowsRequired);
        election.createElection(1, 1 days, 0, "cid");
    }

    function testUnknownElectionsCannotBeUsed() public {
        bytes memory unknown = abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown election");
        // Ids start at 1 and none was created yet
        for (uint256 id = 0; id < 2; id++) {
            vm.expectRevert(unknown);
            election.getElection(id);
            vm.expectRevert(unknown);
            election.getCandidates(id);
            vm.expectRevert(unknown);
            election.applyAsCandidate(id, "cid");
            vm.expectRevert(unknown);
            election.vote(id, alice);
            vm.expectRevert(unknown);
            election.finalize(id);
        }
    }

    function testAnElectionNeedsARegistryThatAnswers() public {
        bytes memory lookupFailed = abi.encodeWithSelector(Errors.InvalidInput.selector, "Registry lookup failed");

        // An address without code answers with no data
        VerifierElection orphan = _electionWith(makeAddr("no code"));
        vm.expectRevert(lookupFailed);
        orphan.createElection(1, 1 days, 1 days, "cid");

        // A contract without getCommunityModules reverts
        orphan = _electionWith(params);
        vm.expectRevert(lookupFailed);
        orphan.createElection(1, 1 days, 1 days, "cid");
    }

    function testAnElectionNeedsARegisteredMembershipToken() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        election.createElection(1, 1 days, 1 days, "cid");
    }
}
