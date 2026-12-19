// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StoreFixture} from "test/utils/StoreFixture.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract CommerceDisputesGuardsTest is StoreFixture {
    uint256 internal constant UNKNOWN = 99;

    function _openDispute() internal returns (uint256 disputeId) {
        uint256 orderId = _buy(_service());
        _deliver(orderId);
        _toJury(store, buyer, orderId);
        disputeId = _disputeOf(store, orderId);
    }

    function _notFound() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(CommerceDisputes.DisputeNotFound.selector, UNKNOWN);
    }

    function testConstructorRejectsAMissingManagerOrParamController() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CommerceDisputes(address(0), COMMUNITY_ID, address(permissions), address(params));

        vm.expectRevert(Errors.ZeroAddress.selector);
        new CommerceDisputes(address(am), COMMUNITY_ID, address(permissions), address(0));
    }

    // ---------------------------------------------------------------- arbitration funds

    function testWithdrawNativeNeedsARecipient() public {
        disputes.fundArbitration{value: 1 ether}();

        vm.expectRevert(Errors.ZeroAddress.selector);
        disputes.withdrawNative(address(0), 1 ether);
    }

    function testWithdrawNativeCannotExceedTheBalance() public {
        disputes.fundArbitration{value: 1 ether}();

        vm.expectRevert(
            abi.encodeWithSelector(CommerceDisputes.InsufficientArbitrationFunds.selector, 1 ether + 1, 1 ether)
        );
        disputes.withdrawNative(random, 1 ether + 1);
    }

    function testWithdrawNativeFailsWhenTheRecipientRefusesTheMoney() public {
        disputes.fundArbitration{value: 1 ether}();

        // the mock arbitrator has no receive function
        vm.expectRevert(CommerceDisputes.RefundFailed.selector);
        disputes.withdrawNative(address(arbitrator), 1 ether);
        assertEq(address(disputes).balance, 1 ether);
    }

    // ---------------------------------------------------------------- missing wiring

    function testNobodyCanClaimBeforeAStoreIsSet() public {
        uint256 orderId = _buy(_service());
        _deliver(orderId);
        disputes.setDisputeReceiver(address(0));

        vm.prank(buyer);
        vm.expectRevert(CommerceDisputes.NoReceiver.selector);
        disputes.claimOrder(orderId, PRICE, "ipfs://e");
    }

    function testThereIsNoArbitrationCostWithoutAnArbitrator() public {
        disputes.setArbitrator(address(0), "");

        vm.expectRevert(CommerceDisputes.NoArbitrator.selector);
        disputes.arbitrationCost();
    }

    // ---------------------------------------------------------------- disputes

    function testUnknownDisputesAreRejected() public {
        vm.expectRevert(_notFound());
        disputes.finalizeDispute(UNKNOWN, CommerceDisputes.DisputeOutcome.REFUSED);

        vm.expectRevert(_notFound());
        disputes.submitEvidence(UNKNOWN, "ipfs://e");

        vm.expectRevert(_notFound());
        disputes.submitCommunityEvidence(UNKNOWN, "ipfs://e");

        vm.expectRevert(_notFound());
        disputes.cancelDispute(UNKNOWN);
    }

    function testGovernanceCannotFinalizeWithoutAnOutcome() public {
        uint256 disputeId = _openDispute();
        vm.warp(block.timestamp + disputes.ARBITRATION_TIMEOUT());

        vm.expectRevert(CommerceDisputes.InvalidOutcome.selector);
        disputes.finalizeDispute(disputeId, CommerceDisputes.DisputeOutcome.NONE);
    }

    function testCommunityCannotAddEvidenceToAResolvedDispute() public {
        uint256 disputeId = _openDispute();
        _rule(disputes, arbitrator, disputeId, 1);

        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.DisputeNotOpen.selector, disputeId));
        disputes.submitCommunityEvidence(disputeId, "ipfs://late");
    }
}
