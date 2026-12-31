// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {IDisputeReceiver} from "contracts/modules/interfaces/IDisputeReceiver.sol";
import {IArbitratorV2} from "contracts/modules/interfaces/IArbitratorV2.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";

contract RecordingReceiver is IDisputeReceiver {
    address public immutable buyer;
    address public immutable seller;
    mapping(uint256 => uint256) public refundOf;
    mapping(uint256 => uint256) public resolvedCount;

    constructor(address _buyer, address _seller) {
        buyer = _buyer;
        seller = _seller;
    }

    function holdOrder(uint256) external view returns (address, address, uint256) {
        return (buyer, seller, 100e18);
    }

    function onDisputeResolved(uint256 orderId, uint256 refundAmount) external {
        refundOf[orderId] = refundAmount;
        resolvedCount[orderId]++;
    }
}

/// @dev Responder that tries to re-enter the dispute contract when it receives the fee refund
contract ReentrantResponder {
    CommerceDisputes public target;

    function set(CommerceDisputes t) external {
        target = t;
    }

    function send(uint256 orderId) external payable {
        target.sendClaimToJury{value: msg.value}(orderId, "", 0);
    }

    receive() external payable {
        target.withdrawNative(address(this), 1);
    }
}

contract CommerceDisputesArbitrationTest is StorefrontFixture {
    AccessManager am;
    CommerceDisputes disputes;
    RecordingReceiver receiver;
    MockArbitrator arb;

    address caller = address(0xCA11);
    address random = address(0xBAD);
    address payable buyer = payable(address(0xB0B));
    address seller = address(0x5E11);
    uint64 constant COMMUNITY_ANSWERER = 99;

    event DisputeRequest(
        IArbitratorV2 indexed _arbitrator,
        uint256 indexed _arbitratorDisputeID,
        uint256 _externalDisputeID,
        uint256 _templateId,
        string _templateUri
    );
    event Ruling(IArbitratorV2 indexed _arbitrator, uint256 indexed _disputeID, uint256 _ruling);
    event Evidence(IArbitratorV2 indexed _arbitrator, uint256 indexed _evidenceGroupID, address indexed _party, string _evidence);

    bytes constant EXTRA = abi.encodePacked(uint96(1), uint256(3));

    function setUp() public {
        am = new AccessManager(address(this));
        disputes = _newDisputes(address(am), 1);
        receiver = new RecordingReceiver(buyer, seller);
        arb = new MockArbitrator();

        bytes4[] memory sel = new bytes4[](1);
        sel[0] = disputes.sendClaimToJury.selector;
        am.setTargetFunctionRole(address(disputes), sel, COMMUNITY_ANSWERER);
        am.grantRole(COMMUNITY_ANSWERER, caller, 0);

        disputes.setDisputeReceiver(address(receiver));
        disputes.setArbitrator(address(arb), EXTRA);
        vm.deal(caller, 100 ether);
    }

    function _claim(uint256 orderId) internal {
        vm.prank(buyer);
        disputes.claimOrder(orderId, 100e18, "ipfs://initial");
    }

    function _send(uint256 orderId, uint256 value, string memory response) internal returns (uint256) {
        vm.prank(caller);
        disputes.sendClaimToJury{value: value}(orderId, response, 0);
        return disputes.getClaim(orderId).disputeId;
    }

    function _open(uint256 orderId, uint256 value) internal returns (uint256) {
        _claim(orderId);
        return _send(orderId, value, "");
    }

    // ---- S3: governance-set hook, standard interfaces

    function testOnlyGovernanceSetsArbitrator() public {
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        disputes.setArbitrator(address(arb), EXTRA);
    }

    function testZeroArbitratorDisablesHook() public {
        disputes.setArbitrator(address(0), "");
        vm.prank(buyer);
        vm.expectRevert(CommerceDisputes.NoArbitrator.selector);
        disputes.claimOrder(1, 100e18, "x");
    }

    function testOpenDisputeCreatesArbitratorDisputeAndEmitsStandardEvents() public {
        disputes.setDisputeTemplate(7, "ipfs://template");
        _claim(10);
        vm.expectEmit(true, true, false, true, address(disputes));
        emit DisputeRequest(IArbitratorV2(address(arb)), 1, 1, 7, "ipfs://template");
        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(IArbitratorV2(address(arb)), 1, buyer, "ipfs://initial");
        uint256 id = _send(10, 0, "");

        assertEq(id, 1);
        CommerceDisputes.DisputeRecord memory d = disputes.getDispute(id);
        assertEq(d.arbitrator, address(arb));
        assertEq(d.arbitratorDisputeId, 1);
        assertEq(arb.lastChoices(), 2);
        assertEq(arb.lastExtraData(), EXTRA);
        assertEq(arb.arbitrableOf(1), address(disputes));
    }

    function testOnlyTheCommunityAnswererOpensADispute() public {
        _claim(1);
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        disputes.sendClaimToJury(1, "x", 0);
    }

    // ---- S5/S6: rulings

    function _ruleAndRead(uint256 relatedId, uint256 ruling) internal returns (uint8) {
        uint256 id = _open(relatedId, 0);
        arb.giveRuling(arb.nextId() - 1, ruling);
        return uint8(disputes.getDispute(id).outcome);
    }

    function testRulingMapping() public {
        assertEq(_ruleAndRead(1, 1), 1); // buyer
        assertEq(_ruleAndRead(2, 2), 2); // community
        assertEq(_ruleAndRead(3, 0), 3); // refused -> policy
        assertEq(_ruleAndRead(4, 99), 3); // out of range never bricks the relay
    }

    function testRuleEmitsStandardRulingEvent() public {
        _open(1, 0);
        vm.expectEmit(true, true, false, true, address(disputes));
        emit Ruling(IArbitratorV2(address(arb)), 1, 2);
        arb.giveRuling(1, 2);
    }

    function testOnlyTheArbitratorOfThatDisputeRules() public {
        _open(1, 0);
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.NotArbitrator.selector, random));
        disputes.rule(1, 1);

        // new arbitrator cannot rule old disputes, the old one still can
        MockArbitrator arb2 = new MockArbitrator();
        disputes.setArbitrator(address(arb2), EXTRA);
        vm.prank(address(arb2));
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotFound.selector, 1));
        disputes.rule(1, 1);
        arb.giveRuling(1, 1);
        assertEq(receiver.refundOf(1), 100e18);
    }

    function testRuleOfUnknownIdRevertsDisputeNotFound() public {
        _open(1, 0);
        vm.prank(address(arb));
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotFound.selector, 99));
        disputes.rule(99, 1);
    }

    function testRulingAppliedAtMostOnce() public {
        uint256 id = _open(1, 0);
        arb.giveRuling(1, 1);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotOpen.selector, id));
        arb.giveRuling(1, 2);
        assertEq(receiver.resolvedCount(1), 1);
    }

    // ---- S7: native fees

    function testSenderPaysAndExcessIsRefunded() public {
        arb.setCost(1 ether);
        uint256 before = caller.balance;
        _open(1, 3 ether);
        assertEq(address(arb).balance, 1 ether);
        assertEq(caller.balance, before - 1 ether);
        assertEq(address(disputes).balance, 0);
    }

    function testCommunityFundedFeeComesFromBalance() public {
        arb.setCost(1 ether);
        disputes.fundArbitration{value: 5 ether}();
        _open(1, 0);
        assertEq(address(arb).balance, 1 ether);
        assertEq(address(disputes).balance, 4 ether);
    }

    function testSplitFeeShortfallFromBalance() public {
        arb.setCost(1 ether);
        (bool ok,) = address(disputes).call{value: 1 ether}(""); // receive()
        assertTrue(ok);
        _open(1, 0.4 ether);
        assertEq(address(arb).balance, 1 ether);
        assertEq(address(disputes).balance, 0.4 ether);
    }

    function testInsufficientFundsReverts() public {
        arb.setCost(1 ether);
        _claim(1);
        vm.prank(caller);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InsufficientArbitrationFunds.selector, 1 ether, 0.5 ether));
        disputes.sendClaimToJury{value: 0.5 ether}(1, "", 0);
    }

    function testWithdrawNativeIsRestricted() public {
        disputes.fundArbitration{value: 1 ether}();
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        disputes.withdrawNative(random, 1 ether);
        disputes.withdrawNative(address(0x77), 1 ether);
        assertEq(address(0x77).balance, 1 ether);
    }

    function testReentrantRefundRecipientCannotDrainOrBreakState() public {
        ReentrantResponder evil = new ReentrantResponder();
        evil.set(disputes);
        am.grantRole(COMMUNITY_ANSWERER, address(evil), 0);
        arb.setCost(1 ether);
        disputes.fundArbitration{value: 2 ether}();
        _claim(1);
        vm.expectRevert(CommerceDisputes.RefundFailed.selector); // re-entry blocked -> whole send reverts
        evil.send{value: 2 ether}(1);
        assertEq(disputes.nextDisputeId(), 1);
        assertEq(address(disputes).balance, 2 ether);
    }

    function testRespondersEvidenceIsPublishedUnderTheirAddress() public {
        _claim(1);
        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(IArbitratorV2(address(arb)), 1, caller, "ipfs://response");
        _send(1, 0, "ipfs://response");
    }

    // ---- S8: evidence

    function testEvidenceByPartiesAndGovernance() public {
        uint256 id = _open(1, 0);
        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(IArbitratorV2(address(arb)), id, buyer, "ipfs://b");
        vm.prank(buyer);
        disputes.submitEvidence(id, "ipfs://b");
        vm.prank(seller);
        disputes.submitEvidence(id, "ipfs://s");

        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.NotParty.selector, random));
        disputes.submitEvidence(id, "x");

        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(IArbitratorV2(address(arb)), id, address(this), "ipfs://c");
        disputes.submitCommunityEvidence(id, "ipfs://c");

        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        disputes.submitCommunityEvidence(id, "x");
    }

    function testEvidenceClosedAfterResolution() public {
        uint256 id = _open(1, 0);
        arb.giveRuling(1, 1);
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotOpen.selector, id));
        disputes.submitEvidence(id, "late");
    }

    // ---- S9: governance escape hatch

    function testFinalizeOnlyAfterArbitrationTimeout() public {
        uint256 id = _open(1, 0);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.ArbitrationInProgress.selector, id));
        disputes.finalizeDispute(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);

        uint256 opened = vm.getBlockTimestamp();
        vm.warp(opened + 90 days - 1);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.ArbitrationInProgress.selector, id));
        disputes.finalizeDispute(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        vm.warp(opened + 90 days);
        disputes.finalizeDispute(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
        assertEq(receiver.refundOf(1), 100e18);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotOpen.selector, id));
        disputes.finalizeDispute(id, CommerceDisputes.DisputeOutcome.REFUND_BUYER);
    }

    function testCancelReopensTheClaimAndLocksLateRuling() public {
        uint256 id = _open(1, 0);
        disputes.cancelDispute(id);
        assertEq(uint8(disputes.getClaim(1).status), uint8(CommerceDisputes.ClaimStatus.OPEN));
        assertEq(receiver.resolvedCount(1), 0);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotOpen.selector, id));
        arb.giveRuling(1, 1);
    }

    // ---- S1: jury is gone

    function testJuryApiIsGone() public {
        string[5] memory sigs = [
            "requestJury(uint256)",
            "drawJury(uint256)",
            "castVote(uint256,uint8)",
            "setJuryConfig(address,uint8,uint64)",
            "verifierManager()"
        ];
        for (uint256 i = 0; i < sigs.length; i++) {
            (bool ok,) = address(disputes).call(abi.encodeWithSelector(bytes4(keccak256(bytes(sigs[i]))), uint256(1), uint256(1)));
            assertFalse(ok, sigs[i]);
        }
    }
}
