// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {WorkOffers} from "contracts/modules/WorkOffers.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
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

    function _expireRejected(uint256 engagementId) internal {
        _judge(engagementId, false);
        _later(7 days + 1);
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

        uint256 engagementId = _deliver(worker, first);
        assertEq(offers.taskOf(worker), 0);
        _take(worker, second); // while the jury still decides the first

        // the end of the first must not free the place held by the second
        _expireRejected(engagementId);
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

        _expireRejected(engagementId);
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

    function testReopenWaitsForTheFinalRejection() public {
        (uint256 id, uint256 engagementId) = _delivered();
        bytes memory notRejected = abi.encodeWithSelector(WorkOffers.NotFinallyRejected.selector, engagementId);
        vm.expectRevert(notRejected); // the jury has not decided
        offers.reopen(id);
        _judge(engagementId, false);
        vm.expectRevert(notRejected); // the worker can appeal
        offers.reopen(id);
        _later(7 days + 1);
        offers.reopen(id);

        WorkOffers.Offer memory o = _offer(id);
        assertEq(uint8(o.status), uint8(WorkOffers.Status.OPEN));
        assertEq(o.engagementId, 0);
        assertEq(o.worker, address(0));
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.CannotTakeAgain.selector, worker));
        _take(worker, id);
    }

    /// @dev Neither reopening nor cancelling gets ahead of an appeal, and the appeal that wins is paid
    function testASuccessfulAppealIsPaid() public {
        (uint256 id, uint256 engagementId) = _delivered();
        _judge(engagementId, false);
        vm.prank(worker);
        uint256 appealId = engagements.submitAppeal(engagementId, "ipfs://appeal");
        _later(30 days);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinallyRejected.selector, engagementId));
        offers.reopen(id);
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinallyRejected.selector, engagementId));
        offers.cancel(id, 0);

        vm.roll(vm.getBlockNumber() + 3);
        engagements.selectAppealJurors(appealId);
        (,,,,,, address[] memory jurors,,,) = engagements.getAppeal(appealId);
        for (uint256 i; i < 2; ++i) {
            vm.prank(jurors[i]);
            engagements.voteAppeal(appealId, true);
        }
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinallyRejected.selector, engagementId));
        offers.reopen(id);
        offers.startReview(id);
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
        offers.reopen(id);
        vm.prank(funder);
        offers.cancel(id, 0);
        assertEq(usdc.balanceOf(address(offers)), 0);
    }

    // ============ S14: review ============

    function testAnyoneStartsTheReviewOnceApproved() public {
        (uint256 id, uint256 engagementId) = _delivered();
        bytes memory notApproved = abi.encodeWithSelector(WorkOffers.NotFinallyApproved.selector, engagementId);
        vm.expectRevert(notApproved);
        offers.startReview(id);
        _judge(engagementId, true);

        uint64 ends = uint64(vm.getBlockTimestamp()) + 7 days;
        vm.expectEmit(address(offers));
        emit WorkOffers.ReviewStarted(id, outsider, ends);
        vm.prank(outsider);
        offers.startReview(id);
        assertEq(_offer(id).reviewEnds, ends);

        vm.expectRevert(_invalidStatus(WorkOffers.Status.REVIEW));
        offers.startReview(id);
    }

    function testARejectionDoesNotStartTheReview() public {
        (uint256 id, uint256 engagementId) = _delivered();
        _expireRejected(engagementId);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinallyApproved.selector, engagementId));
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

    function testAnyOtherRulingPaysTheWorker() public {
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
        _later(30 days);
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
        _later(30 days + 1);
        arbitrator.giveRuling(1, 2);
        offers.settle(id);
        assertEq(usdc.balanceOf(worker), AMOUNT);
    }

    function testARulingInTheLastSecondCounts() public {
        uint256 id = _disputed();
        _later(30 days);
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

    function testDeliveredWorkIsCancelledOnlyWhenFinallyRejected() public {
        (uint256 id, uint256 engagementId) = _delivered();
        vm.prank(funder);
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinallyRejected.selector, engagementId));
        offers.cancel(id, 0);
        _expireRejected(engagementId);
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
        vm.expectRevert(abi.encodeWithSelector(WorkOffers.NotFinallyRejected.selector, engagementId));
        offers.cancel(id, 0);
        offers.startReview(id);
        vm.prank(funder);
        vm.expectRevert(_invalidStatus(WorkOffers.Status.REVIEW));
        offers.cancel(id, 0);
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

    // ============ S21 to S23: safety ============

    function testPauseStopsOnlyPublishingAndTaking() public {
        uint256 open = _publish(funder, usdc, address(0));
        uint256 given = _publish(funder, usdc, worker2);
        _take(worker2, given);
        uint256 expired = _publish(funder, usdc, outsider);
        _take(outsider, expired);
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
        arbitrator.giveRuling(1, 2);
        offers.settle(id);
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
        bytes[4] memory calls = [
            abi.encodeCall(offers.cancel, (other, 0)),
            abi.encodeCall(offers.accept, (other, 0)),
            abi.encodeCall(offers.object, (other, "x", 0)),
            abi.encodeCall(offers.publish, (actionId, address(evil), 1, DELIVERY, address(0), "x"))
        ];
        for (uint256 i; i < 4; ++i) {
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

        bytes4[] memory s = new bytes4[](12);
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
        _later(40 days); // past every deadline; the arbitrator stays silent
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
            (,,, Types.EngagementStatus s,,,,,,) = engagements.getEngagement(o.engagementId);
            if (s == Types.EngagementStatus.Approved) {
                offers.startReview(id);
                _later(40 days);
                offers.settle(id);
                return;
            }
        }
        if (uint8(o.status) <= uint8(WorkOffers.Status.DELIVERED)) {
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
        afterInvariant();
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
