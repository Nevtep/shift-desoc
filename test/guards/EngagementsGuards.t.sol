// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";

/// @dev VerifierManager stand-in: hands out the panel the test chose
contract PanelStub {
    address[] internal _panel;
    bool public failReports;

    function setPanel(address[] calldata panel) external {
        _panel = panel;
    }

    function setFailReports(bool value) external {
        failReports = value;
    }

    function selectJurors(uint256, uint256, uint256, bool, address) external view returns (address[] memory) {
        return _panel;
    }

    function selectJurorsExcluding(uint256, uint256, uint256, bool, address[] calldata)
        external
        view
        returns (address[] memory)
    {
        return _panel;
    }

    function reportFraud(uint256, address[] calldata, string calldata) external view {
        require(!failReports, "report failed");
    }
}

/// @dev MembershipToken and its ParamController in one: every parameter is unset
contract RewardTokenStub {
    bool public failing;
    mapping(address => uint256) public balanceOf;

    function setFailing(bool value) external {
        failing = value;
    }

    function paramController() external view returns (address) {
        return address(this);
    }

    function getUint256(uint256, bytes32) external pure returns (uint256) {
        return 0;
    }

    function mint(address to, uint256 amount, string calldata) external {
        require(!failing, "holdings cap");
        balanceOf[to] += amount;
    }
}

/// @notice Failure paths of Engagements over the real action registry and SBT. This contract is the
///         AccessManager admin
contract EngagementsGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;
    uint32 internal constant REWARD = 100;

    AccessManager internal am;
    ValuableActionRegistry internal actions;
    ValuableActionSBT internal sbt;
    PanelStub internal panel;
    RewardTokenStub internal token;
    Engagements internal engagements;

    address internal worker = makeAddr("worker");
    address internal juror1 = makeAddr("juror1");
    address internal juror2 = makeAddr("juror2");
    address internal juror3 = makeAddr("juror3");

    uint256 internal work;

    function setUp() public {
        vm.warp(1_000_000);
        vm.roll(100);
        am = new AccessManager(address(this));
        MockCommunityRegistry communities = new MockCommunityRegistry();
        actions = new ValuableActionRegistry(address(am), address(communities), address(this), COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        panel = new PanelStub();
        token = new RewardTokenStub();
        engagements = _deploy(address(panel), COMMUNITY_ID);

        ICommunityRegistry.ModuleAddresses memory modules;
        modules.timelock = address(this);
        modules.governor = address(0xBEEF);
        modules.valuableActionRegistry = address(actions);
        communities.setCommunityModules(COMMUNITY_ID, modules);

        am.grantRole(am.ADMIN_ROLE(), address(engagements), 0);
        am.grantRole(am.ADMIN_ROLE(), address(actions), 0);
        actions.setValuableActionSBT(address(sbt));

        work = _activeAction(Types.ActionCategory.ENGAGEMENT_ONE_SHOT, "work");
        _setPanel(juror1, juror2, juror3);
    }

    /*//////////////////////////////////////////////////////////////
                                 SUBMIT
    //////////////////////////////////////////////////////////////*/

    function testCannotSubmitAnActionOfAnotherCommunity() public {
        Engagements other = _deploy(address(panel), COMMUNITY_ID + 1);
        vm.expectRevert(Engagements.ActionCommunityMismatch.selector);
        other.submit(work, "cid");
    }

    function testCannotSubmitWhenTheVerifierManagerIsNotAContract() public {
        Engagements unwired = _deploy(makeAddr("not a contract"), COMMUNITY_ID);
        vm.expectRevert(Engagements.VerifierManagerUnavailable.selector);
        unwired.submit(work, "cid");
    }

    /*//////////////////////////////////////////////////////////////
                               UNKNOWN IDS
    //////////////////////////////////////////////////////////////*/

    function testUnknownEngagementIsRejectedEverywhere() public {
        _submit();
        engagements.setVerificationAction(work);
        _expectUnknownEngagement(0);
        _expectUnknownEngagement(2);
    }

    function testUnknownAppealIsRejectedEverywhere() public {
        _appealed();
        _expectUnknownAppeal(0);
        _expectUnknownAppeal(2);
    }

    /*//////////////////////////////////////////////////////////////
                                  JURY
    //////////////////////////////////////////////////////////////*/

    function testExpiryBeforeTheDrawBlamesNobodyAndClosesTheDraw() public {
        uint256 id = _submit();
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        vm.recordLogs();
        engagements.resolveExpired(id);

        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 1);
        assertEq(logs[0].topics[0], Engagements.EngagementResolved.selector);

        vm.roll(vm.getBlockNumber() + 3);
        vm.expectRevert(Engagements.EngagementNotPending.selector);
        engagements.selectJurors(id);
    }

    function testAPanelSmallerThanTheQuorumIsRefused() public {
        uint256 id = _submit();
        address[] memory tooFew = new address[](1);
        tooFew[0] = juror1;
        panel.setPanel(tooFew);
        vm.roll(vm.getBlockNumber() + 3);
        vm.expectRevert(Engagements.InsufficientJurors.selector);
        engagements.selectJurors(id);
        assertEq(engagements.getEngagementJurors(id).length, 0);
    }

    function testParticipantCannotVoteEvenIfDrawnAsJuror() public {
        _setPanel(worker, juror2, juror3);
        uint256 id = _submit();
        _draw(id);
        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, worker));
        engagements.verify(id, true);
    }

    function testJurorCannotVoteOnceResolved() public {
        uint256 id = _rejected();
        vm.prank(juror3);
        vm.expectRevert(Engagements.EngagementAlreadyResolved.selector);
        engagements.verify(id, true);
    }

    function testJurorCannotVoteAfterTheDeadline() public {
        uint256 id = _submit();
        _draw(id);
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        vm.prank(juror1);
        vm.expectRevert(Engagements.VerificationDeadlinePassed.selector);
        engagements.verify(id, true);
    }

    function testExpiryWaitsForTheDeadlineAndRunsOnce() public {
        uint256 id = _submit();
        vm.warp(vm.getBlockTimestamp() + 1 days);
        vm.expectRevert(Engagements.VerificationDeadlineNotReached.selector);
        engagements.resolveExpired(id);

        vm.warp(vm.getBlockTimestamp() + 1);
        engagements.resolveExpired(id);
        vm.expectRevert(Engagements.EngagementAlreadyResolved.selector);
        engagements.resolveExpired(id);
    }

    /*//////////////////////////////////////////////////////////////
                                 APPEALS
    //////////////////////////////////////////////////////////////*/

    function testAppealPanelSmallerThanTheQuorumIsRefused() public {
        uint256 appealId = _appealed();
        address[] memory tooFew = new address[](1);
        tooFew[0] = juror1;
        panel.setPanel(tooFew);
        vm.roll(vm.getBlockNumber() + 3);
        vm.expectRevert(Engagements.InsufficientJurors.selector);
        engagements.selectAppealJurors(appealId);
    }

    function testAppealDrawIsRearmedWhenItsSeedBlockIsTooOld() public {
        uint256 appealId = _appealed();
        // Seed block is 2 blocks ahead; its hash is gone 257 blocks after that.
        vm.roll(vm.getBlockNumber() + 2 + 257);
        engagements.selectAppealJurors(appealId);

        // Nobody was drawn: the appeal waits for a new seed block.
        vm.expectRevert(Engagements.SeedBlockNotReached.selector);
        engagements.selectAppealJurors(appealId);

        vm.roll(vm.getBlockNumber() + 3);
        engagements.selectAppealJurors(appealId);
        vm.prank(juror1);
        engagements.voteAppeal(appealId, true);
    }

    function testAppealWithoutAPanelCannotExpireWithinTheWindow() public {
        uint256 appealId = _appealed();
        vm.warp(vm.getBlockTimestamp() + engagements.APPEAL_WINDOW());
        vm.expectRevert(Engagements.AppealPanelNotDrawn.selector);
        engagements.resolveExpiredAppeal(appealId);
    }

    function testResolvedAppealDrawsNoNewPanel() public {
        uint256 appealId = _appealed();
        vm.roll(vm.getBlockNumber() + 3);
        engagements.selectAppealJurors(appealId);
        vm.warp(vm.getBlockTimestamp() + 1 days + 1);
        engagements.resolveExpiredAppeal(appealId);

        vm.expectRevert(Engagements.AppealAlreadyResolved.selector);
        engagements.selectAppealJurors(appealId);
    }

    /*//////////////////////////////////////////////////////////////
                     VERIFICATION CREDIT AND REPORTS
    //////////////////////////////////////////////////////////////*/

    function testACredentialActionCannotCreditJurors() public {
        uint256 course = _activeAction(Types.ActionCategory.CREDENTIAL, "course");
        vm.expectRevert(Engagements.VerificationActionNotWork.selector);
        engagements.setVerificationAction(course);
    }

    function testRefusedRewardDoesNotBlockTheVerificationCredit() public {
        engagements.setVerificationAction(work);
        uint256 id = _approvedWithDissent();
        token.setFailing(true);

        vm.expectEmit(address(engagements));
        emit Engagements.MembershipRewardSkipped(id, juror2, REWARD);
        vm.prank(juror2);
        engagements.claimVerificationCredit(id);

        assertTrue(engagements.verificationClaimed(id, juror2));
        assertEq(token.balanceOf(juror2), 0);
        assertEq(sbt.balanceOf(juror2), 1);
    }

    function testAFailedReportStaysPendingUntilARetryWorks() public {
        uint256 id = _approvedWithDissent();
        panel.setFailReports(true);
        engagements.finalizeVerification(id);

        _expectReport(id, false);
        engagements.retryFraudReport(id);

        panel.setFailReports(false);
        _expectReport(id, true);
        engagements.retryFraudReport(id);

        vm.expectRevert(Engagements.NoPendingReport.selector);
        engagements.retryFraudReport(id);
    }

    /*//////////////////////////////////////////////////////////////
                                 WIRING
    //////////////////////////////////////////////////////////////*/

    function testUpdateContractsReplacesOnlyWhatIsGiven() public {
        address newManager = makeAddr("new manager");
        address newSbt = makeAddr("new sbt");

        engagements.updateContracts(newManager, address(0));
        assertEq(engagements.verifierManager(), newManager);
        assertEq(engagements.valuableActionSBT(), address(sbt));

        engagements.updateContracts(address(0), newSbt);
        assertEq(engagements.verifierManager(), newManager);
        assertEq(engagements.valuableActionSBT(), newSbt);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _deploy(address verifierManager, uint256 communityId) internal returns (Engagements) {
        return new Engagements(
            address(am), address(actions), verifierManager, address(sbt), address(token), communityId
        );
    }

    /// @dev 2 of 3 jurors, one day to vote
    function _activeAction(Types.ActionCategory category, bytes32 ref) internal returns (uint256 id) {
        Types.ValuableAction memory action;
        action.membershipTokenReward = REWARD;
        action.category = category;
        action.jurorsMin = 2;
        action.panelSize = 3;
        action.verifyWindow = 1 days;
        action.cooldownPeriod = 1 hours;
        action.maxConcurrent = 2;
        action.evidenceSpecCID = "spec";
        id = actions.proposeValuableActionByAuthority(action, ref);
        actions.activateFromGovernance(id, ref);
    }

    function _setPanel(address a, address b, address c) internal {
        address[] memory jurors = new address[](3);
        jurors[0] = a;
        jurors[1] = b;
        jurors[2] = c;
        panel.setPanel(jurors);
    }

    function _submit() internal returns (uint256) {
        vm.prank(worker);
        return engagements.submit(work, "cid");
    }

    function _draw(uint256 id) internal {
        vm.roll(vm.getBlockNumber() + 3);
        engagements.selectJurors(id);
    }

    function _vote(address juror, uint256 id, bool approve) internal {
        vm.prank(juror);
        engagements.verify(id, approve);
    }

    function _rejected() internal returns (uint256 id) {
        id = _submit();
        _draw(id);
        _vote(juror1, id, false);
        _vote(juror2, id, false);
    }

    /// @dev juror1 voted against the approval
    function _approvedWithDissent() internal returns (uint256 id) {
        id = _submit();
        _draw(id);
        _vote(juror1, id, false);
        _vote(juror2, id, true);
        _vote(juror3, id, true);
    }

    function _appealed() internal returns (uint256) {
        uint256 id = _rejected();
        vm.prank(worker);
        return engagements.submitAppeal(id, "reason");
    }

    function _expectReport(uint256 id, bool success) internal {
        address[] memory offenders = new address[](1);
        offenders[0] = juror1;
        vm.expectEmit(address(engagements));
        emit Engagements.FraudReportOutcome(id, COMMUNITY_ID, offenders, success, "engagement-1-incorrect-votes");
    }

    function _expectUnknownEngagement(uint256 id) internal {
        bytes memory notFound = abi.encodeWithSelector(Errors.EngagementNotFound.selector, id);
        vm.expectRevert(notFound);
        engagements.selectJurors(id);
        vm.expectRevert(notFound);
        engagements.resolveExpired(id);
        vm.expectRevert(notFound);
        engagements.submitAppeal(id, "reason");
        vm.expectRevert(notFound);
        engagements.claimVerificationCredit(id);
        vm.expectRevert(notFound);
        engagements.finalizeVerification(id);
        vm.expectRevert(notFound);
        engagements.getEngagement(id);
    }

    function _expectUnknownAppeal(uint256 id) internal {
        vm.expectRevert(Engagements.AppealNotFound.selector);
        engagements.selectAppealJurors(id);
        vm.expectRevert(Engagements.AppealNotFound.selector);
        engagements.voteAppeal(id, true);
        vm.expectRevert(Engagements.AppealNotFound.selector);
        engagements.resolveExpiredAppeal(id);
        vm.expectRevert(Engagements.AppealNotFound.selector);
        engagements.getAppeal(id);
    }
}
