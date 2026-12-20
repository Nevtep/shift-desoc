// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {WorkOffers} from "contracts/modules/WorkOffers.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {IArbitrableV2} from "contracts/modules/interfaces/IArbitrableV2.sol";
import {IArbitratorV2} from "contracts/modules/interfaces/IArbitratorV2.sol";
import {IEvidence} from "contracts/modules/interfaces/IEvidence.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Types} from "contracts/libs/Types.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {WorkOffersStack} from "test/mocks/WorkOffersStack.sol";
import {PlainToken, FeeToken, BlockingToken, ReentrantToken} from "test/mocks/WorkOffersTokens.sol";
import {GuardBase} from "test/safe/GuardBase.sol";

contract WorkOffersTest is WorkOffersStack {
    bytes32 internal constant REVIEW_PERIOD = keccak256("WORK_OFFER_REVIEW_PERIOD");

    function setUp() public {
        _deploy();
        vm.deal(funder, 10 ether);
        vm.deal(coordinator, 10 ether);
    }

    // ============ Helpers ============

    function _invalidStatus(WorkOffers.Status s) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(WorkOffers.InvalidStatus.selector, s);
    }

    /// @dev A member's offer taken by `worker`
    function _taken() internal returns (uint256 id) {
        id = _publish(funder, usdc, address(0));
        _take(worker, id);
    }

    function _delivered() internal returns (uint256 id, uint256 engagementId) {
        id = _taken();
        engagementId = _deliver(worker, id);
    }

    function _inReview(address publisher) internal returns (uint256 id) {
        id = _publish(publisher, usdc, address(0));
        _take(worker, id);
        _judge(_deliver(worker, id), true);
        offers.startReview(id);
    }

    function _disputed() internal returns (uint256 id) {
        id = _inReview(funder);
        vm.prank(funder);
        offers.object(id, "ipfs://bad", 0);
    }

    /// @dev The jury rejects, nobody appeals and the worker's period to go to the arbitrator starts
    function _reject(uint256 id) internal {
        _judge(_offer(id).engagementId, false);
        _later(7 days + 1);
        offers.startReview(id);
    }

    function _rejected(address publisher) internal returns (uint256 id) {
        id = _publish(publisher, usdc, address(0));
        _take(worker, id);
        _deliver(worker, id);
        _reject(id);
    }

    /// @dev The worker's dispute over a rejection
    function _recourse(address publisher) internal returns (uint256 id) {
        id = _rejected(publisher);
        vm.prank(worker);
        offers.disputeRejection(id, "ipfs://good");
    }

    // ============ S4 to S7: publish ============

    function testAMemberPublishesWithTheirOwnMoney() public {
        uint256 before = usdc.balanceOf(funder);
        WorkOffers.Terms memory t = WorkOffers.Terms({
            funder: funder,
            fromTreasury: false,
            actionTypeId: actionId,
            currency: address(usdc),
            amount: AMOUNT,
            deliveryPeriod: DELIVERY,
            reviewPeriod: 7 days,
            engagements: address(engagements),
            arbitrator: address(arbitrator),
            arbitratorExtraData: hex"c0de",
            descriptionURI: "ipfs://task"
        });
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferPublished(1, funder, actionId, t, worker);
        uint256 id = _publish(funder, usdc, worker);

        assertEq(id, 1);
        assertEq(usdc.balanceOf(funder), before - AMOUNT);
        assertEq(usdc.balanceOf(address(offers)), AMOUNT);
        WorkOffers.Offer memory o = _offer(id);
        assertEq(abi.encode(o.terms), abi.encode(t));
        assertEq(uint8(o.status), uint8(WorkOffers.Status.OPEN));
        assertEq(o.chosenWorker, worker);
        assertEq(o.worker, address(0));
    }

    function testTheTreasuryPublishesWithoutBeingAMember() public {
        assertFalse(credentials.isMember(treasury));
        uint256 id = _publish(treasury, usdc, address(0));
        assertTrue(_offer(id).terms.fromTreasury);
        assertEq(_offer(id).terms.funder, treasury);
        assertEq(usdc.balanceOf(address(offers)), AMOUNT);
    }

    function testOnlyTheTreasuryOrAMemberPublishes() public {
        usdc.mint(outsider, AMOUNT);
        vm.prank(outsider);
        usdc.approve(address(offers), AMOUNT);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotMember.selector, outsider));
        _publish(outsider, usdc, address(0));
    }

    /// @dev Everyone who approved the contract keeps their money: the caller is who pays
    function testPublishingNeverChargesSomeoneElse() public {
        uint256 treasuryBefore = usdc.balanceOf(treasury);
        uint256 funderBefore = usdc.balanceOf(funder);
        vm.prank(worker); // a member without money or approval
        vm.expectRevert();
        offers.publish(actionId, address(usdc), AMOUNT, DELIVERY, address(0), "ipfs://task");
        assertEq(usdc.balanceOf(treasury), treasuryBefore);
        assertEq(usdc.balanceOf(funder), funderBefore);
    }

    function testPublishChecksTheTerms() public {
        vm.startPrank(funder);
        vm.expectRevert(WorkOffers.InvalidAmount.selector);
        offers.publish(actionId, address(usdc), 0, DELIVERY, address(0), "ipfs://task");
        vm.expectRevert(WorkOffers.InvalidDeliveryPeriod.selector);
        offers.publish(actionId, address(usdc), AMOUNT, 1 days - 1, address(0), "ipfs://task");
        vm.expectRevert(WorkOffers.InvalidDeliveryPeriod.selector);
        offers.publish(actionId, address(usdc), AMOUNT, 365 days + 1, address(0), "ipfs://task");
        vm.expectRevert(WorkOffers.MissingURI.selector);
        offers.publish(actionId, address(usdc), AMOUNT, DELIVERY, address(0), "");
        vm.expectRevert(WorkOffers.OwnOffer.selector);
        offers.publish(actionId, address(usdc), AMOUNT, DELIVERY, funder, "ipfs://task");
        // both ends of the range are valid
        offers.publish(actionId, address(usdc), AMOUNT, 1 days, address(0), "ipfs://task");
        offers.publish(actionId, address(usdc), AMOUNT, 365 days, address(0), "ipfs://task");
        vm.stopPrank();
    }

    function testTheActionMustBeActive() public {
        actions.deactivate(actionId);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.ActionNotAvailable.selector, actionId));
        _publish(funder, usdc, address(0));
    }

    function testTheActionMustBeOfThisCommunity() public {
        vm.mockCall(
            address(actions), abi.encodeCall(actions.communityByActionId, (actionId)), abi.encode(COMMUNITY_ID + 1)
        );
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.ActionNotAvailable.selector, actionId));
        _publish(funder, usdc, address(0));
    }

    function testTheCurrencyMustBeAllowedByTheTreasury() public {
        adapter.setTokenAllowed(address(usdc), false);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.CurrencyNotAllowed.selector, address(usdc)));
        _publish(funder, usdc, address(0));
    }

    function testAFeeOnTransferTokenIsRefused() public {
        FeeToken fee = new FeeToken();
        _fund(fee);
        vm.expectRevert(
            abi.encodeWithSelector(WorkOffers.UnexpectedTransfer.selector, AMOUNT, AMOUNT - AMOUNT / 100)
        );
        _publish(funder, fee, address(0));
    }

    function testPublishingNeedsAnArbitrator() public {
        offers.setArbitrator(address(0), "");
        vm.expectRevert(WorkOffers.NoArbitrator.selector);
        _publish(funder, usdc, address(0));
    }

    function testTheReviewPeriodIsFixedWhenPublished() public {
        params.setUint256(COMMUNITY_ID, REVIEW_PERIOD, 3 days);
        uint256 id = _inReview(funder);
        params.setUint256(COMMUNITY_ID, REVIEW_PERIOD, 30 days);
        assertEq(_offer(id).terms.reviewPeriod, 3 days);
        assertEq(_offer(id).reviewEnds, vm.getBlockTimestamp() + 3 days);
    }

    // ============ S8 to S10: take ============

    function testAMemberTakesAnOpenOffer() public {
        _submit(worker); // moves the engagement counter
        uint256 id = _publish(funder, usdc, address(0));
        uint64 deadline = uint64(vm.getBlockTimestamp()) + DELIVERY;
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferTaken(id, worker, deadline);
        _take(worker, id);

        WorkOffers.Offer memory o = _offer(id);
        assertEq(uint8(o.status), uint8(WorkOffers.Status.TAKEN));
        assertEq(o.worker, worker);
        assertEq(o.deadline, deadline);
        assertEq(o.engagementsBefore, 1);
        assertEq(offers.taskOf(worker), id);
    }

    function testOpenOffersAreForMembers() public {
        uint256 id = _publish(funder, usdc, address(0));
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotMember.selector, outsider));
        _take(outsider, id);
    }

    function testOnlyTheChosenWorkerTakesAndNeedsNoMembership() public {
        uint256 id = _publish(funder, usdc, outsider);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotChosen.selector, worker));
        _take(worker, id);
        assertEq(offers.taskOf(outsider), 0); // being chosen commits nobody
        _take(outsider, id);
        assertEq(_offer(id).worker, outsider);
    }

    function testTheFunderCannotTakeTheirOwnOffer() public {
        uint256 id = _publish(funder, usdc, address(0));
        vm.expectRevert(WorkOffers.OwnOffer.selector);
        _take(funder, id);
    }

    function testATakenOfferCannotBeTakenAgain() public {
        uint256 id = _taken();
        vm.expectRevert(_invalidStatus(WorkOffers.Status.TAKEN));
        _take(worker2, id);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.NONE));
        _take(worker2, 99);
    }

    function testOneTaskAtATimeUntilItIsDelivered() public {
        uint256 first = _taken();
        uint256 second = _publish(treasury, dai, worker);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.HoldsTask.selector, first));
        _take(worker, second);

        _deliver(worker, first);
        assertEq(offers.taskOf(worker), 0);
        _take(worker, second); // while the jury still decides the first

        // the end of the first must not free the place held by the second
        _reject(first);
        _later(7 days + 1);
        offers.reopen(first);
        assertEq(offers.taskOf(worker), second);
    }

    function testTheWorkerGivesTheTaskBack() public {
        uint256 id = _taken();
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotWorker.selector, worker2));
        vm.prank(worker2);
        offers.giveBack(id);

        vm.expectEmit(address(offers));
        emit WorkOffers.OfferGivenBack(id, worker);
        vm.prank(worker);
        offers.giveBack(id);
        WorkOffers.Offer memory o = _offer(id);
        assertEq(uint8(o.status), uint8(WorkOffers.Status.OPEN));
        assertEq(o.worker, address(0));
        assertEq(o.deadline, 0);
        assertEq(offers.taskOf(worker), 0);

        vm.expectRevert(abi.encodeWithSelector(WorkOffers.CannotTakeAgain.selector, worker));
        _take(worker, id);
        _take(worker2, id); // anyone else can
    }

    function testGivingBackNeedsAHeldTask() public {
        (uint256 id,) = _delivered();
        vm.prank(worker);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.giveBack(id);
    }

    function testAWorkerWhoMissedTheDeadlineFreesTheirPlaceThemselves() public {
        uint256 id = _taken();
        _later(DELIVERY + 1);
        vm.prank(worker);
        offers.giveBack(id);
        assertEq(offers.taskOf(worker), 0);
    }

    /// @dev S10 with the funder's exit: the chosen worker can take it again once the funder chooses them again.
    ///      Otherwise they could give back and take in one transaction, for a new deadline every time
    function testTheChosenWorkerTakesAgainWhenChosenAgain() public {
        uint256 id = _publish(funder, usdc, worker);
        _take(worker, id);
        vm.prank(worker);
        offers.giveBack(id);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.CannotTakeAgain.selector, worker));
        _take(worker, id);

        vm.prank(funder);
        offers.chooseWorker(id, worker, 0);
        _take(worker, id);
        assertEq(_offer(id).worker, worker);
    }

    function testChooseWorker() public {
        uint256 id = _publish(funder, usdc, address(0));
        vm.prank(funder);
        vm.expectRevert(WorkOffers.OwnOffer.selector);
        offers.chooseWorker(id, funder, 0);

        vm.expectEmit(address(offers));
        emit WorkOffers.WorkerChosen(id, outsider, funder);
        vm.prank(funder);
        offers.chooseWorker(id, outsider, 0);
        assertEq(_offer(id).chosenWorker, outsider);

        vm.prank(funder);
        offers.chooseWorker(id, address(0), 0); // open to members again
        _take(worker, id);
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.TAKEN));
        offers.chooseWorker(id, outsider, 0);
    }

    /// @dev Work submitted to a replaced module could never be approved, so nobody is let into it
    function testNobodyTakesAnOfferOfReplacedEngagements() public {
        uint256 id = _publish(funder, usdc, address(0));
        ICommunityRegistry.ModuleAddresses memory m = _modules();
        m.engagementsManager = address(_newEngagements());
        registry.setCommunityModules(COMMUNITY_ID, m);
        vm.expectRevert(WorkOffers.EngagementsReplaced.selector);
        _take(worker, id);
        vm.prank(funder);
        offers.cancel(id, 0);
        assertEq(usdc.balanceOf(address(offers)), 0);
    }

    // ============ S11 to S13: deliver and reopen ============

    function testDeliver() public {
        uint256 id = _taken();
        _later(DELIVERY); // the last second counts
        uint256 engagementId = _submit(worker);
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferDelivered(id, worker, engagementId);
        vm.prank(worker);
        offers.deliver(id, engagementId);
        assertEq(_offer(id).engagementId, engagementId);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.DELIVERED));
    }

    function testDeliverIsForTheWorkerInTime() public {
        uint256 id = _taken();
        uint256 engagementId = _submit(worker);
        vm.prank(worker2);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotWorker.selector, worker2));
        offers.deliver(id, engagementId);

        _later(DELIVERY + 1);
        vm.prank(worker);
        vm.expectRevert(WorkOffers.DeadlinePassed.selector);
        offers.deliver(id, engagementId);
    }

    function testDeliverNeedsATakenOffer() public {
        (uint256 id,) = _delivered();
        uint256 another = _submit(worker);
        vm.prank(worker);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.deliver(id, another);
    }

    function testTheEngagementMustMatchTheTask() public {
        uint256 old = _submit(worker); // before taking
        uint256 id = _taken();
        uint256 notMine = _submit(worker2);
        vm.prank(worker);
        uint256 otherType = engagements.submit(otherActionId, "ipfs://work");
        uint256[3] memory wrong = [old, notMine, otherType];
        for (uint256 i; i < 3; ++i) {
            vm.prank(worker);
            vm.expectRevert(abi.encodeWithSelector(WorkOffers.EngagementMismatch.selector, wrong[i]));
            offers.deliver(id, wrong[i]);
        }
        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(Errors.EngagementNotFound.selector, 99));
        offers.deliver(id, 99);
    }

    function testAnEngagementServesOneOfferEvenAfterAReopen() public {
        uint256 first = _publish(funder, usdc, worker);
        uint256 second = _publish(funder, usdc, worker);
        _take(worker, first);
        uint256 engagementId = _deliver(worker, first);
        _take(worker, second);
        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.EngagementMismatch.selector, engagementId));
        offers.deliver(second, engagementId);

        _reject(first);
        _later(7 days + 1);
        offers.reopen(first);
        vm.prank(worker);
        offers.giveBack(second);
        vm.prank(funder);
        offers.chooseWorker(first, worker, 0);
        _take(worker, first);
        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.EngagementMismatch.selector, engagementId));
        offers.deliver(first, engagementId);
    }

    function testAnyoneReopensAnExpiredTask() public {
        uint256 id = _taken();
        _later(DELIVERY);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, vm.getBlockTimestamp()));
        offers.reopen(id);
        _later(1);
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferReopened(id, worker, outsider);
        vm.prank(outsider);
        offers.reopen(id);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.OPEN));
        assertEq(offers.taskOf(worker), 0);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.CannotTakeAgain.selector, worker));
        _take(worker, id);
    }

    function testOnlyATakenOrRejectedOfferReopens() public {
        uint256 id = _publish(funder, usdc, address(0));
        vm.expectRevert(_invalidStatus(WorkOffers.Status.OPEN));
        offers.reopen(id);
    }

    function testReopenWaitsForTheFinalRejectionAndTheWorkersPeriod() public {
        (uint256 id, uint256 engagementId) = _delivered();
        bytes memory notFinal = abi.encodeWithSelector(WorkOffers.NotFinal.selector, engagementId);
        vm.expectRevert(notFinal); // the jury has not decided
        offers.startReview(id);
        _judge(engagementId, false);
        vm.expectRevert(notFinal); // the worker can appeal
        offers.startReview(id);
        _later(7 days + 1);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED)); // the worker's period has not started
        offers.reopen(id);
        offers.startReview(id);
        _later(7 days);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, vm.getBlockTimestamp()));
        offers.reopen(id);
        _later(1);
        offers.reopen(id);

        WorkOffers.Offer memory o = _offer(id);
        assertEq(uint8(o.status), uint8(WorkOffers.Status.OPEN));
        assertEq(o.engagementId, 0);
        assertEq(o.worker, address(0));
        assertEq(o.reviewEnds, 0);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.CannotTakeAgain.selector, worker));
        _take(worker, id);
    }

    /// @dev Nothing gets ahead of an appeal, and the appeal that wins is paid
    function testASuccessfulAppealIsPaid() public {
        (uint256 id, uint256 engagementId) = _delivered();
        _judge(engagementId, false);
        vm.prank(worker);
        uint256 appealId = engagements.submitAppeal(engagementId, "ipfs://appeal");
        _later(30 days);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinal.selector, engagementId));
        offers.startReview(id);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.reopen(id);
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.cancel(id, 0);

        vm.roll(vm.getBlockNumber() + 3);
        engagements.selectAppealJurors(appealId);
        (,,,,,, address[] memory jurors,,,) = engagements.getAppeal(appealId);
        for (uint256 i; i < 2; ++i) {
            vm.prank(jurors[i]);
            engagements.voteAppeal(appealId, true);
        }
        offers.startReview(id);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.REVIEW));
        _later(7 days + 1);
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), AMOUNT);
    }

    /// @dev No jury ever sits, neither for the work nor for the appeal
    function testWorkThatNeverGetsAJuryReopens() public {
        (uint256 id, uint256 engagementId) = _delivered();
        _later(VERIFY_WINDOW + 1);
        engagements.resolveExpired(engagementId);
        vm.prank(worker);
        uint256 appealId = engagements.submitAppeal(engagementId, "ipfs://appeal");
        _later(7 days + 1);
        engagements.resolveExpiredAppeal(appealId);
        offers.startReview(id);
        _later(7 days + 1);
        offers.reopen(id);
        vm.prank(funder);
        offers.cancel(id, 0);
        assertEq(usdc.balanceOf(address(offers)), 0);
    }

    // ============ S14: review ============

    function testAnyoneStartsTheReviewOnceApproved() public {
        (uint256 id, uint256 engagementId) = _delivered();
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinal.selector, engagementId));
        offers.startReview(id);
        _judge(engagementId, true);

        uint64 ends = uint64(vm.getBlockTimestamp()) + 7 days;
        vm.expectEmit(address(offers));
        emit WorkOffers.ReviewStarted(id, outsider, true, ends);
        vm.prank(outsider);
        offers.startReview(id);
        assertEq(_offer(id).reviewEnds, ends);
        assertTrue(_offer(id).approved);

        vm.expectRevert(_invalidStatus(WorkOffers.Status.REVIEW));
        offers.startReview(id);
    }

    function testSilencePaysTheWorker() public {
        uint256 id = _inReview(funder);
        _later(7 days);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, vm.getBlockTimestamp()));
        offers.settle(id);
        _later(1);
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferClosed(id, WorkOffers.Closing.SILENCE, worker, AMOUNT, outsider);
        vm.prank(outsider);
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), AMOUNT);
        assertEq(usdc.balanceOf(address(offers)), 0);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.PAID));

        vm.expectRevert(_invalidStatus(WorkOffers.Status.PAID));
        offers.settle(id);
    }

    function testTheFunderAcceptsEarlier() public {
        uint256 id = _inReview(funder);
        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFunder.selector, worker));
        offers.accept(id, 0);
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferClosed(id, WorkOffers.Closing.ACCEPTED, worker, AMOUNT, funder);
        vm.prank(funder);
        offers.accept(id, 0);
        assertEq(usdc.balanceOf(worker), AMOUNT);
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.PAID));
        offers.accept(id, 0);
    }

    // ============ S13: the worker takes a rejection to the arbitrator ============

    function testAnyoneStartsTheWorkersPeriodOnceRejected() public {
        (uint256 id, uint256 engagementId) = _delivered();
        _judge(engagementId, false);
        _later(7 days + 1);
        uint64 ends = uint64(vm.getBlockTimestamp()) + 7 days;
        vm.expectEmit(address(offers));
        emit WorkOffers.ReviewStarted(id, outsider, false, ends);
        vm.prank(outsider);
        offers.startReview(id);
        WorkOffers.Offer memory o = _offer(id);
        assertEq(uint8(o.status), uint8(WorkOffers.Status.REJECTED));
        assertEq(o.reviewEnds, ends);
        assertFalse(o.approved);
    }

    function testTheWorkersPeriodIsTheOneFixedInTheOffer() public {
        params.setUint256(COMMUNITY_ID, REVIEW_PERIOD, 3 days);
        (uint256 id,) = _delivered();
        params.setUint256(COMMUNITY_ID, REVIEW_PERIOD, 30 days);
        _reject(id);
        assertEq(_offer(id).reviewEnds, vm.getBlockTimestamp() + 3 days);
    }

    function testTheWorkerDisputesARejectionAndPaysForIt() public {
        arbitrator.setCost(1 ether);
        vm.deal(worker, 10 ether);
        uint256 id = _rejected(funder);
        _later(7 days); // the last second counts

        vm.startPrank(worker);
        vm.expectRevert(WorkOffers.MissingURI.selector);
        offers.disputeRejection{value: 1 ether}(id, "");
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.FeeUnderpaid.selector, 1 ether, 1 ether - 1));
        offers.disputeRejection{value: 1 ether - 1}(id, "ipfs://good");

        IArbitratorV2 arb = IArbitratorV2(address(arbitrator));
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferDisputed(id, 1, worker);
        vm.expectEmit(address(offers));
        emit IArbitrableV2.DisputeRequest(arb, 1, id, 0, "ipfs://task");
        vm.expectEmit(address(offers));
        emit IEvidence.Evidence(arb, id, worker, "ipfs://good");
        offers.disputeRejection{value: 3 ether}(id, "ipfs://good");
        assertEq(worker.balance, 9 ether); // the excess came back
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.DISPUTED));

        vm.expectRevert(_invalidStatus(WorkOffers.Status.DISPUTED));
        offers.disputeRejection{value: 1 ether}(id, "ipfs://good");
        vm.stopPrank();

        vm.prank(funder); // the other side answers
        offers.submitEvidence(id, "ipfs://bad", 0);
    }

    function testNobodyDisputesARejectionLate() public {
        uint256 id = _rejected(funder);
        _later(7 days + 1);
        vm.prank(worker);
        vm.expectRevert(WorkOffers.DeadlinePassed.selector);
        offers.disputeRejection(id, "ipfs://good");
    }

    function testOnlyTheWorkerDisputesARejection() public {
        uint256 id = _rejected(treasury);
        address[5] memory others = [funder, worker2, coordinator, treasury, address(this)];
        for (uint256 i; i < 5; ++i) {
            vm.prank(others[i]);
            vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotWorker.selector, others[i]));
            offers.disputeRejection(id, "ipfs://good");
        }
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REJECTED)); // an objection is for approved work
        offers.object(id, "ipfs://bad", 0);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REJECTED));
        offers.accept(id, 0);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REJECTED));
        offers.settle(id);
    }

    function testTheWorkersRecourseIsOnlyForRejectedWork() public {
        (uint256 id, uint256 engagementId) = _delivered();
        vm.startPrank(worker);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.disputeRejection(id, "ipfs://good");
        vm.stopPrank();
        _judge(engagementId, true);
        offers.startReview(id);
        vm.prank(worker);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REVIEW));
        offers.disputeRejection(id, "ipfs://good");
    }

    /// @dev S15: after a rejection only ruling 1 pays the worker. Refusing to rule leaves what the jury decided
    function testEachRulingAfterARejection() public {
        uint256[4] memory rulings = [uint256(1), 0, 2, 3];
        for (uint256 i; i < 4; ++i) {
            uint256 funderBefore = usdc.balanceOf(funder);
            uint256 workerBefore = usdc.balanceOf(worker);
            uint256 id = _recourse(funder);
            bool paid = rulings[i] == 1;
            vm.expectEmit(address(offers));
            emit WorkOffers.OfferRuled(id, i + 1, paid);
            arbitrator.giveRuling(i + 1, rulings[i]);
            offers.settle(id);
            assertEq(uint8(_status(id)), uint8(paid ? WorkOffers.Status.PAID : WorkOffers.Status.REFUNDED));
            assertEq(usdc.balanceOf(worker), workerBefore + (paid ? AMOUNT : 0));
            assertEq(usdc.balanceOf(funder), funderBefore - (paid ? AMOUNT : 0));
        }
    }

    function testTheMoneyOfATreasuryOfferGoesBackWhenTheRejectionStands() public {
        uint256 before = usdc.balanceOf(treasury);
        uint256 id = _recourse(treasury);
        arbitrator.giveRuling(1, 2);
        offers.settle(id);
        assertEq(usdc.balanceOf(treasury), before);
    }

    function testASilentArbitratorLeavesTheRejection() public {
        uint256 before = usdc.balanceOf(funder);
        uint256 id = _recourse(funder);
        _later(90 days);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, vm.getBlockTimestamp()));
        offers.settle(id);
        _later(1);
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferClosed(id, WorkOffers.Closing.ARBITRATOR_SILENT, funder, AMOUNT, address(this));
        offers.settle(id);
        assertEq(usdc.balanceOf(funder), before);
        assertEq(usdc.balanceOf(worker), 0);
    }

    function testALateRulingLeavesTheRejection() public {
        uint256 id = _recourse(funder);
        _later(90 days + 1);
        arbitrator.giveRuling(1, 1);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.RULED_FUNDER));
    }

    function testARulingForTheWorkerInTheLastSecondCounts() public {
        uint256 id = _recourse(funder);
        _later(90 days);
        arbitrator.giveRuling(1, 1);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.RULED_WORKER));
    }

    function testADisputedRejectionCannotBeReopenedOrCancelled() public {
        uint256 id = _recourse(funder);
        _later(365 days);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DISPUTED));
        offers.reopen(id);
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DISPUTED));
        offers.cancel(id, 0);
    }

    /// @dev A jury that never voted rejects without judging the work: the arbitrator is the worker's only judge
    function testWorkTheJuryNeverVotedOnHasTheSameRecourse() public {
        (uint256 id, uint256 engagementId) = _delivered();
        _draw(engagementId);
        _later(VERIFY_WINDOW + 1);
        engagements.resolveExpired(engagementId);
        _later(7 days + 1);
        offers.startReview(id);
        vm.prank(worker);
        offers.disputeRejection(id, "ipfs://good");
        arbitrator.giveRuling(1, 1);
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), AMOUNT);
    }

    // ============ S16: the funder alone never keeps the work and the money ============

    function _setJury(address[] memory who, uint32 jurorsMin, uint32 panelSize) internal {
        uint256[] memory weights = new uint256[](who.length);
        for (uint256 i; i < who.length; ++i) weights[i] = 100;
        VerifierElection(address(verifierManager.verifierElection())).setVerifierSet(who, weights, "reason");
        Types.ValuableAction memory a = actions.getValuableAction(actionId);
        (a.jurorsMin, a.panelSize) = (jurorsMin, panelSize);
        actions.update(actionId, a);
    }

    /// @dev The funder rejected and no appeal panel can be drawn. They get nothing before the worker had the
    ///      chance to go to the arbitrator, who pays the work
    function _assertTheFunderAloneDoesNotWin(uint256 id, uint256 engagementId) internal {
        vm.prank(worker);
        uint256 appealId = engagements.submitAppeal(engagementId, "ipfs://unfair");
        vm.roll(vm.getBlockNumber() + 3);
        vm.expectRevert();
        engagements.selectAppealJurors(appealId);
        _later(7 days + 1);
        engagements.resolveExpiredAppeal(appealId);

        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.cancel(id, 0);
        offers.startReview(id);
        uint256 ends = _offer(id).reviewEnds;
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, ends));
        offers.cancel(id, 0);

        uint256 before = usdc.balanceOf(worker);
        vm.prank(worker);
        offers.disputeRejection(id, "ipfs://good");
        arbitrator.giveRuling(_offer(id).disputeId, 1);
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), before + AMOUNT);
    }

    function testAFunderWhoIsTheOnlyJurorDoesNotKeepTheMoney() public {
        address[] memory jury = new address[](2);
        (jury[0], jury[1]) = (funder, worker); // the worker cannot judge themselves
        _setJury(jury, 1, 1);
        (uint256 id, uint256 engagementId) = _delivered();
        _draw(engagementId);
        assertEq(engagements.getEngagementJurors(engagementId)[0], funder);
        vm.prank(funder);
        engagements.verify(engagementId, false);
        _assertTheFunderAloneDoesNotWin(id, engagementId);
    }

    /// @dev Three approvals of three, five verifiers: one vote rejects and only two are left for the appeal
    function testAFunderWhoVetoesAUnanimousPanelDoesNotKeepTheMoney() public {
        address[] memory jury = new address[](5);
        jury[0] = funder;
        for (uint160 i = 1; i < 5; ++i) jury[i] = address(0x90000 + i);
        _setJury(jury, 3, 3);
        for (uint256 round; round < 40; ++round) {
            (uint256 id, uint256 engagementId) = _delivered();
            _draw(engagementId);
            address[] memory panel = engagements.getEngagementJurors(engagementId);
            bool drawn;
            for (uint256 i; i < 3; ++i) {
                if (panel[i] == funder) {
                    drawn = true;
                    continue;
                }
                vm.prank(panel[i]);
                engagements.verify(engagementId, true);
            }
            if (drawn) {
                vm.prank(funder);
                engagements.verify(engagementId, false);
                _assertTheFunderAloneDoesNotWin(id, engagementId);
                return;
            }
            _later(2); // until chance seats the funder
        }
        fail("the funder was never drawn");
    }

    // ============ S15 to S17: objection and ruling ============

    function testObjectingOpensThePaidDispute() public {
        arbitrator.setCost(1 ether);
        uint256 id = _inReview(funder);
        assertEq(offers.arbitrationCost(id), 1 ether);
        _later(7 days); // the last second counts

        vm.prank(funder);
        vm.expectRevert(WorkOffers.MissingURI.selector);
        offers.object{value: 1 ether}(id, "", 0);
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.FeeUnderpaid.selector, 1 ether, 1 ether - 1));
        offers.object{value: 1 ether - 1}(id, "ipfs://bad", 0);

        IArbitratorV2 arb = IArbitratorV2(address(arbitrator));
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferDisputed(id, 1, funder);
        vm.expectEmit(address(offers));
        emit IArbitrableV2.DisputeRequest(arb, 1, id, 0, "ipfs://task");
        vm.expectEmit(address(offers));
        emit IEvidence.Evidence(arb, id, funder, "ipfs://bad");
        vm.prank(funder);
        offers.object{value: 3 ether}(id, "ipfs://bad", 0);

        assertEq(funder.balance, 9 ether); // the excess came back
        assertEq(address(arbitrator).balance, 1 ether);
        assertEq(arbitrator.lastExtraData(), hex"c0de");
        assertEq(arbitrator.lastChoices(), 2);
        WorkOffers.Offer memory o = _offer(id);
        assertEq(uint8(o.status), uint8(WorkOffers.Status.DISPUTED));
        assertEq(o.disputeId, 1);
        assertEq(o.disputedAt, vm.getBlockTimestamp());

        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DISPUTED));
        offers.object{value: 1 ether}(id, "ipfs://bad", 0);
    }

    function testNobodyObjectsLate() public {
        uint256 id = _inReview(funder);
        _later(7 days + 1);
        vm.prank(funder);
        vm.expectRevert(WorkOffers.DeadlinePassed.selector);
        offers.object(id, "ipfs://bad", 0);
    }

    function testAnObjectorThatRefusesTheExcessGetsAnError() public {
        uint256 id = _inReview(funder);
        vm.etch(funder, hex"60006000fd"); // refuses native money
        vm.prank(funder);
        vm.expectRevert(WorkOffers.RefundFailed.selector);
        offers.object{value: 1}(id, "ipfs://bad", 0);
    }

    function testRulingTwoReturnsTheMoney() public {
        uint256 id = _disputed();
        uint256 before = usdc.balanceOf(funder);
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferRuled(id, 1, false);
        arbitrator.giveRuling(1, 2);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.RULED_FUNDER));
        assertEq(usdc.balanceOf(funder), before); // the ruling moves nothing

        vm.expectEmit(address(offers));
        emit WorkOffers.OfferClosed(id, WorkOffers.Closing.RULING, funder, AMOUNT, address(this));
        offers.settle(id);
        assertEq(usdc.balanceOf(funder), before + AMOUNT);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.REFUNDED));
    }

    function testAnyOtherRulingPaysTheApprovedWorker() public {
        uint256[3] memory rulings = [uint256(0), 1, 3];
        for (uint256 i; i < 3; ++i) {
            uint256 id = _disputed();
            arbitrator.giveRuling(i + 1, rulings[i]);
            assertEq(uint8(_status(id)), uint8(WorkOffers.Status.RULED_WORKER));
            offers.settle(id);
            assertEq(usdc.balanceOf(worker), AMOUNT * (i + 1));
            _later(2); // past the action's cooldown
        }
    }

    function testASilentArbitratorPaysTheWorker() public {
        uint256 id = _disputed();
        _later(90 days);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, vm.getBlockTimestamp()));
        offers.settle(id);
        _later(1);
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferClosed(id, WorkOffers.Closing.ARBITRATOR_SILENT, worker, AMOUNT, address(this));
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), AMOUNT);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.PAID));
        arbitrator.giveRuling(1, 2);
    }

    /// @dev Whether the late ruling or the settlement comes first does not change who gets the money
    function testALateRulingCannotTakeTheMoneyBack() public {
        uint256 id = _disputed();
        _later(90 days + 1);
        arbitrator.giveRuling(1, 2);
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), AMOUNT);
    }

    function testARulingInTheLastSecondCounts() public {
        uint256 id = _disputed();
        _later(90 days);
        arbitrator.giveRuling(1, 2);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.RULED_FUNDER));
    }

    function testOffersAndDisputesKeepTheirArbitrator() public {
        uint256 disputed = _disputed(); // dispute 1 at the first arbitrator
        uint256 published = _publish(treasury, usdc, address(0));
        MockArbitrator second = new MockArbitrator();
        vm.expectEmit(address(offers));
        emit WorkOffers.ArbitratorUpdated(address(second), hex"02");
        offers.setArbitrator(address(second), hex"02");
        _later(2);

        // dispute 1 of the second arbitrator is of another offer
        uint256 other = _inReview(funder);
        vm.prank(funder);
        offers.object(other, "ipfs://bad", 0);
        assertEq(_offer(other).disputeId, _offer(disputed).disputeId);
        second.giveRuling(1, 2);
        assertEq(uint8(_status(other)), uint8(WorkOffers.Status.RULED_FUNDER));
        assertEq(uint8(_status(disputed)), uint8(WorkOffers.Status.DISPUTED));
        arbitrator.giveRuling(1, 1);
        assertEq(uint8(_status(disputed)), uint8(WorkOffers.Status.RULED_WORKER));

        assertEq(_offer(published).terms.arbitrator, address(arbitrator));
        _later(2);
        _take(worker, published);
        _judge(_deliver(worker, published), true);
        offers.startReview(published);
        offers.object(published, "ipfs://bad", 0); // as the authority
        assertEq(arbitrator.arbitrableOf(2), address(offers));
    }

    function testOnlyTheArbitratorOfTheDisputeRulesAndOnce() public {
        _disputed();
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotArbitrator.selector, outsider));
        vm.prank(outsider);
        offers.rule(1, 2);
        vm.prank(address(arbitrator));
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotArbitrator.selector, address(arbitrator)));
        offers.rule(2, 2);
        arbitrator.giveRuling(1, 1);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.RULED_WORKER));
        arbitrator.giveRuling(1, 2);
    }

    function testBothSidesAddEvidence() public {
        uint256 id = _inReview(treasury);
        vm.prank(worker);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REVIEW));
        offers.submitEvidence(id, "ipfs://early", 0);
        vm.prank(coordinator);
        offers.object(id, "ipfs://bad", positionId);

        IArbitratorV2 arb = IArbitratorV2(address(arbitrator));
        vm.expectEmit(address(offers));
        emit IEvidence.Evidence(arb, id, worker, "ipfs://good");
        vm.prank(worker);
        offers.submitEvidence(id, "ipfs://good", 0);
        vm.expectEmit(address(offers));
        emit IEvidence.Evidence(arb, id, coordinator, "ipfs://more");
        vm.prank(coordinator);
        offers.submitEvidence(id, "ipfs://more", positionId);

        vm.prank(outsider);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, outsider));
        offers.submitEvidence(id, "ipfs://spam", 0);
        vm.prank(worker);
        vm.expectRevert(WorkOffers.MissingURI.selector);
        offers.submitEvidence(id, "", 0);
    }

    // ============ S18 and S20: cancel ============

    function testCancelAnOpenOffer() public {
        uint256 before = usdc.balanceOf(funder);
        uint256 id = _publish(funder, usdc, address(0));
        vm.expectEmit(address(offers));
        emit WorkOffers.OfferClosed(id, WorkOffers.Closing.CANCELLED, funder, AMOUNT, funder);
        vm.prank(funder);
        offers.cancel(id, 0);
        assertEq(usdc.balanceOf(funder), before);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.REFUNDED));
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REFUNDED));
        offers.cancel(id, 0);
    }

    function testCancelATakenOfferOnlyAfterItsDeadline() public {
        uint256 id = _taken();
        _later(DELIVERY);
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, vm.getBlockTimestamp()));
        offers.cancel(id, 0);
        _later(1);
        vm.prank(funder);
        offers.cancel(id, 0);
        assertEq(usdc.balanceOf(address(offers)), 0);
        assertEq(offers.taskOf(worker), 0);
    }

    function testDeliveredWorkIsCancelledOnlyAfterTheWorkersPeriod() public {
        (uint256 id,) = _delivered();
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.cancel(id, 0);
        _reject(id);
        _later(7 days);
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.TooEarly.selector, vm.getBlockTimestamp()));
        offers.cancel(id, 0);
        _later(1);
        vm.prank(funder);
        offers.cancel(id, 0);
        assertEq(usdc.balanceOf(address(offers)), 0);
    }

    /// @dev S16: once approved, the funder alone has no way to get the money back
    function testApprovedWorkCannotBeCancelledOrReopened() public {
        (uint256 id, uint256 engagementId) = _delivered();
        _judge(engagementId, true);
        _later(365 days);
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.DELIVERED));
        offers.cancel(id, 0);
        offers.startReview(id);
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REVIEW));
        offers.cancel(id, 0);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REVIEW));
        offers.reopen(id);
    }

    function testTreasuryRefundsGoToTheCurrentTreasury() public {
        uint256 cancelled = _publish(treasury, usdc, address(0));
        uint256 objected = _inReview(treasury);
        uint256 ofAMember = _publish(funder, usdc, address(0));
        address newTreasury = makeAddr("new treasury");
        ICommunityRegistry.ModuleAddresses memory m = _modules();
        m.treasuryVault = newTreasury;
        registry.setCommunityModules(COMMUNITY_ID, m);

        offers.cancel(cancelled, 0);
        assertEq(usdc.balanceOf(newTreasury), AMOUNT);
        offers.object(objected, "ipfs://bad", 0);
        arbitrator.giveRuling(1, 2);
        offers.settle(objected);
        assertEq(usdc.balanceOf(newTreasury), 2 * AMOUNT);
        uint256 before = usdc.balanceOf(funder);
        vm.prank(funder);
        offers.cancel(ofAMember, 0);
        assertEq(usdc.balanceOf(funder), before + AMOUNT);
    }

    function testARefundNeedsATreasury() public {
        uint256 id = _publish(treasury, usdc, address(0));
        ICommunityRegistry.ModuleAddresses memory m = _modules();
        m.treasuryVault = address(0);
        registry.setCommunityModules(COMMUNITY_ID, m);
        vm.expectRevert(Errors.ZeroAddress.selector);
        offers.cancel(id, 0);
    }

    // ============ S19: who manages an offer ============

    function testThePositionManagesTreasuryOffers() public {
        uint256 id = _publish(treasury, usdc, address(0));
        vm.startPrank(coordinator);
        offers.chooseWorker(id, worker, positionId);
        offers.cancel(id, positionId);
        vm.stopPrank();

        id = _inReview(treasury);
        vm.prank(coordinator);
        offers.accept(id, positionId);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.PAID));

        _later(2);
        id = _inReview(treasury);
        vm.prank(coordinator);
        offers.object(id, "ipfs://bad", positionId);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.DISPUTED));
    }

    function testTheAuthorityManagesTreasuryOffers() public {
        uint256 id = _publish(treasury, usdc, address(0));
        offers.chooseWorker(id, worker, 0);
        offers.cancel(id, 0);
        id = _inReview(treasury);
        offers.accept(id, 0);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.PAID));
        _later(2);
        id = _inReview(treasury);
        offers.object(id, "ipfs://bad", 0);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.DISPUTED));
    }

    /// @dev The permission lives in the registry of positions: ending it or asking for another one takes it away
    function testNobodyElseManagesTreasuryOffers() public {
        uint256 id = _inReview(treasury);
        address[3] memory others = [funder, outsider, treasury];
        for (uint256 i; i < 3; ++i) {
            _assertCannotManage(id, others[i], positionId, IAccessManaged.AccessManagedUnauthorized.selector);
        }
        _assertCannotManage(id, coordinator, 0, IAccessManaged.AccessManagedUnauthorized.selector);
        sbt.setEndedAt(positionId, uint64(vm.getBlockTimestamp()));
        _assertCannotManage(id, coordinator, positionId, IAccessManaged.AccessManagedUnauthorized.selector);
    }

    function testOnlyTheMemberManagesTheirOffer() public {
        uint256 id = _inReview(funder);
        _assertCannotManage(id, coordinator, positionId, WorkOffers.NotFunder.selector);
        _assertCannotManage(id, address(this), 0, WorkOffers.NotFunder.selector); // the authority
        _assertCannotManage(id, treasury, 0, WorkOffers.NotFunder.selector);
    }

    function _assertCannotManage(uint256 id, address who, uint256 token, bytes4 reason) internal {
        bytes memory err = abi.encodeWithSelector(reason, who);
        vm.startPrank(who);
        vm.expectRevert(err);
        offers.chooseWorker(id, worker2, token);
        vm.expectRevert(err);
        offers.cancel(id, token);
        vm.expectRevert(err);
        offers.accept(id, token);
        vm.expectRevert(err);
        offers.object(id, "ipfs://bad", token);
        vm.stopPrank();
    }

    /// @dev Whoever did the work is not who accepts it, nor who spends the only objection
    function testNobodyReviewsTheirOwnWork() public {
        uint256 id = _publish(treasury, usdc, coordinator);
        _take(coordinator, id);
        _judge(_deliver(coordinator, id), true);
        offers.startReview(id);
        vm.startPrank(coordinator);
        vm.expectRevert(WorkOffers.OwnTask.selector);
        offers.accept(id, positionId);
        vm.expectRevert(WorkOffers.OwnTask.selector);
        offers.object(id, "ipfs://weak", positionId);
        vm.stopPrank();
    }

    /// @dev They could give back, choose themselves and take in one transaction, and renew the deadline forever
    function testNobodyChoosesThemselvesForATreasuryOffer() public {
        uint256 id = _publish(treasury, usdc, address(0));
        _take(coordinator, _publishChosen(coordinator)); // chosen by someone else, it is fine
        vm.prank(coordinator);
        vm.expectRevert(WorkOffers.OwnTask.selector);
        offers.chooseWorker(id, coordinator, positionId);
        vm.expectRevert(WorkOffers.OwnTask.selector); // nor does the authority
        offers.chooseWorker(id, address(this), 0);
        vm.expectRevert(WorkOffers.OwnOffer.selector);
        offers.chooseWorker(id, treasury, 0);
    }

    function testAWorkerWithThePositionCannotRenewTheirDeadline() public {
        uint256 id = _publishChosen(coordinator);
        vm.startPrank(coordinator);
        offers.take(id);
        offers.giveBack(id);
        vm.expectRevert(WorkOffers.OwnTask.selector);
        offers.chooseWorker(id, coordinator, positionId);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.CannotTakeAgain.selector, coordinator));
        offers.take(id);
        vm.stopPrank();
        offers.cancel(id, 0); // the community has its way out
    }

    function _publishChosen(address chosen) internal returns (uint256 id) {
        id = _publish(treasury, usdc, address(0));
        offers.chooseWorker(id, chosen, 0); // the authority
    }

    // ============ S21 to S23: safety ============

    function testPauseStopsOnlyPublishingAndTaking() public {
        uint256 open = _publish(funder, usdc, address(0));
        uint256 given = _publish(funder, usdc, worker2);
        _take(worker2, given);
        uint256 expired = _publish(funder, usdc, outsider);
        _take(outsider, expired);
        uint256 refused = _rejected(funder);
        uint256 id = _taken();
        offers.pause();

        vm.expectRevert(Pausable.EnforcedPause.selector);
        _publish(funder, usdc, address(0));
        vm.expectRevert(Pausable.EnforcedPause.selector);
        _take(worker2, open);

        vm.prank(worker2);
        offers.giveBack(given);
        _judge(_deliver(worker, id), true);
        offers.startReview(id);
        vm.startPrank(funder);
        offers.chooseWorker(open, worker2, 0);
        offers.object(id, "ipfs://bad", 0);
        vm.stopPrank();
        vm.prank(worker);
        offers.disputeRejection(refused, "ipfs://good");
        arbitrator.giveRuling(1, 2);
        arbitrator.giveRuling(2, 1);
        offers.settle(id);
        offers.settle(refused);
        _later(DELIVERY + 1);
        offers.reopen(expired);
        vm.startPrank(funder);
        offers.cancel(open, 0);
        offers.cancel(given, 0);
        offers.cancel(expired, 0);
        vm.stopPrank();
        assertEq(usdc.balanceOf(address(offers)), 0);

        offers.unpause();
        _publish(funder, usdc, address(0));
    }

    /// @dev A recipient the token refuses cannot stop the ruling nor touch the money of other offers
    function testABlockedRecipientCannotStopTheRulingNorOtherOffers() public {
        BlockingToken blocking = new BlockingToken();
        _fund(blocking);
        uint256 id = _publish(funder, blocking, address(0));
        uint256 other = _publish(treasury, blocking, address(0));
        _take(worker, id);
        _judge(_deliver(worker, id), true);
        offers.startReview(id);
        vm.prank(funder);
        offers.object(id, "ipfs://bad", 0);
        blocking.setBlocked(funder, true);
        arbitrator.giveRuling(1, 2);

        vm.expectRevert("blocked");
        offers.settle(id);
        assertEq(uint8(_status(id)), uint8(WorkOffers.Status.RULED_FUNDER));
        offers.cancel(other, 0);
        assertEq(blocking.balanceOf(address(offers)), AMOUNT);

        blocking.setBlocked(funder, false);
        offers.settle(id);
        assertEq(blocking.balanceOf(address(offers)), 0);
    }

    function testAReentrantTokenCannotCollectTwice() public {
        ReentrantToken evil = new ReentrantToken();
        _fund(evil);
        uint256 other = _publish(funder, evil, address(0)); // someone else's money in the same currency
        uint256 id = _publish(funder, evil, worker);
        _take(worker, id);
        _judge(_deliver(worker, id), true);
        offers.startReview(id);
        _later(7 days + 1);

        evil.arm(address(offers), abi.encodeCall(offers.settle, (id)));
        offers.settle(id);
        assertTrue(evil.called());
        assertFalse(evil.succeeded());
        assertEq(evil.result(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        assertEq(evil.balanceOf(worker), AMOUNT);
        assertEq(evil.balanceOf(address(offers)), AMOUNT);

        // every other way to move money is closed during a payment too
        bytes[5] memory calls = [
            abi.encodeCall(offers.cancel, (other, 0)),
            abi.encodeCall(offers.accept, (other, 0)),
            abi.encodeCall(offers.object, (other, "x", 0)),
            abi.encodeCall(offers.disputeRejection, (other, "x")),
            abi.encodeCall(offers.publish, (actionId, address(evil), 1, DELIVERY, address(0), "x"))
        ];
        for (uint256 i; i < 5; ++i) {
            evil.arm(address(offers), calls[i]);
            _publish(funder, evil, address(0));
            assertEq(evil.result(), abi.encodeWithSelector(ReentrancyGuard.ReentrancyGuardReentrantCall.selector));
        }
    }

    /// @dev Open offers still close after the community removes the currency and replaces its modules
    function testReplacedModulesTrapNoMoney() public {
        uint256 open = _publish(funder, usdc, address(0));
        uint256 id = _taken();
        ICommunityRegistry.ModuleAddresses memory m;
        m.timelock = address(this);
        m.governor = address(this);
        m.valuableActionRegistry = address(actions);
        m.engagementsManager = address(_newEngagements());
        registry.setCommunityModules(COMMUNITY_ID, m); // no adapter, credentials, parameters or treasury
        adapter.setTokenAllowed(address(usdc), false);
        offers.setArbitrator(address(0), "");

        _judge(_deliver(worker, id), true); // in the Engagements the offer was published with
        offers.startReview(id);
        _later(7 days + 1);
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), AMOUNT);
        vm.prank(funder);
        offers.cancel(open, 0);
        assertEq(usdc.balanceOf(address(offers)), 0);
    }
}

/// @dev S21 over random walks: two plain currencies, a token that blocks recipients, one that charges a fee and one
///      that calls back, with the real jury. The test contract is its own handler
contract WorkOffersInvariantTest is WorkOffersStack {
    FeeToken internal fee;
    BlockingToken internal blocking;
    ReentrantToken internal evil;
    PlainToken[5] internal tokens;
    address[3] internal workers;
    uint256 internal lastOffer;

    function setUp() public {
        _deploy();
        fee = new FeeToken();
        blocking = new BlockingToken();
        evil = new ReentrantToken();
        _fund(fee);
        _fund(blocking);
        _fund(evil);
        tokens = [usdc, dai, PlainToken(fee), PlainToken(blocking), PlainToken(evil)];
        workers = [worker, worker2, outsider];

        bytes4[] memory s = new bytes4[](13);
        s[0] = this.doPublish.selector;
        s[1] = this.doTake.selector;
        s[2] = this.doGiveBack.selector;
        s[3] = this.doDeliver.selector;
        s[4] = this.doJudge.selector;
        s[5] = this.doReopen.selector;
        s[6] = this.doReview.selector;
        s[7] = this.doManage.selector;
        s[8] = this.doRule.selector;
        s[9] = this.doSettle.selector;
        s[10] = this.doWait.selector;
        s[11] = this.doDisturb.selector;
        s[12] = this.doRecourse.selector;
        targetSelector(FuzzSelector({addr: address(this), selectors: s}));
        targetContract(address(this));
    }

    // ============ Actions ============

    /// @dev Failed calls are part of the walk
    function _try(address who, bytes memory data) internal returns (bool ok) {
        vm.prank(who);
        (ok,) = address(offers).call(data);
    }

    function _pick(uint256 seed) internal view returns (uint256) {
        return lastOffer == 0 ? 0 : 1 + seed % lastOffer;
    }

    /// @dev Prefers an offer where the action can work: a blind choice almost never gets as far as a ruling
    function _pickIn(uint256 seed, WorkOffers.Status wanted) internal view returns (uint256) {
        uint256 first = _pick(seed);
        if (seed % 8 == 0) return first;
        for (uint256 i; i < lastOffer; ++i) {
            uint256 id = 1 + (first + i) % lastOffer;
            if (_status(id) == wanted) return id;
        }
        return first;
    }

    function doPublish(uint256 token, uint256 amount, bool fromTreasury, uint256 chosen) external {
        PlainToken t = tokens[token % 5];
        address by = fromTreasury ? treasury : funder;
        address c = chosen % 2 == 0 ? address(0) : workers[chosen % 3];
        amount = bound(amount, 100, 1_000e6);
        bool ok = _try(by, abi.encodeCall(offers.publish, (actionId, address(t), amount, DELIVERY, c, "ipfs://t")));
        if (ok) ++lastOffer;
        if (address(t) == address(fee)) assertFalse(ok);
    }

    function doTake(uint256 offer, uint256 who) external {
        _try(workers[who % 3], abi.encodeCall(offers.take, (_pickIn(offer, WorkOffers.Status.OPEN))));
    }

    function doGiveBack(uint256 offer) external {
        uint256 id = _pick(offer); // blind, so that some tasks are delivered
        if (id != 0) _try(_offer(id).worker, abi.encodeCall(offers.giveBack, (id)));
    }

    /// @dev Sometimes with an engagement that is already used or of someone else
    function doDeliver(uint256 who, uint256 engagement) external {
        address w = workers[who % 3];
        if (offers.taskOf(w) == 0) w = workers[(who % 3 + 1) % 3];
        uint256 id = offers.taskOf(w);
        uint256 last = engagements.lastEngagementId();
        if (engagement % 4 == 0 && last != 0) {
            _try(w, abi.encodeCall(offers.deliver, (id, 1 + engagement % last)));
            return;
        }
        vm.prank(w);
        try engagements.submit(actionId, "ipfs://work") returns (uint256 e) {
            _try(w, abi.encodeCall(offers.deliver, (id, e)));
        } catch {}
    }

    /// @dev The jury approves, rejects or never sits; a rejection may be appealed and never heard
    function doJudge(uint256 offer, uint256 how) external {
        uint256 id = _pickIn(offer, WorkOffers.Status.DELIVERED);
        uint256 e = id == 0 ? 0 : _offer(id).engagementId;
        if (e == 0 || engagements.isFinal(e)) return;
        (,,, Types.EngagementStatus s,,,,,,) = engagements.getEngagement(e);
        if (s != Types.EngagementStatus.Pending) return;
        if (how % 3 == 0) {
            _later(VERIFY_WINDOW + 1);
            engagements.resolveExpired(e);
        } else {
            _judge(e, how % 3 == 1);
        }
        if (how % 3 != 1 && how % 2 == 0) {
            vm.prank(_offer(id).worker);
            engagements.submitAppeal(e, "ipfs://appeal");
        }
    }

    function doReopen(uint256 offer) external {
        _try(outsider, abi.encodeCall(offers.reopen, (_pick(offer))));
    }

    function doRecourse(uint256 offer) external {
        uint256 id = _pickIn(offer, WorkOffers.Status.REJECTED);
        if (id != 0) _try(_offer(id).worker, abi.encodeCall(offers.disputeRejection, (id, "ipfs://good")));
    }

    function doReview(uint256 offer) external {
        _try(outsider, abi.encodeCall(offers.startReview, (_pickIn(offer, WorkOffers.Status.DELIVERED))));
    }

    function doManage(uint256 offer, uint256 what, uint256 who) external {
        uint256 id = what % 4 < 2 ? _pick(offer) : _pickIn(offer, WorkOffers.Status.REVIEW);
        address[3] memory managers = [funder, coordinator, address(this)];
        bytes memory data;
        if (what % 4 == 0) data = abi.encodeCall(offers.chooseWorker, (id, workers[what % 3], positionId));
        else if (what % 4 == 1) data = abi.encodeCall(offers.cancel, (id, positionId));
        else if (what % 4 == 2) data = abi.encodeCall(offers.accept, (id, positionId));
        else data = abi.encodeCall(offers.object, (id, "ipfs://bad", positionId));
        _try(managers[who % 3], data);
    }

    function doRule(uint256 offer, uint256 ruling) external {
        uint256 id = _pickIn(offer, WorkOffers.Status.DISPUTED);
        if (id == 0 || _status(id) != WorkOffers.Status.DISPUTED) return;
        arbitrator.giveRuling(_offer(id).disputeId, ruling % 4);
    }

    function doSettle(uint256 offer) external {
        WorkOffers.Status ruled = offer % 2 == 0 ? WorkOffers.Status.RULED_WORKER : WorkOffers.Status.RULED_FUNDER;
        _try(outsider, abi.encodeCall(offers.settle, (_pickIn(offer / 8, ruled))));
    }

    function doWait(uint256 time) external {
        _later(bound(time, 1 hours, 4 days));
    }

    /// @dev Pauses, blocks a recipient or arms the token that calls back
    function doDisturb(uint256 what, uint256 offer) external {
        if (what % 4 == 0) offers.paused() ? offers.unpause() : offers.pause();
        else if (what % 4 == 1) blocking.setBlocked(workers[offer % 3], !blocking.blocked(workers[offer % 3]));
        else if (what % 4 == 2) evil.arm(address(offers), abi.encodeCall(offers.settle, (_pick(offer))));
        else evil.arm(address(offers), abi.encodeCall(offers.cancel, (_pick(offer), 0)));
    }

    // ============ Invariants ============

    function _closed(WorkOffers.Status s) internal pure returns (bool) {
        return s == WorkOffers.Status.PAID || s == WorkOffers.Status.REFUNDED;
    }

    function _assertHoldsTheUnsettledOffers() internal view {
        for (uint256 t; t < 5; ++t) {
            uint256 owed;
            for (uint256 id = 1; id <= lastOffer; ++id) {
                WorkOffers.Offer memory o = _offer(id);
                if (o.terms.currency == address(tokens[t]) && !_closed(o.status)) owed += o.terms.amount;
            }
            // Equal, not only enough: paying an offer twice, or not at all, breaks it
            assertEq(tokens[t].balanceOf(address(offers)), owed);
        }
    }

    /// forge-config: default.invariant.runs = 64
    /// forge-config: default.invariant.depth = 120
    /// forge-config: default.invariant.fail-on-revert = true
    function invariant_holdsExactlyTheUnsettledOffers() public view {
        _assertHoldsTheUnsettledOffers();
        for (uint256 id = 1; id <= lastOffer; ++id) {
            WorkOffers.Offer memory o = _offer(id);
            if (o.status == WorkOffers.Status.TAKEN) assertEq(offers.taskOf(o.worker), id);
            for (uint256 other = 1; other < id && o.engagementId != 0; ++other) {
                assertTrue(_offer(other).engagementId != o.engagementId, "engagement used twice");
            }
        }
        for (uint256 i; i < 3; ++i) {
            uint256 held = offers.taskOf(workers[i]);
            if (held != 0) assertEq(_offer(held).worker, workers[i]);
        }
    }

    /// @dev Wherever the walk ended, anyone or the funder closes every offer, even while paused
    function afterInvariant() public {
        if (!offers.paused()) offers.pause();
        for (uint256 i; i < 3; ++i) blocking.setBlocked(workers[i], false);
        for (uint256 id = 1; id <= lastOffer; ++id) _close(id);
        _assertHoldsTheUnsettledOffers();
        for (uint256 t; t < 5; ++t) assertEq(tokens[t].balanceOf(address(offers)), 0);
    }

    function _close(uint256 id) internal {
        _later(100 days); // past every deadline; the arbitrator stays silent
        WorkOffers.Offer memory o = _offer(id);
        if (_closed(o.status)) return;
        if (o.status == WorkOffers.Status.DELIVERED) {
            if (!engagements.isFinal(o.engagementId)) {
                uint256 appealId = engagements.appealOf(o.engagementId);
                if (appealId != 0) {
                    engagements.resolveExpiredAppeal(appealId);
                } else {
                    engagements.resolveExpired(o.engagementId);
                    _later(8 days);
                }
            }
            offers.startReview(id);
            _later(100 days);
            o = _offer(id);
        }
        if (uint8(o.status) < uint8(WorkOffers.Status.DELIVERED) || o.status == WorkOffers.Status.REJECTED) {
            if (!o.terms.fromTreasury) vm.prank(funder);
            offers.cancel(id, 0);
        } else {
            offers.settle(id);
        }
        assertTrue(_closed(_status(id)));
    }

    /// @dev The actions reach the contract, or the walk proves nothing
    function testTheWalkReachesEveryEnding() public {
        this.doPublish(0, 500, true, 0);
        this.doTake(0, 0);
        this.doDeliver(0, 1);
        this.doJudge(0, 1);
        this.doReview(0);
        assertEq(uint8(_status(1)), uint8(WorkOffers.Status.REVIEW));
        this.doManage(0, 3, 1);
        this.doRule(0, 2);
        this.doSettle(0);
        assertEq(uint8(_status(1)), uint8(WorkOffers.Status.REFUNDED));
        this.doPublish(1, 500, false, 0);
        this.doManage(1, 1, 0);
        assertEq(uint8(_status(2)), uint8(WorkOffers.Status.REFUNDED));
        _later(2); // the action's cooldown
        this.doPublish(1, 500, false, 0);
        this.doTake(2, 0);
        this.doDeliver(0, 1);
        this.doJudge(2, 5); // rejected, not appealed
        _later(8 days);
        this.doReview(2);
        assertEq(uint8(_status(3)), uint8(WorkOffers.Status.REJECTED));
        this.doRecourse(2);
        this.doRule(2, 1);
        this.doSettle(10);
        assertEq(uint8(_status(3)), uint8(WorkOffers.Status.PAID));
        afterInvariant();
    }
}

/// @dev A second walk that follows who received each payment and why. Appeals are heard, and the treasury and the
///      arbitrator are replaced while offers are open
contract WorkOffersPayoutsWalkTest is WorkOffersStack {
    address internal constant SECOND_TREASURY = address(0x7EA);
    address[3] internal workers;
    mapping(uint256 => uint256) internal closedTimes;
    mapping(WorkOffers.Status => uint256) internal reached;
    uint256 internal appealsWon;
    uint256 internal paidAfterRejection;
    uint256 internal refundedByTheArbitrator;

    function setUp() public {
        _deploy();
        workers = [worker, worker2, outsider];
        vm.startPrank(SECOND_TREASURY);
        usdc.approve(address(offers), type(uint256).max);
        dai.approve(address(offers), type(uint256).max);
        vm.stopPrank();
    }

    function _held(address who) internal view returns (uint256) {
        return usdc.balanceOf(who) + dai.balanceOf(who);
    }

    /// @dev Makes a call and checks that exactly the right accounts received exactly the offers it closed
    function _call(address who, bytes memory data) internal {
        uint256 n = offers.lastOfferId();
        WorkOffers.Status[] memory old = new WorkOffers.Status[](n + 1);
        for (uint256 i = 1; i <= n; ++i) old[i] = _status(i);
        address[5] memory accounts = [workers[0], workers[1], workers[2], funder, _modules().treasuryVault];
        uint256[5] memory expected;
        for (uint256 k; k < 5; ++k) expected[k] = _held(accounts[k]);

        vm.prank(who);
        (bool ok,) = address(offers).call(data);
        if (!ok || bytes4(data) == offers.publish.selector) return;
        for (uint256 i = 1; i <= n; ++i) {
            WorkOffers.Offer memory o = _offer(i);
            if (o.status == old[i]) continue;
            ++reached[o.status];
            assertLt(uint8(old[i]), uint8(WorkOffers.Status.PAID), "a closed offer moved");
            address to;
            if (o.status == WorkOffers.Status.PAID) {
                to = o.worker;
                _checkPayment(o, old[i]);
            } else if (o.status == WorkOffers.Status.REFUNDED) {
                to = o.terms.fromTreasury ? accounts[4] : funder;
                _checkRefund(o, old[i]);
            } else {
                continue;
            }
            ++closedTimes[i];
            for (uint256 k; k < 5; ++k) if (accounts[k] == to) expected[k] += o.terms.amount;
        }
        for (uint256 k; k < 5; ++k) assertEq(_held(accounts[k]), expected[k]);
    }

    function _outcome(WorkOffers.Offer memory o) internal view returns (Types.EngagementStatus s) {
        uint256 typeId;
        address participant;
        (typeId, participant,, s,,,,,,) = engagements.getEngagement(o.engagementId);
        assertEq(typeId, o.terms.actionTypeId);
        assertEq(participant, o.worker);
        assertTrue(engagements.isFinal(o.engagementId));
    }

    function _checkPayment(WorkOffers.Offer memory o, WorkOffers.Status old) internal {
        if (_outcome(o) == Types.EngagementStatus.Approved) return;
        assertTrue(old == WorkOffers.Status.RULED_WORKER, "rejected work paid without a ruling");
        ++paidAfterRejection;
    }

    function _checkRefund(WorkOffers.Offer memory o, WorkOffers.Status old) internal {
        if (o.engagementId == 0) return;
        if (old == WorkOffers.Status.RULED_FUNDER) {
            ++refundedByTheArbitrator;
            return;
        }
        assertTrue(_outcome(o) == Types.EngagementStatus.Rejected, "approved work refunded without a ruling");
        assertTrue(old == WorkOffers.Status.REJECTED || old == WorkOffers.Status.DISPUTED);
    }

    function _judgeSome(uint256 e, uint256 r) internal {
        (, address participant,, Types.EngagementStatus s,,,,,,) = engagements.getEngagement(e);
        if (s == Types.EngagementStatus.Pending) {
            if (r % 4 == 0) {
                _later(VERIFY_WINDOW + 1);
                engagements.resolveExpired(e);
            } else {
                _draw(e);
                if (engagements.getEngagementJurors(e).length == 0) _draw(e); // too late for its block: armed again
                address[] memory jurors = engagements.getEngagementJurors(e);
                for (uint256 i; i < 2; ++i) {
                    vm.prank(jurors[i]);
                    engagements.verify(e, r % 4 != 2);
                }
            }
        } else if (!engagements.isFinal(e)) {
            uint256 appealId = engagements.appealOf(e);
            if (appealId == 0) {
                vm.prank(participant);
                engagements.submitAppeal(e, "ipfs://appeal");
            } else if (r % 3 == 0) {
                _later(7 days + 1);
                engagements.resolveExpiredAppeal(appealId);
            } else {
                vm.roll(vm.getBlockNumber() + 400);
                engagements.selectAppealJurors(appealId); // too late for its block: armed again
                vm.roll(vm.getBlockNumber() + 3);
                engagements.selectAppealJurors(appealId);
                (,,,,,, address[] memory jurors,,,) = engagements.getAppeal(appealId);
                for (uint256 i; i < 2; ++i) {
                    vm.prank(jurors[i]);
                    engagements.voteAppeal(appealId, r % 3 == 1);
                }
                if (r % 3 == 1) ++appealsWon;
            }
        }
    }

    function _step(uint256 r) internal {
        uint256 n = offers.lastOfferId();
        uint256 action = n == 0 ? 0 : r % 18;
        r >>= 8;
        if (action < 2) {
            _publishSome(r);
        } else if (action < 5) {
            _call(workers[r % 3], abi.encodeCall(offers.take, (1 + (r >> 16) % n)));
        } else if (action == 5) {
            _call(workers[r % 3], abi.encodeCall(offers.giveBack, (1 + (r >> 16) % n)));
        } else if (action < 8) {
            _deliverSome(workers[r % 3], r >> 3);
        } else if (action < 13) {
            for (uint256 i = 1; i <= n; ++i) _advance(i, action, r >> i);
        } else if (action < 15) {
            _manageSome(1 + (r >> 16) % n, r);
        } else if (action == 15) {
            for (uint256 i = 1; i <= n; ++i) _disputeSome(i, r >> i);
        } else if (action == 16) {
            for (uint256 i = 1; i <= n; ++i) _call(outsider, abi.encodeCall(offers.settle, (i)));
        } else {
            _disturb(r);
        }
    }

    function _publishSome(uint256 r) internal {
        address by = r % 2 == 0 ? _modules().treasuryVault : funder;
        address chosen = (r >> 4) % 3 == 0 ? workers[(r >> 8) % 3] : address(0);
        uint256 action = (r >> 9) % 5 == 0 ? otherActionId : actionId;
        address currency = (r >> 12) % 2 == 0 ? address(usdc) : address(dai);
        _call(by, abi.encodeCall(offers.publish, (action, currency, 1 + r % 1e9, DELIVERY, chosen, "ipfs://t")));
    }

    function _deliverSome(address who, uint256 r) internal {
        uint256 id = offers.taskOf(who);
        uint256 last = engagements.lastEngagementId();
        if (r % 4 == 0 && last != 0) {
            _call(who, abi.encodeCall(offers.deliver, (id, 1 + (r >> 2) % last))); // any engagement
            return;
        }
        if (id == 0) return;
        uint256 typeId = _offer(id).terms.actionTypeId;
        vm.prank(who);
        try engagements.submit(typeId, "ipfs://work") returns (uint256 e) {
            _call(who, abi.encodeCall(offers.deliver, (id, e)));
        } catch {}
    }

    function _advance(uint256 id, uint256 action, uint256 r) internal {
        if (action == 11) {
            if (r % 4 == 0) _call(outsider, abi.encodeCall(offers.reopen, (id)));
        } else if (action == 12) {
            _call(outsider, abi.encodeCall(offers.startReview, (id)));
        } else if (_status(id) == WorkOffers.Status.DELIVERED && r % 2 == 0) {
            _judgeSome(_offer(id).engagementId, r >> 1);
        }
    }

    function _manageSome(uint256 id, uint256 r) internal {
        address[5] memory callers = [funder, coordinator, address(this), _modules().treasuryVault, outsider];
        uint256 token = (r >> 40) % 2 == 0 ? 0 : positionId;
        bytes memory data;
        if (r % 4 < 2) data = abi.encodeCall(offers.cancel, (id, token));
        else if (r % 4 == 2) data = abi.encodeCall(offers.accept, (id, token));
        else data = abi.encodeCall(offers.chooseWorker, (id, r % 5 == 0 ? address(0) : workers[(r >> 8) % 3], token));
        _call(callers[(r >> 32) % 5], data);
    }

    /// @dev Either side goes to the arbitrator; a later step rules
    function _disputeSome(uint256 id, uint256 r) internal {
        WorkOffers.Offer memory o = _offer(id);
        if (o.status == WorkOffers.Status.DISPUTED) {
            if (r % 3 != 0) _call(o.terms.arbitrator, abi.encodeCall(offers.rule, (o.disputeId, (r >> 1) % 4)));
        } else if (r % 2 == 0) {
            _call(o.terms.fromTreasury ? coordinator : funder, abi.encodeCall(offers.object, (id, "e", positionId)));
            _call(o.worker, abi.encodeCall(offers.disputeRejection, (id, "e")));
        }
    }

    function _disturb(uint256 r) internal {
        if (r % 5 == 0) {
            _later(1 + (r >> 8) % 100 days);
        } else if (r % 5 == 1) {
            _later((r >> 8) % 3 days);
        } else if (r % 5 == 2) {
            offers.setArbitrator(address(new MockArbitrator()), "");
        } else if (r % 5 == 3) {
            offers.paused() ? offers.unpause() : offers.pause();
        } else {
            ICommunityRegistry.ModuleAddresses memory m = _modules();
            m.treasuryVault = m.treasuryVault == treasury ? SECOND_TREASURY : treasury;
            registry.setCommunityModules(COMMUNITY_ID, m);
        }
    }

    function _walk(uint256 seed) internal {
        for (uint256 i; i < 150; ++i) _step(uint256(keccak256(abi.encode(seed, i))));
        uint256 owedUsdc;
        uint256 owedDai;
        for (uint256 i = 1; i <= offers.lastOfferId(); ++i) {
            WorkOffers.Offer memory o = _offer(i);
            bool closed = uint8(o.status) >= uint8(WorkOffers.Status.PAID);
            assertEq(closedTimes[i], closed ? 1 : 0);
            if (closed) continue;
            if (o.terms.currency == address(usdc)) owedUsdc += o.terms.amount;
            else owedDai += o.terms.amount;
        }
        assertEq(usdc.balanceOf(address(offers)), owedUsdc);
        assertEq(dai.balanceOf(address(offers)), owedDai);
    }

    /// forge-config: default.fuzz.runs = 100
    function testFuzz_EveryPaymentHasItsReason(uint256 seed) public {
        _walk(seed);
    }

    /// @return seen One bit per status reached, and three more for the endings that need an appeal or the arbitrator
    function walkAndReport(uint256 seed) external returns (uint256 seen) {
        _walk(seed);
        for (uint8 s; s <= uint8(type(WorkOffers.Status).max); ++s) {
            if (reached[WorkOffers.Status(s)] != 0) seen |= 1 << s;
        }
        if (appealsWon != 0) seen |= 1 << 16;
        if (paidAfterRejection != 0) seen |= 1 << 17;
        if (refundedByTheArbitrator != 0) seen |= 1 << 18;
    }

    /// @dev Walks with fixed seeds, each from the start, until together they have seen every status and ending
    function testTheWalkSeesEveryStatus() public {
        vm.pauseGasMetering(); // several walks do not fit in one test
        uint256 all = (7 << 16) | (1 << (uint256(type(WorkOffers.Status).max) + 1)) - 2; // every status but NONE
        uint256 seen;
        uint256 start = vm.snapshotState();
        for (uint256 seed; seed < 100; ++seed) {
            seen |= this.walkAndReport(seed);
            if (seen == all) return;
            vm.revertToState(start);
        }
        assertEq(seen, all, "a status or an ending was never reached");
    }
}

/// @dev S7: the community's real Safe v1.5.0, behind the real TreasuryPolicyGuard, funds an offer
contract WorkOffersSafeTest is GuardBase {
    uint256 internal constant AMOUNT = 100 ether;
    WorkOffers internal offers;
    uint256 internal actionId;

    function setUp() public {
        _deployFixture();
        _installGuard(timelock);
        ValuableActionRegistry actions =
            new ValuableActionRegistry(address(manager), address(registry), address(this), communityId);
        address sbt = address(new ModuleStandIn());
        SBTPermissions permissions = new SBTPermissions(address(manager), communityId, sbt);
        Engagements engagements =
            new Engagements(address(manager), address(actions), sbt, sbt, sbt, communityId);
        registry.setModuleAddress(communityId, keccak256("governor"), sbt);
        registry.setModuleAddress(communityId, keccak256("valuableActionRegistry"), address(actions));
        registry.setModuleAddress(communityId, keccak256("engagementsManager"), address(engagements));
        registry.setModuleAddress(communityId, keccak256("treasuryAdapter"), address(adapter));
        Types.ValuableAction memory a;
        a.membershipTokenReward = 1;
        a.jurorsMin = 1;
        a.panelSize = 1;
        a.verifyWindow = 1 days;
        a.cooldownPeriod = 1;
        a.maxConcurrent = 1;
        a.evidenceSpecCID = "spec";
        actionId = actions.proposeValuableActionByAuthority(a, "ref");
        actions.activateFromGovernance(actionId, "ref");

        offers = new WorkOffers(address(manager), communityId, address(permissions), address(registry));
        offers.setArbitrator(address(new MockArbitrator()), "");
    }

    function _approveData() internal view returns (bytes memory) {
        return abi.encodeCall(IERC20.approve, (address(offers), AMOUNT));
    }

    function _publishData() internal view returns (bytes memory) {
        return abi.encodeCall(offers.publish, (actionId, address(token), AMOUNT, 10 days, address(0), "ipfs://task"));
    }

    function testTheSafeFundsAnOfferOnceTheCallIsRegistered() public {
        vm.expectRevert(
            abi.encodeWithSelector(TreasuryPolicyGuard.PolicyRejected.selector, adapter.REASON_ADAPTER_NOT_ALLOWED())
        );
        _exec(timelock, address(token), _approveData());

        adapter.setCallAllowed(address(offers), offers.publish.selector, true);
        assertTrue(_exec(timelock, address(token), _approveData()));
        assertTrue(_exec(timelock, address(offers), _publishData()));

        assertEq(token.balanceOf(address(offers)), AMOUNT);
        assertEq(token.allowance(safe, address(offers)), 0);
        assertTrue(offers.getOffer(1).terms.fromTreasury);
        assertEq(offers.getOffer(1).terms.funder, safe);
        offers.cancel(1, 0);
        assertEq(token.balanceOf(safe), 1_000 ether);
    }

    /// @dev The guard charges the window for the approval and again for the outflow: funding 100 uses 200
    function testTheSpendingWindowCountsTheAmountTwice() public {
        adapter.setCallAllowed(address(offers), offers.publish.selector, true);
        adapter.setCapBps(address(token), 1_000); // 10% of 1000 per transaction
        _setParam(guard.windowAbsKey(address(token)), 2 * AMOUNT);
        assertTrue(_exec(timelock, address(token), _approveData()));
        assertTrue(_exec(timelock, address(offers), _publishData()));
        (bool active,,, uint256 spent) = guard.windowStatus(address(token));
        assertTrue(active);
        assertEq(spent, 2 * AMOUNT);
    }

    function testAWindowBelowTwiceTheAmountStopsThePublication() public {
        adapter.setCallAllowed(address(offers), offers.publish.selector, true);
        _setParam(guard.windowAbsKey(address(token)), 2 * AMOUNT - 1);
        assertTrue(_exec(timelock, address(token), _approveData()));
        vm.expectRevert(
            abi.encodeWithSelector(
                TreasuryPolicyGuard.WindowCapExceeded.selector, address(token), 2 * AMOUNT, 2 * AMOUNT - 1
            )
        );
        _exec(timelock, address(offers), _publishData());
    }
}

/// @dev Only its code matters: the registry refuses modules without code
contract ModuleStandIn {}
