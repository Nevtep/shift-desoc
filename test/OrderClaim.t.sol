// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {IArbitratorV2} from "contracts/modules/interfaces/IArbitratorV2.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {MockStoreAddon} from "test/mocks/MockStoreAddon.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {AdminRegistryStub} from "test/Store.t.sol";

/// @notice Order claim before the external jury (S31-S34)
contract OrderClaimTest is StoreFixture {
    bytes32 internal constant SUPPORT_ROLE = bytes32("role:support");
    bytes32 internal constant CLAIM_WINDOW = keccak256("STORE_CLAIM_WINDOW");
    bytes32 internal constant ANSWER_PERIOD = keccak256("STORE_CLAIM_ANSWER_PERIOD");
    uint256 internal constant FEE = 1 ether;
    uint256 internal constant CLAIM = 60e6;
    uint256 internal constant OFFER = 20e6;

    address internal support = address(0x50BB);
    uint256 internal supportToken;
    uint256 internal offerId;

    event Evidence(
        IArbitratorV2 indexed _arbitrator, uint256 indexed _evidenceGroupID, address indexed _party, string _evidence
    );

    function setUp() public override {
        super.setUp();
        bytes4[] memory answers = new bytes4[](3);
        answers[0] = disputes.acceptClaim.selector;
        answers[1] = disputes.offerClaim.selector;
        answers[2] = disputes.sendClaimToJury.selector;
        permissions.setRequirements(address(disputes), answers, ISBTPermissions.RequirementKind.POSITION, SUPPORT_ROLE);
        supportToken = sbt.mintPosition(support, SUPPORT_ROLE, 1, "");
        arbitrator.setCost(FEE);
        vm.deal(buyer, 10 ether);
        vm.deal(support, 10 ether);
        offerId = _counted(5);
    }

    // ============ Helpers ============

    function _delivered() internal returns (uint256 orderId) {
        orderId = _buy(offerId);
        _deliver(orderId);
    }

    function _claim(uint256 orderId, uint256 amount) internal {
        vm.prank(buyer);
        disputes.claimOrder(orderId, amount, "ipfs://claim");
    }

    function _claimed() internal returns (uint256 orderId) {
        orderId = _delivered();
        _claim(orderId, CLAIM);
    }

    function _offered() internal returns (uint256 orderId) {
        orderId = _claimed();
        vm.prank(support);
        disputes.offerClaim(orderId, OFFER, supportToken);
    }

    function _communityToJury() internal returns (uint256 orderId) {
        orderId = _claimed();
        disputes.fundArbitration{value: FEE}();
        vm.prank(support);
        disputes.sendClaimToJury(orderId, "ipfs://community", supportToken);
    }

    function _buyerToJury() internal returns (uint256 orderId) {
        orderId = _offered();
        vm.prank(buyer);
        disputes.rejectClaimOffer{value: FEE}(orderId, "ipfs://rebuttal");
    }

    function _giveRuling(uint256 orderId, uint256 ruling) internal {
        _rule(disputes, arbitrator, disputes.getClaim(orderId).disputeId, ruling);
    }

    function _later(uint256 secondsForward) internal {
        vm.warp(vm.getBlockTimestamp() + secondsForward);
    }

    /// @dev Buyer got `refunded` back, the community the rest, and the order holds no escrow
    function _assertPaid(uint256 orderId, uint256 refunded, Marketplace.OrderStatus status) internal view {
        assertEq(uint8(_status(orderId)), uint8(status));
        assertEq(usdc.balanceOf(buyer), 1_000_000e6 - PRICE + refunded);
        assertEq(router.treasuryAccrual(address(usdc)), PRICE - refunded);
        assertEq(usdc.balanceOf(address(store)), 0);
    }

    function _expectStatus(Marketplace.OrderStatus current, Marketplace.OrderStatus required) internal {
        vm.expectRevert(abi.encodeWithSelector(Marketplace.InvalidStatus.selector, current, required));
    }

    function _housingOffer() internal returns (HousingManager housing, uint256 id) {
        housing = new HousingManager(address(am), COMMUNITY_ID);
        housing.setCommunityTreasury(SAFE_TREASURY);
        bytes4[] memory sel = new bytes4[](2);
        sel[0] = housing.consume.selector;
        sel[1] = housing.onOrderSettled.selector;
        am.setTargetFunctionRole(address(housing), sel, Roles.HOUSING_MARKETPLACE_CALLER_ROLE);
        am.grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, address(store), 0);
        uint256 unitId = housing.createUnit("ipfs://unit", PRICE, 2, 0);
        catalog.setStockProvider(address(housing), true);
        id = catalog.createOffer(_params(IStoreCatalog.StockType.PROVIDER, address(housing), unitId, 0), 0);
    }

    function _book(uint256 id, uint64 checkIn, uint64 nights) internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = store.purchase(id, abi.encode(checkIn, checkIn + nights * 1 days), PRICE * nights);
    }

    function _housingOrder(uint64 checkIn) internal returns (HousingManager housing, uint256 orderId) {
        uint256 id;
        (housing, id) = _housingOffer();
        orderId = _book(id, checkIn, 1);
    }

    // ============ S31: every order can be claimed within its window ============

    function testDeliveredOrderCanBeClaimedForThreeDaysThenTheCommunityCollects() public {
        uint256 orderId = _delivered();
        uint256 other = _delivered();
        _later(3 days);
        assertTrue(store.canClaim(orderId));
        assertFalse(store.canSettle(orderId));
        _claim(orderId, CLAIM);

        _later(1);
        assertFalse(store.canClaim(other));
        vm.prank(buyer);
        vm.expectRevert(Marketplace.ClaimWindowClosed.selector);
        disputes.claimOrder(other, CLAIM, "ipfs://late");
        store.settleOrder(other);
        assertEq(router.treasuryAccrual(address(usdc)), PRICE);
    }

    function testServiceOrderCanBeClaimed() public {
        uint256 orderId = _buy(_service());
        _deliver(orderId);
        _claim(orderId, CLAIM);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.DISPUTED));
        assertEq(disputes.getClaim(orderId).amount, CLAIM);
    }

    function testUndeliveredOrderCannotBeClaimed() public {
        uint256 orderId = _buy(offerId);
        vm.prank(buyer);
        _expectStatus(Marketplace.OrderStatus.ESCROWED, Marketplace.OrderStatus.FULFILLED);
        disputes.claimOrder(orderId, CLAIM, "ipfs://claim");
    }

    function testHousingClaimOpensOnTheStartDateWithoutCheckIn() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        (, uint256 orderId) = _housingOrder(checkIn);
        vm.warp(checkIn - 1);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.ClaimWindowClosed.selector);
        disputes.claimOrder(orderId, CLAIM, "ipfs://early");

        vm.warp(checkIn);
        _claim(orderId, CLAIM);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.DISPUTED));
    }

    function testHousingClaimStaysOpenUntilTheWindowAfterTheEndWithoutCheckOut() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        (, uint256 orderId) = _housingOrder(checkIn);
        vm.warp(checkIn + 1 days + 3 days);
        assertTrue(store.canClaim(orderId));
        vm.expectRevert(Marketplace.ClaimWindowActive.selector);
        store.settleOrder(orderId);

        _later(1);
        assertFalse(store.canClaim(orderId));
        store.settleOrder(orderId);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.SETTLED));
        assertEq(router.treasuryAccrual(address(usdc)), PRICE);
    }

    function testHousingCheckOutDoesNotStartAShorterWindow() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        (HousingManager housing, uint256 orderId) = _housingOrder(checkIn);
        vm.warp(checkIn);
        vm.startPrank(buyer);
        housing.checkIn(1);
        housing.checkOut(1);
        vm.stopPrank();
        vm.warp(checkIn + 1 days + 3 days);
        vm.expectRevert(Marketplace.ClaimWindowActive.selector);
        store.settleOrder(orderId);
        _claim(orderId, CLAIM);
    }

    function testHousingFullRefundFreesTheDates() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        (HousingManager housing, uint256 orderId) = _housingOrder(checkIn);
        vm.warp(checkIn);
        _claim(orderId, PRICE);
        vm.prank(support);
        disputes.acceptClaim(orderId, supportToken);
        assertTrue(housing.isAvailable(1, checkIn, checkIn + 1 days));
    }

    function testHousingBookingWithPastDatesStillGetsAWholeWindow() public {
        vm.warp(100 days);
        (, uint256 orderId) = _housingOrder(uint64(block.timestamp - 30 days));
        _later(3 days);
        assertTrue(store.canClaim(orderId));
        assertFalse(store.canSettle(orderId));
    }

    function testProviderPolicyRefundStaysWithinThreeDaysOfDelivery() public {
        (, uint256 id) = _housingOffer();
        catalog.setRefundPolicy(id, 10_000);
        uint64 checkIn = uint64(block.timestamp + 30 days);
        uint256 orderId = _book(id, checkIn, 2);
        _deliver(orderId);

        vm.warp(checkIn + 3 days);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.ClaimWindowClosed.selector);
        store.claimPolicyRefund(orderId);
    }

    // S35: marking the departure late never reopens the refund of a stay
    function testALateDepartureMarkDoesNotReopenThePolicyRefund() public {
        (, uint256 id) = _housingOffer();
        catalog.setRefundPolicy(id, 10_000);
        uint64 checkIn = uint64(block.timestamp + 10 days);
        uint256 orderId = _book(id, checkIn, 1);
        vm.warp(store.getOrder(orderId).endsAt + 3 days + 1);
        _deliver(orderId);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.ClaimWindowClosed.selector);
        store.claimPolicyRefund(orderId);
        assertTrue(store.canSettle(orderId));
    }

    // S35: a stay nobody marked counts as done on the reserved date, with the same rights
    function testAnUnmarkedStayKeepsThePolicyRefundFromTheReservedDeparture() public {
        params.setUint256(COMMUNITY_ID, CLAIM_WINDOW, 1 days);
        (, uint256 id) = _housingOffer();
        catalog.setRefundPolicy(id, 10_000);
        uint64 checkIn = uint64(block.timestamp + 10 days);
        uint256 orderId = _book(id, checkIn, 1);
        uint256 endsAt = store.getOrder(orderId).endsAt;

        vm.warp(endsAt - 1);
        vm.prank(buyer);
        vm.expectRevert();
        store.claimPolicyRefund(orderId);

        vm.warp(endsAt + 2 days);
        assertFalse(store.canSettle(orderId));
        vm.prank(buyer);
        store.claimPolicyRefund(orderId);
        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.REFUNDED));
        assertEq(usdc.balanceOf(address(store)), 0);
    }

    function testPolicyRefundKeepsItsThreeDaysUnderAShorterClaimWindow() public {
        params.setUint256(COMMUNITY_ID, CLAIM_WINDOW, 1 days);
        catalog.setRefundPolicy(offerId, 4000);
        uint256 orderId = _delivered();
        _later(3 days);
        assertFalse(store.canClaim(orderId));
        assertFalse(store.canSettle(orderId));
        vm.expectRevert(Marketplace.ClaimWindowActive.selector);
        store.settleOrder(orderId);

        vm.prank(buyer);
        store.claimPolicyRefund(orderId);
        _assertPaid(orderId, (PRICE * 4000) / 10_000, Marketplace.OrderStatus.CANCELLED);
    }

    function testPolicyRefundDoesNotFollowALongerClaimWindow() public {
        params.setUint256(COMMUNITY_ID, CLAIM_WINDOW, 5 days);
        catalog.setRefundPolicy(offerId, 4000);
        uint256 orderId = _delivered();
        _later(3 days + 1);
        vm.prank(buyer);
        vm.expectRevert(Marketplace.ClaimWindowClosed.selector);
        store.claimPolicyRefund(orderId);
        assertTrue(store.canClaim(orderId));
    }

    function testProviderClaimWindowToTheSecond() public {
        uint64 checkIn = uint64(block.timestamp + 10 days);
        (, uint256 id) = _housingOffer();
        uint256 first = _book(id, checkIn, 2);
        vm.warp(checkIn - 1);
        assertFalse(store.canClaim(first));
        vm.warp(checkIn);
        assertTrue(store.canClaim(first));

        vm.warp(checkIn + 2 days + 3 days);
        assertTrue(store.canClaim(first));
        vm.expectRevert(Marketplace.ClaimWindowActive.selector);
        store.settleOrder(first);

        _later(1);
        assertFalse(store.canClaim(first));
        store.settleOrder(first);
        assertEq(usdc.balanceOf(address(store)), 0);
    }

    // ============ S32: the community answers ============

    function testOnlyTheBuyerClaims() public {
        uint256 orderId = _delivered();
        vm.prank(random);
        vm.expectRevert(Marketplace.OnlyBuyer.selector);
        disputes.claimOrder(orderId, CLAIM, "ipfs://claim");
    }

    function testAnswerNeedsTheChosenPositionOrTheAuthority() public {
        uint256 orderId = _claimed();
        uint256 other = _claimed();
        vm.startPrank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        disputes.acceptClaim(orderId, supportToken);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        disputes.offerClaim(orderId, OFFER, 0);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        disputes.sendClaimToJury(orderId, "ipfs://x", 0);
        vm.stopPrank();

        vm.prank(support);
        disputes.offerClaim(orderId, OFFER, supportToken);
        disputes.acceptClaim(other, 0); // the AccessManager admin is never locked out
    }

    function testBuyerCannotAnswerTheirOwnClaim() public {
        uint256 orderId = _claimed();
        uint256 ownToken = sbt.mintPosition(buyer, SUPPORT_ROLE, 1, "");
        vm.prank(buyer);
        vm.expectRevert(CommerceDisputes.OwnClaim.selector);
        disputes.acceptClaim(orderId, ownToken);
    }

    function testAcceptedPartialClaimPaysTheBuyerAndKeepsTheUnitSold() public {
        uint256 orderId = _claimed();
        vm.prank(support);
        disputes.acceptClaim(orderId, supportToken);
        _assertPaid(orderId, CLAIM, Marketplace.OrderStatus.CANCELLED);
        assertEq(_stock(offerId), 4);
        assertEq(store.getOrder(orderId).refundedBps, 6000);
    }

    function testAcceptedFullClaimRestoresStock() public {
        uint256 orderId = _delivered();
        _claim(orderId, PRICE);
        vm.prank(support);
        disputes.acceptClaim(orderId, supportToken);
        _assertPaid(orderId, PRICE, Marketplace.OrderStatus.REFUNDED);
        assertEq(_stock(offerId), 5);
    }

    function testOfferMustBeAboveZeroAndBelowTheClaim() public {
        uint256 orderId = _claimed();
        vm.startPrank(support);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InvalidAmount.selector, 0, CLAIM));
        disputes.offerClaim(orderId, 0, supportToken);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InvalidAmount.selector, CLAIM, CLAIM));
        disputes.offerClaim(orderId, CLAIM, supportToken);
        vm.stopPrank();
    }

    function testBuyerAcceptsTheOffer() public {
        uint256 orderId = _offered();
        vm.prank(random);
        vm.expectRevert(Marketplace.OnlyBuyer.selector);
        disputes.acceptClaimOffer(orderId);
        vm.prank(buyer);
        disputes.acceptClaimOffer(orderId);
        _assertPaid(orderId, OFFER, Marketplace.OrderStatus.CANCELLED);
    }

    function testSilentCommunityLoses() public {
        uint256 orderId = _claimed();
        _later(3 days);
        vm.expectRevert(CommerceDisputes.ClaimWindowActive.selector);
        disputes.closeExpiredClaim(orderId);

        _later(1);
        vm.prank(support);
        vm.expectRevert(CommerceDisputes.ClaimDeadlinePassed.selector);
        disputes.offerClaim(orderId, OFFER, supportToken);
        vm.prank(random);
        disputes.closeExpiredClaim(orderId);
        _assertPaid(orderId, CLAIM, Marketplace.OrderStatus.CANCELLED);
    }

    function testSilentBuyerAcceptsTheOffer() public {
        uint256 orderId = _offered();
        _later(3 days + 1);
        vm.prank(buyer);
        vm.expectRevert(CommerceDisputes.ClaimDeadlinePassed.selector);
        disputes.rejectClaimOffer{value: FEE}(orderId, "ipfs://late");
        disputes.closeExpiredClaim(orderId);
        _assertPaid(orderId, OFFER, Marketplace.OrderStatus.CANCELLED);
    }

    function testCommunityAnswersOnlyOnce() public {
        uint256 orderId = _offered();
        disputes.fundArbitration{value: FEE}();
        vm.startPrank(support);
        vm.expectRevert(CommerceDisputes.ClaimAlreadyAnswered.selector);
        disputes.offerClaim(orderId, OFFER + 1, supportToken);
        vm.expectRevert(CommerceDisputes.ClaimAlreadyAnswered.selector);
        disputes.acceptClaim(orderId, supportToken);
        vm.expectRevert(CommerceDisputes.ClaimAlreadyAnswered.selector);
        disputes.sendClaimToJury(orderId, "ipfs://x", supportToken);
        vm.stopPrank();
    }

    function testThereIsNothingToAcceptBeforeAnOffer() public {
        uint256 orderId = _claimed();
        vm.startPrank(buyer);
        vm.expectRevert(CommerceDisputes.NoClaimOffer.selector);
        disputes.acceptClaimOffer(orderId);
        vm.expectRevert(CommerceDisputes.NoClaimOffer.selector);
        disputes.rejectClaimOffer{value: FEE}(orderId, "ipfs://x");
        vm.stopPrank();
    }

    // ============ S33: the jury and who pays it ============

    function testCommunityPaysToSendTheClaimToTheJury() public {
        uint256 orderId = _claimed();
        disputes.fundArbitration{value: 3 ether}();
        vm.prank(support);
        disputes.sendClaimToJury{value: 2 ether}(orderId, "ipfs://community", supportToken);

        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.DISPUTED));
        assertEq(uint8(disputes.getClaim(orderId).status), uint8(CommerceDisputes.ClaimStatus.AT_JURY));
        assertEq(support.balance, 9 ether); // only the fee is kept
        assertEq(address(disputes).balance, 3 ether);
        assertEq(buyer.balance, 10 ether);
        assertEq(disputes.getDispute(disputes.getClaim(orderId).disputeId).amount, CLAIM);
    }

    function testCommunityEscalationWithoutFundsReverts() public {
        uint256 orderId = _claimed();
        vm.prank(support);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InsufficientArbitrationFunds.selector, FEE, 0));
        disputes.sendClaimToJury(orderId, "ipfs://community", supportToken);
    }

    function testBuyerRefusingTheOfferPaysTheWholeFee() public {
        uint256 orderId = _offered();
        disputes.fundArbitration{value: 3 ether}();
        vm.startPrank(buyer);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.FeeUnderpaid.selector, FEE, FEE - 1));
        disputes.rejectClaimOffer{value: FEE - 1}(orderId, "ipfs://rebuttal");
        disputes.rejectClaimOffer{value: 2 ether}(orderId, "ipfs://rebuttal");
        vm.stopPrank();

        assertEq(buyer.balance, 9 ether);
        assertEq(address(disputes).balance, 3 ether); // the community balance is untouched
        assertEq(address(store).balance, 0);
    }

    function testTheJurySeesBothSidesEvidence() public {
        uint256 orderId = _offered();
        IArbitratorV2 arb = IArbitratorV2(address(arbitrator));
        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(arb, 1, buyer, "ipfs://claim");
        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(arb, 1, buyer, "ipfs://rebuttal");
        vm.prank(buyer);
        disputes.rejectClaimOffer{value: FEE}(orderId, "ipfs://rebuttal");
    }

    function testTheOfferingHolderCanAddEvidenceWhenTheBuyerRefuses() public {
        uint256 orderId = _buyerToJury();
        uint256 disputeId = disputes.getClaim(orderId).disputeId;
        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(IArbitratorV2(address(arbitrator)), disputeId, support, "ipfs://more");
        vm.prank(support);
        disputes.submitEvidence(disputeId, "ipfs://more");
    }

    function testTheSendingHolderCanAddEvidence() public {
        uint256 orderId = _communityToJury();
        uint256 disputeId = disputes.getClaim(orderId).disputeId;
        vm.expectEmit(true, true, true, true, address(disputes));
        emit Evidence(IArbitratorV2(address(arbitrator)), disputeId, support, "ipfs://more");
        vm.prank(support);
        disputes.submitEvidence(disputeId, "ipfs://more");
    }

    function testJuryForTheBuyerPaysTheClaim() public {
        uint256 orderId = _buyerToJury();
        _giveRuling(orderId, 1);
        _assertPaid(orderId, CLAIM, Marketplace.OrderStatus.CANCELLED);
    }

    function testJuryForTheCommunityPaysTheOffer() public {
        uint256 orderId = _buyerToJury();
        _giveRuling(orderId, 2);
        _assertPaid(orderId, OFFER, Marketplace.OrderStatus.CANCELLED);
    }

    function testJuryForTheCommunityWithoutAnOfferPaysNothing() public {
        uint256 orderId = _communityToJury();
        _giveRuling(orderId, 2);
        _assertPaid(orderId, 0, Marketplace.OrderStatus.SETTLED);
        assertEq(_stock(offerId), 4);
    }

    function testRefusedRulingAfterTheCommunitySentTheClaimPaysTheClaim() public {
        uint256 orderId = _communityToJury();
        _giveRuling(orderId, 0);
        _assertPaid(orderId, CLAIM, Marketplace.OrderStatus.CANCELLED);
    }

    function testRefusedRulingAfterTheBuyerRefusedTheOfferPaysTheOffer() public {
        uint256 orderId = _buyerToJury();
        _giveRuling(orderId, 0);
        _assertPaid(orderId, OFFER, Marketplace.OrderStatus.CANCELLED);
    }

    function testCancelledDisputeReopensTheAnswerWithAFreshDeadline() public {
        uint256 orderId = _communityToJury();
        _later(10 days);
        disputes.cancelDispute(disputes.getClaim(orderId).disputeId);

        assertEq(uint8(_status(orderId)), uint8(Marketplace.OrderStatus.DISPUTED));
        assertEq(uint8(disputes.getClaim(orderId).status), uint8(CommerceDisputes.ClaimStatus.OPEN));
        assertEq(disputes.getClaim(orderId).deadline, vm.getBlockTimestamp() + 3 days);
        assertEq(disputes.getClaim(orderId).disputeId, 0);
        vm.prank(support);
        disputes.offerClaim(orderId, OFFER, supportToken);
    }

    // ============ S34: community deadlines ============

    function testCommunityDeadlinesApply() public {
        params.setUint256(COMMUNITY_ID, CLAIM_WINDOW, 5 days);
        params.setUint256(COMMUNITY_ID, ANSWER_PERIOD, 1 days);
        uint256 orderId = _delivered();
        _later(4 days);
        _claim(orderId, CLAIM);
        _later(1 days + 1);
        disputes.closeExpiredClaim(orderId);
        _assertPaid(orderId, CLAIM, Marketplace.OrderStatus.CANCELLED);
    }

    function testTheClaimWindowIsFixedAtPurchaseAndTheAnswerPeriodWhenClaimed() public {
        uint256 orderId = _delivered();
        params.setUint256(COMMUNITY_ID, CLAIM_WINDOW, 1 days);
        params.setUint256(COMMUNITY_ID, ANSWER_PERIOD, 1 days);
        _later(3 days);
        _claim(orderId, CLAIM);
        assertEq(disputes.getClaim(orderId).deadline, vm.getBlockTimestamp() + 1 days);
    }

    function testParamControllerBoundsTheClaimDeadlines() public {
        ParamController real = new ParamController(address(this));
        real.setCommunityRegistry(address(new AdminRegistryStub(address(this))));
        assertEq(CLAIM_WINDOW, real.STORE_CLAIM_WINDOW());
        assertEq(ANSWER_PERIOD, real.STORE_CLAIM_ANSWER_PERIOD());

        bytes32[2] memory keys = [CLAIM_WINDOW, ANSWER_PERIOD];
        for (uint256 i; i < 2; ++i) {
            vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Claim deadline out of range"));
            real.setUint256(COMMUNITY_ID, keys[i], 1 days - 1);
            vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Claim deadline out of range"));
            real.setUint256(COMMUNITY_ID, keys[i], 30 days + 1);
            real.setUint256(COMMUNITY_ID, keys[i], 1 days);
            real.setUint256(COMMUNITY_ID, keys[i], 30 days);
            real.setUint256(COMMUNITY_ID, keys[i], 0); // back to the default
        }
    }

    // ============ Abuse ============

    function testClaimMustBeAboveZeroAndAtMostThePaidAmount() public {
        uint256 orderId = _delivered();
        vm.startPrank(buyer);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InvalidAmount.selector, 0, PRICE));
        disputes.claimOrder(orderId, 0, "ipfs://x");
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InvalidAmount.selector, PRICE + 1, PRICE));
        disputes.claimOrder(orderId, PRICE + 1, "ipfs://x");
        vm.stopPrank();
    }

    function testOneClaimPerOrder() public {
        uint256 orderId = _claimed();
        vm.prank(buyer);
        _expectStatus(Marketplace.OrderStatus.DISPUTED, Marketplace.OrderStatus.FULFILLED);
        disputes.claimOrder(orderId, CLAIM, "ipfs://again");
        vm.prank(support);
        disputes.acceptClaim(orderId, supportToken);
        vm.prank(buyer);
        _expectStatus(Marketplace.OrderStatus.CANCELLED, Marketplace.OrderStatus.FULFILLED);
        disputes.claimOrder(orderId, CLAIM, "ipfs://again");
    }

    function testSettledOrderCannotBeClaimed() public {
        uint256 orderId = _delivered();
        _later(3 days + 1);
        store.settleOrder(orderId);
        vm.prank(buyer);
        _expectStatus(Marketplace.OrderStatus.SETTLED, Marketplace.OrderStatus.FULFILLED);
        disputes.claimOrder(orderId, CLAIM, "ipfs://late");
    }

    function testAClaimBlocksSettlementAndThePolicyRefund() public {
        catalog.setRefundPolicy(offerId, 4000);
        uint256 orderId = _claimed();
        _later(3 days + 1);
        _expectStatus(Marketplace.OrderStatus.DISPUTED, Marketplace.OrderStatus.FULFILLED);
        store.settleOrder(orderId);
        vm.prank(buyer);
        _expectStatus(Marketplace.OrderStatus.DISPUTED, Marketplace.OrderStatus.FULFILLED);
        store.claimPolicyRefund(orderId);
    }

    function testAddonOrderWithoutUsdcCannotBeClaimed() public {
        MockStoreAddon addon = new MockStoreAddon(store);
        catalog.approveAddon(address(addon));
        addon.setAsideStock(offerId, 1);
        (uint256 orderId,) = addon.order(offerId, buyer, "");
        _deliver(orderId);
        assertFalse(store.canClaim(orderId));
        vm.prank(buyer);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InvalidAmount.selector, 1, 0));
        disputes.claimOrder(orderId, 1, "ipfs://x");
    }

    function testOneUnitClaimClosesCleanly() public {
        uint256 orderId = _delivered();
        _claim(orderId, 1);
        vm.prank(support);
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.InvalidAmount.selector, 1, 1));
        disputes.offerClaim(orderId, 1, supportToken);
        _later(3 days + 1);
        disputes.closeExpiredClaim(orderId);
        _assertPaid(orderId, 1, Marketplace.OrderStatus.CANCELLED);
    }

    function testClaimNeedsAnArbitrator() public {
        uint256 orderId = _delivered();
        disputes.setArbitrator(address(0), "");
        vm.prank(buyer);
        vm.expectRevert(CommerceDisputes.NoArbitrator.selector);
        disputes.claimOrder(orderId, CLAIM, "ipfs://x");
    }

    function testPausedStoreHoldsPayoutsButNotClaimsOrAnswers() public {
        uint256 orderId = _delivered();
        uint256 other = _claimed();
        store.pause();
        _claim(orderId, CLAIM);
        vm.startPrank(support);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        disputes.acceptClaim(other, supportToken);
        disputes.offerClaim(other, OFFER, supportToken);
        vm.stopPrank();
        vm.prank(buyer);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        disputes.acceptClaimOffer(other);
        _later(3 days + 1);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        disputes.closeExpiredClaim(orderId);
    }

    // ============ Who may move a held order ============

    function testOnlyTheDisputesModuleHoldsAndResolvesAnOrder() public {
        uint256 orderId = _delivered();
        vm.startPrank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        store.holdOrder(orderId);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        store.onDisputeResolved(orderId, PRICE);
        vm.stopPrank();
    }

    function testResolutionNeverExceedsTheEscrow() public {
        uint256 orderId = _claimed();
        vm.prank(address(disputes));
        vm.expectRevert(abi.encodeWithSelector(Marketplace.InvalidAmount.selector, PRICE + 1, PRICE));
        store.onDisputeResolved(orderId, PRICE + 1);
    }

    function testAReplacedDisputesModuleFinishesItsClaimsButTakesNoNewOnes() public {
        uint256 open = _claimed();
        uint256 untouched = _delivered();
        CommerceDisputes next = new CommerceDisputes(address(am), COMMUNITY_ID, address(permissions), address(params));
        _grantDisputeCallbacks(am, store, address(next));
        am.revokeRole(Roles.COMMERCE_DISPUTES_HOLDER_ROLE, address(disputes));

        vm.prank(buyer);
        vm.expectRevert(
            abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, address(disputes))
        );
        disputes.claimOrder(untouched, CLAIM, "ipfs://claim");
        vm.prank(address(next));
        vm.expectRevert(Marketplace.NotOrderHolder.selector);
        store.onDisputeResolved(open, PRICE);

        disputes.acceptClaim(open, 0);
        assertEq(uint8(_status(open)), uint8(Marketplace.OrderStatus.CANCELLED));
    }

    function testReceiverCannotChangeUnderAnOpenClaim() public {
        uint256 orderId = _claimed();
        vm.expectRevert(abi.encodeWithSelector(CommerceDisputes.OpenClaims.selector, 1));
        disputes.setDisputeReceiver(address(0x1234));
        disputes.acceptClaim(orderId, 0);
        disputes.setDisputeReceiver(address(0x1234));
    }

    function testPermissionsOfAnotherCommunityAreRejected() public {
        SBTPermissions other = new SBTPermissions(address(am), COMMUNITY_ID + 1, address(sbt));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Permissions of another community"));
        new CommerceDisputes(address(am), COMMUNITY_ID, address(other), address(params));
    }

    function testARefundRecipientCannotReenterTheClaim() public {
        ReentrantClaimer evil = new ReentrantClaimer(store, disputes);
        usdc.mint(address(evil), PRICE);
        uint256 orderId = evil.buy(usdc, offerId, PRICE);
        _deliver(orderId);
        evil.claim(orderId, CLAIM);
        vm.prank(support);
        disputes.offerClaim(orderId, OFFER, supportToken);

        vm.deal(address(this), 2 ether);
        vm.expectRevert(CommerceDisputes.RefundFailed.selector);
        evil.refuse{value: 2 ether}(orderId);
        assertEq(uint8(disputes.getClaim(orderId).status), uint8(CommerceDisputes.ClaimStatus.OPEN));
    }
}

/// @dev Buyer that re-enters when it gets the fee excess back
contract ReentrantClaimer {
    Marketplace private immutable store;
    CommerceDisputes private immutable disputes;
    uint256 private orderId;

    constructor(Marketplace _store, CommerceDisputes _disputes) {
        store = _store;
        disputes = _disputes;
    }

    function buy(ERC20Mock token, uint256 offerId, uint256 price) external returns (uint256) {
        token.approve(address(store), price);
        return store.purchase(offerId, "", price);
    }

    function claim(uint256 id, uint256 amount) external {
        disputes.claimOrder(id, amount, "ipfs://claim");
    }

    function refuse(uint256 id) external payable {
        orderId = id;
        disputes.rejectClaimOffer{value: msg.value}(id, "ipfs://rebuttal");
    }

    receive() external payable {
        disputes.submitEvidence(disputes.getClaim(orderId).disputeId, "ipfs://again");
        disputes.closeExpiredClaim(orderId);
    }
}
