// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {CommerceDisputes} from "../contracts/modules/CommerceDisputes.sol";
import {VerifierManager} from "../contracts/modules/VerifierManager.sol";
import {VerifierElection} from "../contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "../contracts/tokens/VerifierPowerToken1155.sol";
import {ParamController} from "../contracts/modules/ParamController.sol";
import {Errors} from "../contracts/libs/Errors.sol";
import {Roles} from "../contracts/libs/Roles.sol";
import {MockCommunityRegistry} from "./mocks/MockCommunityRegistry.sol";

contract MockDisputeReceiver {
    uint256 public lastDisputeId;
    uint8 public lastOutcome;
    uint256 public calls;

    function onDisputeResolved(uint256 disputeId, uint8 outcome) external {
        lastDisputeId = disputeId;
        lastOutcome = outcome;
        calls++;
    }
}

/// @notice SHI-51: jury path for commerce disputes with deterministic finalization
contract CommerceDisputesJuryTest is Test {
    uint256 constant COMMUNITY_ID = 1;

    AccessManager accessManager;
    VerifierManager verifierManager;
    VerifierElection verifierElection;
    VerifierPowerToken1155 vpt;
    ParamController paramController;
    MockCommunityRegistry registry;
    CommerceDisputes disputes;
    MockDisputeReceiver receiver;

    address governance = makeAddr("governance");
    address buyer = makeAddr("buyer");
    address seller = makeAddr("seller");
    address[] verifiers;

    event DisputeResolved(
        uint256 indexed disputeId,
        CommerceDisputes.DisputeType disputeType,
        uint256 relatedId,
        CommerceDisputes.DisputeOutcome outcome
    );

    function setUp() public {
        accessManager = new AccessManager(governance);
        vpt = new VerifierPowerToken1155(address(accessManager), "uri/", COMMUNITY_ID);
        verifierElection = new VerifierElection(address(accessManager), address(vpt), COMMUNITY_ID, address(0xE1EC), address(0xE1EC1));
        registry = new MockCommunityRegistry();
        paramController = new ParamController(governance);
        vm.prank(governance);
        paramController.setCommunityRegistry(address(registry));
        registry.setTimelock(COMMUNITY_ID, governance);
        verifierManager = new VerifierManager(address(accessManager), address(verifierElection), address(paramController), COMMUNITY_ID);
        disputes = new CommerceDisputes(address(accessManager), COMMUNITY_ID);
        receiver = new MockDisputeReceiver();

        vm.startPrank(governance);
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = verifierManager.selectJurorsExcluding.selector;
        accessManager.setTargetFunctionRole(address(verifierManager), sel, Roles.VERIFIER_MANAGER_CALLER_ROLE);
        accessManager.grantRole(Roles.VERIFIER_MANAGER_CALLER_ROLE, address(disputes), 0);

        bytes4[] memory electionSelectors = new bytes4[](1);
        electionSelectors[0] = verifierElection.setVerifierSet.selector;
        accessManager.setTargetFunctionRole(address(verifierElection), electionSelectors, accessManager.ADMIN_ROLE());
        bytes4[] memory vptSelectors = new bytes4[](3);
        vptSelectors[0] = bytes4(keccak256("initializeCommunity(string)"));
        vptSelectors[1] = bytes4(keccak256("mint(address,uint256,string)"));
        vptSelectors[2] = bytes4(keccak256("burn(address,uint256,string)"));
        accessManager.setTargetFunctionRole(address(vpt), vptSelectors, accessManager.ADMIN_ROLE());
        accessManager.grantRole(accessManager.ADMIN_ROLE(), address(verifierElection), 0);
        vpt.initializeCommunity("m");

        // buyer and seller are verifiers too: the draw must still exclude them
        verifiers.push(buyer);
        verifiers.push(seller);
        for (uint256 i = 0; i < 5; i++) verifiers.push(makeAddr(string.concat("v", vm.toString(i))));
        uint256[] memory weights = new uint256[](verifiers.length);
        for (uint256 i = 0; i < verifiers.length; i++) weights[i] = 100;
        verifierElection.setVerifierSet(verifiers, weights, "reason");

        disputes.setDisputeReceiver(address(receiver));
        disputes.setJuryConfig(address(verifierManager), 3, 3 days);
        vm.stopPrank();
    }

    function _open() internal returns (uint256 id) {
        vm.prank(governance);
        id = disputes.openDispute(CommerceDisputes.DisputeType.MARKETPLACE_ORDER, 7, buyer, seller, 100e6, "ipfs://evidence");
    }

    function _drawn() internal returns (uint256 id, address[] memory panel) {
        id = _open();
        disputes.requestJury(id);
        vm.roll(block.number + 3);
        disputes.drawJury(id);
        panel = disputes.getJurors(id);
    }

    function testPanelExcludesBuyerAndSeller() public {
        (, address[] memory panel) = _drawn();
        assertEq(panel.length, 3);
        for (uint256 i = 0; i < panel.length; i++) {
            assertTrue(panel[i] != buyer && panel[i] != seller);
        }
    }

    function testDrawBeforeSeedBlockReverts() public {
        uint256 id = _open();
        disputes.requestJury(id);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.SeedBlockNotReached.selector, id));
        disputes.drawJury(id);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.JuryAlreadyRequested.selector, id));
        disputes.requestJury(id);
    }

    function testMajorityRefundFinalizesAndCallsReceiver() public {
        (uint256 id, address[] memory panel) = _drawn();
        vm.prank(panel[0]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        assertEq(receiver.calls(), 0);

        vm.expectEmit(true, false, false, true);
        emit DisputeResolved(id, CommerceDisputes.DisputeType.MARKETPLACE_ORDER, 7, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        vm.prank(panel[1]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);

        assertEq(receiver.calls(), 1);
        assertEq(receiver.lastOutcome(), 1);
        CommerceDisputes.Dispute memory d = disputes.getDispute(id);
        assertEq(uint8(d.status), uint8(CommerceDisputes.DisputeStatus.RESOLVED));
        assertFalse(disputes.hasActiveDispute(CommerceDisputes.DisputeType.MARKETPLACE_ORDER, 7));
    }

    function testMajorityPayoutWinsAfterSplitVotes() public {
        (uint256 id, address[] memory panel) = _drawn();
        vm.prank(panel[0]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        vm.prank(panel[1]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.PAY_SELLER);
        vm.prank(panel[2]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.PAY_SELLER);
        assertEq(receiver.lastOutcome(), 2);
    }

    function testVoteGuards() public {
        (uint256 id, address[] memory panel) = _drawn();

        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.NotJuror.selector, buyer));
        vm.prank(buyer);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);

        vm.expectRevert(CommerceDisputes.InvalidOutcome.selector);
        vm.prank(panel[0]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.NONE);

        vm.prank(panel[0]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.AlreadyVoted.selector, panel[0]));
        vm.prank(panel[0]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
    }

    function testNoVotesAfterResolution() public {
        (uint256 id, address[] memory panel) = _drawn();
        vm.prank(panel[0]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.PAY_SELLER);
        vm.prank(panel[1]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.PAY_SELLER);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotOpen.selector, id));
        vm.prank(panel[2]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
    }

    function testAdminCannotFinalizeWhileJuryVotes() public {
        (uint256 id, ) = _drawn();
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.JuryInProgress.selector, id));
        vm.prank(governance);
        disputes.finalizeDispute(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
    }

    function testAdminFallbackAfterJuryDeadline() public {
        (uint256 id, address[] memory panel) = _drawn();
        vm.prank(panel[0]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER); // no majority

        vm.warp(block.timestamp + 3 days + 1);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.JuryDeadlinePassed.selector, id));
        vm.prank(panel[1]);
        disputes.castVote(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);

        vm.prank(governance);
        disputes.finalizeDispute(id, CommerceDisputes.DisputeOutcome.PAY_SELLER);
        assertEq(receiver.lastOutcome(), 2);
    }

    function testAdminFinalizeStillWorksWithoutJury() public {
        uint256 id = _open();
        vm.prank(governance);
        disputes.finalizeDispute(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        assertEq(receiver.lastOutcome(), 1);
    }

    function testJuryDisabledWithoutManager() public {
        vm.prank(governance);
        disputes.setJuryConfig(address(0), 3, 1 days);
        uint256 id = _open();
        vm.expectRevert(CommerceDisputes.JuryDisabled.selector);
        disputes.requestJury(id);
    }

    function testJuryConfigValidationAndAccess() public {
        vm.prank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Panel size must be odd"));
        disputes.setJuryConfig(address(verifierManager), 4, 1 days);

        vm.expectRevert();
        vm.prank(buyer);
        disputes.setJuryConfig(address(verifierManager), 3, 1 days);
    }
}
