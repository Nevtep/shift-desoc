// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {JuryRandomness} from "contracts/modules/JuryRandomness.sol";
import {VerifierManager} from "contracts/modules/VerifierManager.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {JuryStack} from "test/mocks/JuryStack.sol";
import {MockVRFWrapper} from "test/mocks/MockVRFWrapper.sol";

/// @dev A worker that is a contract: it may refuse the change or use it to call back
contract ContractWorker {
    Engagements internal immutable engagements;
    uint256 internal immutable actionId;
    bool internal accepts;
    bool internal reenters;

    constructor(Engagements engagements_, uint256 actionId_) {
        engagements = engagements_;
        actionId = actionId_;
    }

    function set(bool accepts_, bool reenters_) external {
        accepts = accepts_;
        reenters = reenters_;
    }

    function submit() external payable returns (uint256) {
        return engagements.submit{value: msg.value}(actionId, "ipfs://work");
    }

    function appeal(uint256 engagementId) external payable returns (uint256) {
        return engagements.submitAppeal{value: msg.value}(engagementId, "ipfs://appeal");
    }

    receive() external payable {
        require(accepts, "no change, thanks");
        if (reenters) {
            (bool ok, bytes memory reason) = address(engagements).call{value: msg.value}(
                abi.encodeCall(Engagements.submit, (actionId, "ipfs://again"))
            );
            require(!ok && bytes4(reason) == ReentrancyGuard.ReentrancyGuardReentrantCall.selector, "it got in");
        }
    }
}

/// @notice Juries drawn with Chainlink VRF (SHI-348), over the real election, registry and roles
contract JuryRandomnessTest is JuryStack {
    uint256 internal constant GAS_PRICE = 0.01 gwei;
    uint256 internal constant NUMBER = uint256(keccak256("number"));

    VerifierPowerToken1155 internal vpt;
    VerifierElection internal election;

    function setUp() public {
        _deployBase();
        vpt = new VerifierPowerToken1155(address(am), "uri", COMMUNITY_ID);
        election = new VerifierElection(address(am), address(vpt), COMMUNITY_ID, address(params), address(registry));
        am.grantRole(0, address(election), 0);
        vpt.initializeCommunity("metadata");
        _setRoster(10);
        _deployJury(address(election));
        actionId = _action(2, 3);
        vm.deal(worker, 1 ether);
    }

    // ============ S1 to S5: the request ============

    function testOneTransactionOfTheWorkerAndTheJuryAppearsByItself() public {
        uint256 price = _price();
        vm.expectEmit(address(engagements));
        emit Engagements.JuryRequested(1, 0, 1, address(randomness), price);
        uint256 id = _submit();
        assertEq(_jurors(id).length, 0);

        vm.expectEmit(address(randomness));
        emit JuryRandomness.NumberReceived(1, id, NUMBER);
        vrf.fulfill(1, NUMBER);
        assertEq(_jurors(id).length, 3);
        _expectStatus(1, JuryRandomness.Status.FINISHED);

        _reject(id);
        uint256 selectionId = APPEAL_SELECTION_BASE + 1;
        vm.expectEmit(address(engagements));
        emit Engagements.JuryRequested(id, 1, 2, address(randomness), price);
        uint256 appealId = _appeal(id);
        vm.expectEmit(address(randomness));
        emit JuryRandomness.NumberReceived(2, selectionId, NUMBER);
        vrf.fulfill(2, NUMBER);
        assertEq(_appealJurors(appealId).length, 3);
    }

    function testTheWorkerPaysTheExactPriceAndGetsTheRestBack() public {
        vm.txGasPrice(GAS_PRICE);
        vrf.setL1Cost(1234);
        uint256 price = _price();
        uint256 gas_ = engagements.juryCallbackGas(10, 3);
        assertEq(price, GAS_PRICE * 13_400 + (GAS_PRICE * (gas_ + 128_935) + 1234) * 160 / 100, "the Wrapper's price");
        assertEq(engagements.juryPrice(actionId, GAS_PRICE), price);

        uint256 id = _submitPaying(price + 5);
        assertEq(worker.balance, 1 ether - price);
        assertEq(address(vrf).balance, price);
        _submitPaying(price);
        assertEq(address(vrf).balance, 2 * price);

        _answerJury(id);
        _reject(id);
        vm.prank(worker);
        engagements.submitAppeal{value: 1 ether - 2 * price}(id, "ipfs://appeal");
        assertEq(worker.balance, 1 ether - 3 * price);
        assertEq(address(vrf).balance, 3 * price);
        assertEq(address(engagements).balance + address(randomness).balance, 0);
    }

    function testAnUnderpaidRequestSaysHowMuchItNeeds() public {
        uint256 id = _submit();
        _answerJury(id);
        _reject(id);

        vm.txGasPrice(GAS_PRICE);
        uint256 price = _price();
        vm.expectRevert(abi.encodeWithSelector(Engagements.InsufficientPayment.selector, price));
        _submitPaying(price - 1);
        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(Engagements.InsufficientPayment.selector, price));
        engagements.submitAppeal{value: price - 1}(id, "ipfs://appeal");
    }

    function testAQuoteOutsideATransactionUsesTheGivenGasPrice() public view {
        assertEq(randomness.price(1_000_000), 0);
        assertEq(
            randomness.quote(1_000_000, GAS_PRICE), vrf.estimateRequestPriceNative(1_000_000, 1, GAS_PRICE)
        );
        assertGt(engagements.juryPrice(actionId, GAS_PRICE), 0);
    }

    function testWhoCannotReceiveTheChangePaysTheExactPrice() public {
        vm.txGasPrice(GAS_PRICE);
        ContractWorker strict = new ContractWorker(engagements, actionId);
        uint256 price = _price();
        vm.expectRevert(Engagements.RefundFailed.selector);
        strict.submit{value: price + 1}();
        assertEq(engagements.lastEngagementId(), 0);

        uint256 id = strict.submit{value: price}();
        _later(WINDOW + 1);
        engagements.resolveExpired(id);
        vm.expectRevert(Engagements.RefundFailed.selector);
        strict.appeal{value: price + 1}(id);
        assertEq(strict.appeal{value: price}(id), 1);
    }

    function testTheChangeCannotBeUsedToComeBackIn() public {
        vm.txGasPrice(GAS_PRICE);
        ContractWorker sly = new ContractWorker(engagements, actionId);
        sly.set(true, true);
        uint256 price = _price();
        uint256 id = sly.submit{value: 3 * price}();
        assertEq(engagements.lastEngagementId(), 1);
        assertEq(address(sly).balance, 2 * price);

        _later(WINDOW + 1);
        engagements.resolveExpired(id);
        sly.appeal{value: 3 * price}(id);
        assertEq(engagements.lastEngagementId(), 1);
        assertEq(vrf.lastRequestId(), 2);
    }

    function testWithTooFewVerifiersNobodyPays() public {
        _setRoster(5);
        uint256 id = _submit();
        _answerJury(id);
        _reject(id);
        vm.txGasPrice(GAS_PRICE);

        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVerifiers.selector, 2, 3));
        engagements.submitAppeal{value: 1 ether}(id, "ipfs://appeal");
        assertEq(engagements.appealOf(id), 0, "it can still appeal when there are more");

        _setRoster(2);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVerifiers.selector, 2, 3));
        _submitPaying(1 ether);
        assertEq(worker.balance, 1 ether);
        assertEq(engagements.lastEngagementId(), id);
    }

    function testNobodyGetsASecondNumber() public {
        uint256 id = _submit();
        vm.prank(address(engagements));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Jury already frozen"));
        verifierManager.freezeJury(id, 3, new address[](0));

        // The answer never arrives: the work closes and the only appeal is the only other request
        _later(WINDOW + 1);
        engagements.resolveExpired(id);
        uint256 appealId = _appeal(id);
        vm.expectRevert(Engagements.AlreadyAppealed.selector);
        _appeal(id);
        _later(7 days + 1);
        engagements.resolveExpiredAppeal(appealId);
        vm.expectRevert(Engagements.AlreadyAppealed.selector);
        _appeal(id);
        assertEq(vrf.lastRequestId(), 2);
    }

    function testADisabledWrapperStopsTheSubmission() public {
        vrf.setDisabled(true);
        vm.expectRevert("wrapper is disabled");
        _submit();
    }

    // ============ S6 to S8: what is frozen ============

    /// @dev Every change of the roster, the parameters and the action type between the request and the answer
    function testNothingThatChangesAfterTheRequestChangesTheJury() public {
        params.setBool(COMMUNITY_ID, verifierManager.USE_VPT_WEIGHTING(), true);
        params.setUint256(COMMUNITY_ID, verifierManager.MAX_WEIGHT_PER_VERIFIER(), 400);
        uint256 first = _submit();
        _answerJury(first);
        _reject(first);
        uint256 id = _submit();
        uint256 appealId = _appeal(first);

        uint256 start = vm.snapshotState();
        (address[] memory jury, address[] memory appealJury) = _answerBoth(id, appealId);
        uint256 changes = 9;
        for (uint256 change; change <= changes; ++change) {
            vm.revertToState(start);
            if (change == changes) {
                for (uint256 i; i < changes; ++i) _change(i, jury);
            } else {
                _change(change, jury);
            }
            (address[] memory jurors, address[] memory appealJurors) = _answerBoth(id, appealId);
            assertEq(jurors, jury);
            assertEq(appealJurors, appealJury);
            assertEq(_deadline(id), vm.getBlockTimestamp() + WINDOW);
            (,,,,, uint64 appealDeadline,,,,) = engagements.getAppeal(appealId);
            assertEq(appealDeadline, vm.getBlockTimestamp() + WINDOW);
            (,,,,,,,,, uint32 required) = engagements.engagements(id);
            assertEq(required, 2);
        }
    }

    function testTheWeightingOfTheRequestIsTheOneUsed() public {
        uint256 uniform = _submit();
        params.setBool(COMMUNITY_ID, verifierManager.USE_VPT_WEIGHTING(), true);
        uint256 weighted = _submit();
        params.setBool(COMMUNITY_ID, verifierManager.USE_VPT_WEIGHTING(), false);

        vm.expectEmit(true, true, true, false, address(verifierManager));
        emit VerifierManager.JurorsSelected(uniform, COMMUNITY_ID, new address[](0), new uint256[](0), 0, false);
        _answerJury(uniform);
        (,, bool isWeighted,) = verifierManager.frozenJuries(uniform);
        assertFalse(isWeighted);
        (,, isWeighted,) = verifierManager.frozenJuries(weighted);
        assertTrue(isWeighted);
        _answerJury(weighted);
        assertEq(_jurors(weighted).length, 3);
    }

    function testAJurorBannedAfterTheRequestStillSits() public {
        _setRoster(3);
        uint256 id = _submit();
        address[] memory banned = new address[](1);
        banned[0] = _verifier(1);
        election.banVerifiers(banned, "reason");
        _answerJury(id);
        assertEq(_jurors(id).length, 3);
        assertTrue(_contains(_jurors(id), _verifier(1)));
    }

    function testEachListIsStoredOnce() public {
        address firstList = _listOf(_submit());
        address worker2 = makeAddr("worker2");
        vm.prank(worker2);
        uint256 id = engagements.submit(actionId, "ipfs://work");
        assertEq(_listOf(id), firstList, "shared by every request");

        election.adjustVerifierPower(_verifier(0), 999, "reason");
        address secondList = _listOf(_submit());
        assertTrue(secondList != firstList, "another weight, another list");

        election.adjustVerifierPower(_verifier(0), 100, "reason");
        assertEq(_listOf(_submit()), firstList, "a list that returns is not stored again");
        assertEq(firstList.code.length, 1 + 10 * 32);
    }

    function testAListThatCannotBeStoredStopsTheRequest() public {
        address next = vm.computeCreateAddress(address(verifierManager), vm.getNonce(address(verifierManager)));
        vm.etch(next, hex"01");
        vm.expectRevert(VerifierManager.ListNotStored.selector);
        _submit();
    }

    function testFuzzNobodyExcludedIsDrawnAndNoJurorRepeats(
        uint256 number,
        uint256 size,
        uint256 panelSize,
        uint256 position,
        bool weighted
    ) public {
        panelSize = bound(panelSize, 1, 6);
        size = bound(size, 2 * panelSize + 1, 2 * panelSize + 8);
        _setRoster(size);
        params.setBool(COMMUNITY_ID, verifierManager.USE_VPT_WEIGHTING(), weighted);
        worker = _verifier(position % size); // the participant is a verifier
        actionId = _action(uint32(panelSize), uint32(panelSize));

        uint256 id = _submit();
        _answerJury(id, number);
        address[] memory jury = _jurors(id);
        assertEq(jury.length, panelSize);
        _assertValidJury(jury);
        _reject(id);

        uint256 appealId = _appeal(id);
        _answerJury(APPEAL_SELECTION_BASE + appealId, uint256(keccak256(abi.encode(number))));
        address[] memory appealJury = _appealJurors(appealId);
        assertEq(appealJury.length, panelSize);
        _assertValidJury(appealJury);
        for (uint256 i; i < panelSize; ++i) {
            assertFalse(_contains(jury, appealJury[i]), "an original juror");
        }
    }

    // ============ S9 and S10: the provider and who can call what ============

    function testConstructorChecksItsSettings() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new JuryRandomness(address(0), address(vrf), 0);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Wrapper is not a contract"));
        new JuryRandomness(address(am), makeAddr("another network"), 0);

        JuryRandomness other = new JuryRandomness(address(am), address(vrf), 7);
        other.request(1, 100_000); // this contract is the admin
        assertEq(vrf.lastConfirmations(), 7);
        assertEq(address(other.wrapper()), address(vrf));
        assertEq(other.confirmations(), 7);
    }

    function testOnlyTheWrapperDeliversANumber() public {
        _submit();
        uint256[] memory words = new uint256[](1);
        vm.expectRevert(abi.encodeWithSelector(Errors.UnauthorizedCaller.selector, address(this)));
        randomness.rawFulfillRandomWords(1, words);
    }

    function testOnlyEachContractCallsTheOther() public {
        address anyone = makeAddr("anyone");
        bytes memory unauthorized =
            abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, anyone);
        uint256 id = _submit();
        vm.startPrank(anyone);
        vm.expectRevert(unauthorized);
        randomness.request(id, 100_000);
        vm.expectRevert(unauthorized);
        engagements.assignJury(id, NUMBER);
        vm.expectRevert(unauthorized);
        verifierManager.freezeJury(99, 3, new address[](0));
        vm.expectRevert(unauthorized);
        verifierManager.drawJury(id, NUMBER);
        vm.expectRevert(unauthorized);
        engagements.setJuryRandomness(anyone);
        vm.stopPrank();
    }

    function testAJuryIsAssignedOnce() public {
        uint256 id = _submit();
        _answerJury(id);
        _reject(id);
        uint256 open = _submit();
        _answerJury(open);
        uint256 appealId = _appeal(id);
        _answerAppealJury(appealId);

        vm.startPrank(address(randomness));
        vm.expectRevert(Engagements.JurorsAlreadyAssigned.selector);
        engagements.assignJury(open, NUMBER);
        vm.expectRevert(Engagements.JurorsAlreadyAssigned.selector);
        engagements.assignJury(APPEAL_SELECTION_BASE + appealId, NUMBER);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Jury not frozen"));
        engagements.assignJury(99, NUMBER); // nobody asked for it
        vm.stopPrank();
    }

    // ============ S11: the number survives ============

    function testAnyoneFinishesAFailedAssignmentWithTheSameNumber() public {
        uint256 id = _submit();
        uint256 start = vm.snapshotState();
        vrf.fulfill(1, NUMBER);
        address[] memory expected = _jurors(id);
        vm.revertToState(start);

        am.revokeRole(Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, address(randomness));
        vm.expectEmit(address(randomness));
        emit JuryRandomness.AssignmentFailed(1, id);
        vrf.fulfill(1, NUMBER);
        _expectNumber(1, JuryRandomness.Status.ANSWERED, NUMBER);
        assertEq(_jurors(id).length, 0);

        vm.expectRevert(
            abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, address(randomness))
        );
        randomness.finishAssignment(1);
        _expectNumber(1, JuryRandomness.Status.ANSWERED, NUMBER);

        am.grantRole(Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, address(randomness), 0);
        _later(1 hours);
        vm.prank(makeAddr("anyone"));
        randomness.finishAssignment(1);
        assertEq(_jurors(id), expected);
        assertEq(_deadline(id), vm.getBlockTimestamp() + WINDOW);
        vm.expectRevert(abi.encodeWithSelector(JuryRandomness.NothingToFinish.selector, 1));
        randomness.finishAssignment(1);
    }

    function testThereIsNothingToFinishBeforeTheAnswer() public {
        _submit();
        vm.expectRevert(abi.encodeWithSelector(JuryRandomness.NothingToFinish.selector, 1));
        randomness.finishAssignment(1);
        vm.expectRevert(abi.encodeWithSelector(JuryRandomness.NothingToFinish.selector, 2));
        randomness.finishAssignment(2);
    }

    /// @dev Wherever the gas runs out after the number is stored, the number stays and the jury can be finished
    function testTheNumberSurvivesACallbackThatRunsOutOfGas() public withOptimizer {
        uint256 id = _submit();
        uint256 enough = engagements.juryCallbackGas(10, 3);
        uint256 start = vm.snapshotState();
        for (uint256 gas_ = 50_000; gas_ < enough; gas_ += 7_919) {
            vm.revertToState(start);
            assertTrue(vrf.deliver(address(randomness), 1, NUMBER, gas_), "the callback itself never fails");
            (, JuryRandomness.Status status,, uint256 number) = randomness.requests(1);
            assertEq(number, NUMBER);
            if (status == JuryRandomness.Status.ANSWERED) {
                assertEq(_jurors(id).length, 0);
                randomness.finishAssignment(1);
            }
            assertEq(_jurors(id).length, 3);
            _expectStatus(1, JuryRandomness.Status.FINISHED);
        }
    }

    function testFinishingWithTooLittleGasChangesNothing() public withOptimizer {
        uint256 id = _submit();
        assertTrue(vrf.deliver(address(randomness), 1, NUMBER, 50_000));
        _expectStatus(1, JuryRandomness.Status.ANSWERED);
        for (uint256 gas_ = 30_000; gas_ < 250_000; gas_ += 20_011) {
            (bool ok,) = address(randomness).call{gas: gas_}(abi.encodeCall(randomness.finishAssignment, (1)));
            assertFalse(ok);
            _expectNumber(1, JuryRandomness.Status.ANSWERED, NUMBER);
            assertEq(_jurors(id).length, 0);
        }
        randomness.finishAssignment(1);
        assertEq(_jurors(id).length, 3);
    }

    // ============ S12 and S13: order, repeats, closed work ============

    function testAnswersAreMatchedByRequestWhateverTheirOrder() public {
        uint256 first = _submit();
        uint256 second = _submit();
        uint256 third = _submit();
        uint256 start = vm.snapshotState();
        vrf.fulfill(1, 11);
        vrf.fulfill(2, 22);
        vrf.fulfill(3, 33);
        address[] memory jury1 = _jurors(first);
        address[] memory jury2 = _jurors(second);
        address[] memory jury3 = _jurors(third);
        vm.revertToState(start);

        vrf.fulfill(3, 33);
        vrf.fulfill(1, 11);
        assertEq(_jurors(second).length, 0);
        vrf.fulfill(2, 22);
        assertEq(_jurors(first), jury1);
        assertEq(_jurors(second), jury2);
        assertEq(_jurors(third), jury3);
    }

    function testARepeatedAnswerChangesNothing() public {
        uint256 id = _submit();
        vrf.fulfill(1, NUMBER);
        address[] memory jury = _jurors(id);
        assertTrue(vrf.deliver(address(randomness), 1, 777, 2_000_000));
        _expectNumber(1, JuryRandomness.Status.FINISHED, NUMBER);
        assertEq(_jurors(id), jury);

        // Nor while the assignment is pending
        uint256 pending = _submit();
        _answerWithoutAssigning(2);
        assertTrue(vrf.deliver(address(randomness), 2, 777, 2_000_000));
        _expectNumber(2, JuryRandomness.Status.ANSWERED, NUMBER);
        assertEq(_jurors(pending).length, 0);

        // Nor an answer to something never requested
        assertTrue(vrf.deliver(address(randomness), 3, 777, 2_000_000));
        _expectNumber(3, JuryRandomness.Status.NONE, 0);
    }

    /// @dev A provider that repeats an id would overwrite the number of another jury
    function testARepeatedRequestIdIsRefused() public {
        uint256 id = _submit();
        _answerWithoutAssigning(1);
        vrf.setLastRequestId(0);
        uint256 price = _price();
        vm.prank(worker);
        vm.expectRevert(abi.encodeWithSelector(JuryRandomness.RequestIdUsed.selector, 1));
        engagements.submit{value: price}(actionId, "ipfs://work");
        _expectNumber(1, JuryRandomness.Status.ANSWERED, NUMBER);
        randomness.finishAssignment(1);
        assertEq(_jurors(id).length, 3);
    }

    function testAnAnswerForClosedWorkIsIgnored() public {
        uint256 id = _submit();
        uint256 deadline = _deadline(id);
        _later(WINDOW + 1);
        engagements.resolveExpired(id);
        uint256 appealId = _appeal(id);
        vrf.fulfill(1, NUMBER); // late, with the appeal already open
        assertEq(_jurors(id).length, 0);
        assertEq(_deadline(id), deadline);
        _expectStatus(1, JuryRandomness.Status.FINISHED);

        _later(7 days + 1);
        engagements.resolveExpiredAppeal(appealId);
        vrf.fulfill(2, NUMBER);
        assertEq(_appealJurors(appealId).length, 0);
        _expectStatus(2, JuryRandomness.Status.FINISHED);
        (address[] memory selected,) = verifierManager.getSelectedJurors(id);
        assertEq(selected.length, 0);

        // Work closed while its number waited to be finished
        uint256 waiting = _submit();
        _answerWithoutAssigning(3);
        _later(WINDOW + 1);
        engagements.resolveExpired(waiting);
        randomness.finishAssignment(3);
        assertEq(_jurors(waiting).length, 0);
        assertTrue(engagements.isFinal(id));
    }

    /// @dev Before the answer the work expires after its window; the time to vote starts with the jury
    function testTheTimeToVoteStartsWithTheJury() public {
        uint256 id = _submit();
        assertEq(_deadline(id), vm.getBlockTimestamp() + WINDOW);
        _later(WINDOW + 3 days); // late, but nobody closed it
        _answerJury(id);
        assertEq(_deadline(id), vm.getBlockTimestamp() + WINDOW);
        _reject(id);

        uint256 appealId = _appeal(id);
        (,,,,, uint64 deadline,,,,) = engagements.getAppeal(appealId);
        assertEq(deadline, 0);
        _later(10 days);
        _answerAppealJury(appealId);
        (,,,,, deadline,,,,) = engagements.getAppeal(appealId);
        assertEq(deadline, vm.getBlockTimestamp() + WINDOW);
    }

    // ============ S15: nothing arrives ============

    function testWithoutAnAnswerTheExitsStayAsTheyWere() public {
        uint256 id = _submit();
        vm.expectRevert(Engagements.VerificationDeadlineNotReached.selector);
        engagements.resolveExpired(id);
        _later(WINDOW + 1);
        engagements.resolveExpired(id);
        assertFalse(engagements.isFinal(id));

        uint256 appealId = _appeal(id);
        _later(7 days);
        vm.expectRevert(Engagements.AppealPanelNotDrawn.selector);
        engagements.resolveExpiredAppeal(appealId);
        _later(1);
        engagements.resolveExpiredAppeal(appealId);
        assertTrue(engagements.isFinal(id));
        engagements.finalizeVerification(id);
        assertTrue(engagements.verificationFinalized(id), "a jury that never sat rejected nothing");
    }

    // ============ S16: another provider ============

    function testPendingRequestsFinishInTheProviderTheyUsed() public {
        uint256 old = _submit();
        uint256 unanswered = _submit();
        JuryRandomness replaced = randomness;
        JuryRandomness next = _newRandomness(am, engagements);
        vm.expectEmit(address(engagements));
        emit Engagements.JuryRandomnessSet(address(replaced), address(next));
        engagements.setJuryRandomness(address(next));

        uint256 fresh = _submit();
        (address consumer,,,) = replaced.requests(3);
        assertEq(consumer, address(0));
        vrf.fulfill(3, NUMBER);
        vrf.fulfill(1, NUMBER);
        assertEq(_jurors(fresh).length, 3);
        assertEq(_jurors(old).length, 3);

        // Without its role the replaced provider can no longer assign
        am.revokeRole(Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, address(replaced));
        vrf.fulfill(2, NUMBER);
        assertEq(_jurors(unanswered).length, 0);
        _expectNumber(2, JuryRandomness.Status.ANSWERED, NUMBER);
    }

    /// @dev A jury is frozen in one VerifierManager: replacing it delays the jury, it never draws another one
    function testReplacingTheVerifierManagerOnlyDelaysAPendingJury() public {
        uint256 id = _submit();
        uint256 start = vm.snapshotState();
        vrf.fulfill(1, NUMBER);
        address[] memory expected = _jurors(id);
        vm.revertToState(start);

        VerifierManager next =
            new VerifierManager(address(am), address(election), address(params), COMMUNITY_ID);
        _wireVerifierManager(am, address(next), address(engagements));
        engagements.updateContracts(address(next), address(0));
        vrf.fulfill(1, NUMBER);
        _expectNumber(1, JuryRandomness.Status.ANSWERED, NUMBER);

        engagements.updateContracts(address(verifierManager), address(0));
        randomness.finishAssignment(1);
        assertEq(_jurors(id), expected);
    }

    function testWithoutAProviderThereAreNoSubmissions() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        engagements.setJuryRandomness(address(0));

        Engagements unwired = new Engagements(
            address(am), address(actions), address(verifierManager), address(am), address(am), COMMUNITY_ID
        );
        vm.expectRevert(Engagements.JuryRandomnessUnavailable.selector);
        unwired.submit(actionId, "ipfs://work");
        vm.expectRevert(Engagements.JuryRandomnessUnavailable.selector);
        unwired.juryPrice(actionId, 1);
    }

    // ============ S17: the block hash draw is gone ============

    function testTheBlockHashDrawIsGone() public {
        uint256 id = _submit();
        vm.roll(vm.getBlockNumber() + 10);
        bytes[6] memory calls = [
            abi.encodeWithSignature("selectJurors(uint256)", id),
            abi.encodeWithSignature("selectAppealJurors(uint256)", id),
            abi.encodeWithSignature("jurySeedBlock(uint256)", id),
            abi.encodeWithSignature("JUROR_SEED_DELAY()"),
            abi.encodeWithSignature("BLOCKHASH_WINDOW()"),
            abi.encodeWithSignature("selectJurors(uint256,uint256,uint256,bool,address)", 9, 3, 1, false, worker)
        ];
        for (uint256 i; i < calls.length; ++i) {
            (bool ok,) = (i == 5 ? address(verifierManager) : address(engagements)).call(calls[i]);
            assertFalse(ok);
        }
    }

    // ============ Helpers ============

    /// @dev The number arrives while the provider cannot assign juries
    function _answerWithoutAssigning(uint256 requestId) internal {
        am.revokeRole(Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, address(randomness));
        vrf.fulfill(requestId, NUMBER);
        am.grantRole(Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, address(randomness), 0);
        _expectNumber(requestId, JuryRandomness.Status.ANSWERED, NUMBER);
    }

    function _verifier(uint256 i) internal pure returns (address) {
        return address(uint160(0x70000 + i));
    }

    /// @dev Different powers, so that weights matter
    function _setRoster(uint256 size) internal {
        address[] memory verifiers = new address[](size);
        uint256[] memory powers = new uint256[](size);
        for (uint256 i; i < size; ++i) {
            verifiers[i] = _verifier(i);
            powers[i] = 100 * (i + 1);
        }
        election.setVerifierSet(verifiers, powers, "reason");
    }

    function _change(uint256 which, address[] memory jury) internal {
        if (which == 0) election.addVerifier(makeAddr("new verifier"), 5000, "reason");
        if (which == 1) election.removeVerifier(jury[0], "reason");
        if (which == 2) election.adjustVerifierPower(jury[1], 1, "reason");
        if (which == 3) election.banVerifiers(jury, "reason");
        if (which == 4) election.setVerifierSet(_one(makeAddr("only one")), _one(uint256(1)), "reason");
        if (which == 5) params.setBool(COMMUNITY_ID, verifierManager.USE_VPT_WEIGHTING(), false);
        if (which == 6) params.setUint256(COMMUNITY_ID, verifierManager.MAX_WEIGHT_PER_VERIFIER(), 1);
        if (which == 7) _updateAction(1, 1, 1 hours);
        if (which == 8) actions.deactivate(actionId);
    }

    function _answerBoth(uint256 id, uint256 appealId)
        internal
        returns (address[] memory jury, address[] memory appealJury)
    {
        _later(1 hours);
        _answerJury(id, NUMBER);
        _answerJury(APPEAL_SELECTION_BASE + appealId, NUMBER);
        (jury, appealJury) = (_jurors(id), _appealJurors(appealId));
        assertEq(jury.length, 3);
        assertEq(appealJury.length, 3);
    }

    function _price() internal view returns (uint256) {
        return randomness.price(engagements.juryCallbackGas(verifierManager.getEligibleVerifierCount(), 3));
    }

    function _listOf(uint256 selectionId) internal view returns (address list) {
        (list,,,) = verifierManager.frozenJuries(selectionId);
    }

    function _assertValidJury(address[] memory jury) internal view {
        for (uint256 i; i < jury.length; ++i) {
            assertTrue(jury[i] != worker, "the participant");
            assertTrue(verifierManager.hasVerifierPower(jury[i]), "not a verifier");
            for (uint256 j; j < i; ++j) assertTrue(jury[i] != jury[j], "repeated");
        }
    }

    function _contains(address[] memory list, address who) internal pure returns (bool) {
        for (uint256 i; i < list.length; ++i) if (list[i] == who) return true;
        return false;
    }

    function _expectStatus(uint256 requestId, JuryRandomness.Status expected) internal view {
        (, JuryRandomness.Status status,,) = randomness.requests(requestId);
        assertEq(uint8(status), uint8(expected));
    }

    function _expectNumber(uint256 requestId, JuryRandomness.Status expected, uint256 expectedNumber) internal view {
        (,,, uint256 number) = randomness.requests(requestId);
        assertEq(number, expectedNumber);
        _expectStatus(requestId, expected);
    }

    function _one(address a) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = a;
    }

    function _one(uint256 a) internal pure returns (uint256[] memory list) {
        list = new uint256[](1);
        list[0] = a;
    }
}
