// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {DraftsManager} from "contracts/modules/DraftsManager.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";
import {MockGovernor} from "test/DraftsManager.t.sol";

/// @dev The test contract is the author of every draft
contract DraftsManagerGuardsTest is Test {
    DraftsManager internal drafts;
    MockGovernor internal governor;
    address internal reviewer = makeAddr("reviewer");
    address internal stranger = makeAddr("stranger");
    uint256 internal draftId;

    function setUp() public {
        MockCommunityRegistry registry = new MockCommunityRegistry();
        ICommunityRegistry.ModuleAddresses memory modules;
        modules.requestHub = makeAddr("requestHub");
        registry.setCommunityModules(1, modules); // the timelock stays unset

        governor = new MockGovernor();
        drafts = new DraftsManager(
            address(registry), address(governor), address(new AccessManager(address(this))), 1
        );
        DraftsManager.ActionBundle memory noActions;
        draftId = drafts.createDraft(0, noActions, "cid");
    }

    function _review(DraftsManager.ReviewType reviewType) internal {
        vm.prank(reviewer);
        drafts.submitReview(draftId, reviewType, "why");
    }

    function _assertReviews(uint256 oppose, uint256 neutral, uint256 changes, uint256 total) internal view {
        (uint256 s, uint256 o, uint256 n, uint256 c, uint256 t) = drafts.getReviewSummary(draftId);
        assertEq(s, 0);
        assertEq(o, oppose);
        assertEq(n, neutral);
        assertEq(c, changes);
        assertEq(t, total);
    }

    function _retract() internal {
        vm.prank(reviewer);
        drafts.retractReview(draftId);
        _assertReviews(0, 0, 0, 0);
    }

    /// @dev Asks for a single supporting review and no waiting time
    function _escalate() internal returns (uint256 proposalId) {
        drafts.updateConfiguration(0, 1, 10_000);
        drafts.submitForReview(draftId);
        _review(DraftsManager.ReviewType.SUPPORT);
        drafts.finalizeForProposal(draftId);
        proposalId = drafts.escalateToProposal(draftId, false, "proposal");
    }

    /// @dev Every function that changes a draft while it is being written
    function _edits(uint256 id) internal view returns (bytes[] memory calls) {
        calls = new bytes[](4);
        calls[0] = abi.encodeCall(drafts.addContributor, (id, reviewer));
        calls[1] = abi.encodeCall(drafts.removeContributor, (id, reviewer));
        calls[2] = abi.encodeCall(drafts.snapshotVersion, (id, "cid2"));
        calls[3] = abi.encodeCall(drafts.submitForReview, (id));
    }

    /// @dev Every function of the later phases
    function _laterSteps(uint256 id) internal view returns (bytes[] memory calls) {
        calls = new bytes[](5);
        calls[0] = abi.encodeCall(drafts.submitReview, (id, DraftsManager.ReviewType.SUPPORT, "why"));
        calls[1] = abi.encodeCall(drafts.retractReview, (id));
        calls[2] = abi.encodeCall(drafts.finalizeForProposal, (id));
        calls[3] = abi.encodeCall(drafts.escalateToProposal, (id, false, "proposal"));
        calls[4] = abi.encodeCall(drafts.updateProposalOutcome, (id, DraftsManager.DraftStatus.WON));
    }

    function _views(uint256 id) internal view returns (bytes[] memory calls) {
        calls = new bytes[](7);
        calls[0] = abi.encodeCall(drafts.getOptionsCount, (id));
        calls[1] = abi.encodeCall(drafts.getOption, (id, 0));
        calls[2] = abi.encodeCall(drafts.getOptionsHash, (id));
        calls[3] = abi.encodeCall(drafts.getDraft, (id));
        calls[4] = abi.encodeCall(drafts.getReviewSummary, (id));
        calls[5] = abi.encodeCall(drafts.getReview, (id, reviewer));
        calls[6] = abi.encodeCall(drafts.isContributor, (id, reviewer));
    }

    function _assertReverts(address caller, bytes memory data, bytes memory expected) internal {
        vm.prank(caller);
        (bool ok, bytes memory returned) = address(drafts).call(data);
        assertFalse(ok);
        assertEq(returned, expected);
    }

    function _assertAllRevert(address caller, bytes[] memory calls, bytes memory expected) internal {
        for (uint256 i = 0; i < calls.length; i++) {
            _assertReverts(caller, calls[i], expected);
        }
    }

    function _wrongStatus(DraftsManager.DraftStatus current, DraftsManager.DraftStatus required)
        internal
        pure
        returns (bytes memory)
    {
        return abi.encodeWithSelector(DraftsManager.InvalidStatus.selector, current, required);
    }

    function testUnknownDraftsAreRejectedEverywhere() public {
        uint256 unknown = draftId + 1;
        bytes memory notFound = abi.encodeWithSelector(DraftsManager.DraftNotFound.selector, unknown);

        _assertAllRevert(address(this), _edits(unknown), notFound);
        _assertAllRevert(address(this), _laterSteps(unknown), notFound);
        _assertAllRevert(address(this), _views(unknown), notFound);
    }

    function testStrangersCannotMoveADraftForward() public {
        bytes memory notAuthorized = abi.encodeWithSelector(DraftsManager.NotAuthorized.selector, stranger);

        _assertAllRevert(stranger, _edits(draftId), notAuthorized);
        bytes[] memory later = _laterSteps(draftId);
        _assertReverts(stranger, later[2], notAuthorized);
        _assertReverts(stranger, later[3], notAuthorized);
    }

    function testADraftUnderReviewCannotBeEdited() public {
        drafts.submitForReview(draftId);

        _assertAllRevert(
            address(this),
            _edits(draftId),
            _wrongStatus(DraftsManager.DraftStatus.REVIEW, DraftsManager.DraftStatus.DRAFTING)
        );
    }

    function testADraftCannotSkipPhases() public {
        DraftsManager.DraftStatus drafting = DraftsManager.DraftStatus.DRAFTING;
        bytes[] memory later = _laterSteps(draftId);

        for (uint256 i = 0; i < 3; i++) {
            _assertReverts(address(this), later[i], _wrongStatus(drafting, DraftsManager.DraftStatus.REVIEW));
        }
        _assertReverts(address(this), later[3], _wrongStatus(drafting, DraftsManager.DraftStatus.FINALIZED));
        _assertReverts(address(this), later[4], _wrongStatus(drafting, DraftsManager.DraftStatus.ESCALATED));
    }

    function testTheOutcomeNeedsNoTimelockButStrangersCannotSetIt() public {
        _escalate();

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger));
        drafts.updateProposalOutcome(draftId, DraftsManager.DraftStatus.WON);
    }

    function testABinaryDraftEscalatesAsABinaryProposal() public {
        uint256 proposalId = _escalate();

        assertTrue(governor.proposalExists(proposalId));
        assertFalse(governor.isMultiChoice(proposalId));
    }

    function testRetractingAnOpposingReviewRemovesIt() public {
        drafts.submitForReview(draftId);
        _review(DraftsManager.ReviewType.OPPOSE);
        _assertReviews(1, 0, 0, 1);
        _retract();
    }

    function testRetractingANeutralReviewRemovesIt() public {
        drafts.submitForReview(draftId);
        _review(DraftsManager.ReviewType.NEUTRAL);
        _assertReviews(0, 1, 0, 1);
        _retract();
    }

    function testRetractingAChangeRequestRemovesIt() public {
        drafts.submitForReview(draftId);
        _review(DraftsManager.ReviewType.REQUEST_CHANGES);
        _assertReviews(0, 0, 1, 1);
        _retract();
    }

    function testOnlyAnActiveReviewCanBeRetracted() public {
        bytes memory none = abi.encodeWithSelector(Errors.InvalidInput.selector, "No active review to retract");
        drafts.submitForReview(draftId);

        vm.prank(reviewer);
        vm.expectRevert(none);
        drafts.retractReview(draftId);

        _review(DraftsManager.ReviewType.OPPOSE);
        _retract();
        vm.prank(reviewer);
        vm.expectRevert(none);
        drafts.retractReview(draftId);
    }
}
