// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {RationCredit} from "contracts/tokens/RationCredit.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {RationFixture} from "./utils/RationFixture.sol";

contract RationCreditTest is RationFixture {
    uint256 internal timyToken;
    uint256 internal murciaToken;
    uint256 internal pacoToken;

    function setUp() public {
        _deploy();
        timyToken = _position(timy, 40);
        murciaToken = _position(murcia, 30);
        pacoToken = _position(paco, 30);
        skip(1);
    }

    function _carryover(uint256 periods) internal {
        params.setUint256(COMMUNITY_ID, params.RATION_CARRYOVER_PERIODS(), periods);
    }

    /*------------------------------ claim ------------------------------*/

    function testOwnerExampleSplitsThePoolByPoints() public {
        _activate(1_000e6, 1_000); // 10% of 1000 USDC of stock = 100 credits
        assertEq(_claim(timy, timyToken), 40e6);
        assertEq(_claim(murcia, murciaToken), 30e6);
        assertEq(_claim(paco, pacoToken), 30e6);
        assertEq(credit.balanceOf(timy), 40e6);
        assertEq(credit.decimals(), 6);
    }

    function testClaimRecordsTheMemberShare() public {
        uint256 second = _position(timy, 20);
        _activate(1_200e6, 1_000);
        _claim(timy, timyToken);
        _claim(timy, second);
        (uint64 period, uint96 weight, uint96 total) = credit.lastClaim(timy);
        assertEq(period, 0);
        assertEq(weight, 60);
        assertEq(total, 120);
    }

    function testCredentialPointsAddToTheClaim() public {
        weights.setCoursePoints(DEPENDENT, 20);
        uint256 dependent = _credential(timy, DEPENDENT);
        _activate(1_200e6, 1_000);
        vm.prank(timy);
        assertEq(credit.claim(_ids(timyToken, dependent)), 60e6); // 60 of 120
    }

    function testClaimRejectsSomeoneElsesToken() public {
        _activate(1_000e6, 1_000);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotOwner.selector, timy, murcia));
        _claim(timy, murciaToken);
    }

    function testATokenClaimsOncePerPeriod() public {
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        vm.expectRevert(
            abi.encodeWithSelector(RationCredit.TokenAlreadyClaimed.selector, timyToken)
        );
        _claim(timy, timyToken);

        skip(WEEK);
        assertEq(_claim(timy, timyToken), 40e6);
    }

    function testDuplicatedTokenIdsRevert() public {
        _activate(1_000e6, 1_000);
        vm.expectRevert(
            abi.encodeWithSelector(RationCredit.TokenAlreadyClaimed.selector, timyToken)
        );
        vm.prank(timy);
        credit.claim(_ids(timyToken, timyToken));
    }

    function testTokenIssuedDuringThePeriodWaitsForTheNextOne() public {
        _activate(1_000e6, 1_000);
        uint256 late = _position(timy, 100);
        vm.expectRevert(abi.encodeWithSelector(RationCredit.TokenNotActive.selector, late));
        _claim(timy, late);

        skip(WEEK);
        assertEq(_claim(timy, late), 50e6); // 100 of 200
    }

    function testTokenClosedDuringThePeriodStillCountsForIt() public {
        _activate(1_000e6, 1_000);
        sbt.closePositionToken(timyToken, 0);
        assertEq(_claim(timy, timyToken), 40e6);

        skip(WEEK);
        vm.expectRevert(abi.encodeWithSelector(RationCredit.TokenNotActive.selector, timyToken));
        _claim(timy, timyToken);
    }

    function testNoClaimInTheBlockThatStartsAPeriod() public {
        params.setUint256(COMMUNITY_ID, params.RATION_RATIO_BPS(), 1_000);
        credit.setPoolSource(address(source));
        source.set(1_000e6);
        credit.activate(WEEK);
        vm.expectRevert(RationCredit.PeriodNotStarted.selector);
        _claim(timy, timyToken);
    }

    /// @dev Changes in the very block that starts a period belong to it for numerator and denominator alike.
    function testBoundaryBlockChangesKeepSharesWithinThePool() public {
        _activate(1_000e6, 1_000);
        (,, uint48 end) = credit.currentPeriod();
        vm.warp(end);
        uint256 joined = _position(timy, 100); // issuedAt == start: counts
        sbt.closePositionToken(murciaToken, 0); // endedAt == start: does not count
        skip(1);

        uint256 sum = _claim(timy, timyToken) + _claim(timy, joined) + _claim(paco, pacoToken);
        assertLe(sum, 100e6);
        assertApproxEqAbs(sum, 100e6, 3);
        vm.expectRevert(abi.encodeWithSelector(RationCredit.TokenNotActive.selector, murciaToken));
        _claim(murcia, murciaToken);
    }

    function testPoolIsLockedAtPeriodStartStockAndFirstTouchRatio() public {
        _activate(1_000e6, 1_000);
        source.set(9_000e6); // after the period start: ignored
        (uint64 period, uint128 pool) = credit.lockCurrentPeriod();
        assertEq(period, 0);
        assertEq(pool, 100e6);
        params.setUint256(COMMUNITY_ID, params.RATION_RATIO_BPS(), 5_000);
        assertEq(_claim(timy, timyToken), 40e6);
        (, uint16 ratio,,) = credit.periodInfo(0);
        assertEq(ratio, 1_000);
    }

    function testClaimWithoutPoolSourceReverts() public {
        credit.activate(WEEK);
        skip(1);
        vm.expectRevert(RationCredit.PoolSourceNotSet.selector);
        _claim(timy, timyToken);
    }

    function testZeroPoolGivesNothing() public {
        _activate(1_000e6, 0);
        vm.expectRevert(RationCredit.NothingToClaim.selector);
        _claim(timy, timyToken);
    }

    /*------------------------- activation switch -------------------------*/

    function testInactiveRationIsInert() public {
        assertFalse(credit.rationEnabled());
        assertEq(credit.balanceOf(timy), 0);
        vm.expectRevert(RationCredit.RationDisabled.selector);
        _claim(timy, timyToken);
        vm.expectRevert(RationCredit.RationDisabled.selector);
        credit.spend(timy, 1);
    }

    function testDisablingStopsClaimAndSpendButNotRefunds() public {
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        uint256 receipt = credit.spend(timy, 10e6);
        credit.setEnabled(false);
        vm.expectRevert(RationCredit.RationDisabled.selector);
        credit.spend(timy, 1);
        assertEq(credit.refund(receipt, 10e6), 10e6);
        assertEq(credit.balanceOf(timy), 40e6);
    }

    function testActivateOnlyOnce() public {
        credit.activate(WEEK);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already activated"));
        credit.activate(WEEK);
    }

    function testPeriodLengthBounds() public {
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid period length")
        );
        credit.activate(1 hours);
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid period length")
        );
        credit.activate(367 days);
    }

    /*----------------------------- schedule -----------------------------*/

    function testLengthChangeAppliesAtTheNextBoundary() public {
        credit.activate(WEEK);
        uint48 anchor = uint48(vm.getBlockTimestamp());
        skip(3 days);
        credit.setPeriodLength(30 days);
        credit.setPeriodLength(14 days); // replaces the pending entry

        (uint64 index, uint48 start, uint48 end) = credit.currentPeriod();
        assertEq(index, 0);
        assertEq(start, anchor);
        assertEq(end, anchor + WEEK);

        vm.warp(anchor + WEEK);
        (index, start, end) = credit.currentPeriod();
        assertEq(index, 1);
        assertEq(start, anchor + WEEK);
        assertEq(end, anchor + WEEK + 14 days);

        vm.warp(anchor + WEEK + 29 days);
        (index, start,) = credit.currentPeriod();
        assertEq(index, 3);
        assertEq(start, anchor + WEEK + 28 days);
    }

    /*----------------------------- expiry -----------------------------*/

    function testUseItOrLoseIt() public {
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        skip(WEEK);
        assertEq(credit.balanceOf(timy), 0);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientBalance.selector, timy, 1, 0));
        credit.spend(timy, 1);
    }

    function testCarryoverKeepsCreditsForThatManyPeriods() public {
        _carryover(2);
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        skip(2 * WEEK);
        assertEq(credit.balanceOf(timy), 40e6);
        skip(WEEK);
        assertEq(credit.balanceOf(timy), 0);
    }

    function testCarryoverIsFixedWhenThePeriodIsLocked() public {
        _carryover(1);
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        _carryover(0);
        skip(WEEK);
        assertEq(credit.balanceOf(timy), 40e6);
    }

    function testSpendUsesTheOldestCreditsFirst() public {
        _carryover(1);
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        skip(WEEK);
        _claim(timy, timyToken);
        credit.spend(timy, 50e6);
        assertEq(credit.balanceOf(timy), 30e6);
        skip(WEEK); // only period-1 credits are still alive
        assertEq(credit.balanceOf(timy), 30e6);
    }

    function testExpiredSlotIsBurnedWhenReused() public {
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        skip(13 * WEEK); // same ring slot as period 0
        vm.expectEmit(true, false, false, true, address(credit));
        emit RationCredit.Expired(timy, 0, 40e6);
        _claim(timy, timyToken);
        assertEq(credit.balanceOf(timy), 40e6);
    }

    function testMaximumCarryover() public {
        _carryover(12);
        _activate(1_000e6, 1_000);
        for (uint256 i; i < 15; i++) {
            _claim(timy, timyToken);
            skip(WEEK);
        }
        // current period 15: stamps 3..14 alive
        assertEq(credit.balanceOf(timy), 12 * 40e6);
        credit.spend(timy, 12 * 40e6);
        assertEq(credit.balanceOf(timy), 0);
    }

    /*----------------------------- refunds -----------------------------*/

    function testRefundKeepsTheOriginalStamp() public {
        _carryover(1);
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        skip(WEEK);
        uint256 receipt = credit.spend(timy, 40e6);
        assertEq(credit.refund(receipt, 40e6), 40e6);
        assertEq(credit.balanceOf(timy), 40e6);
        skip(WEEK); // stamp 0 expired: no life extension
        assertEq(credit.balanceOf(timy), 0);
    }

    function testPartialRefundReturnsTheNewestStampsFirst() public {
        _carryover(1);
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        skip(WEEK);
        _claim(timy, timyToken);
        uint256 receipt = credit.spend(timy, 60e6); // 40 of period 0, 20 of period 1
        assertEq(credit.refund(receipt, 30e6), 30e6); // 20 to period 1, 10 to period 0
        assertEq(credit.receiptRemaining(receipt), 30e6);
        skip(WEEK);
        assertEq(credit.balanceOf(timy), 40e6);
    }

    function testRefundOfAnExpiredStampStaysExpired() public {
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        uint256 receipt = credit.spend(timy, 40e6);
        skip(WEEK);
        assertEq(credit.refund(receipt, 40e6), 0);
        assertEq(credit.balanceOf(timy), 0);
        assertEq(credit.receiptRemaining(receipt), 0);
    }

    function testRefundCannotExceedWhatWasSpent() public {
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        uint256 receipt = credit.spend(timy, 10e6);
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Refund exceeds receipt")
        );
        credit.refund(receipt, 10e6 + 1);
        credit.refund(receipt, 10e6);
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Refund exceeds receipt")
        );
        credit.refund(receipt, 1);
    }

    /*------------------------------- roles -------------------------------*/

    function testMutatingFunctionsAreRestricted() public {
        bytes[] memory calls = new bytes[](6);
        calls[0] = abi.encodeCall(credit.activate, (WEEK));
        calls[1] = abi.encodeCall(credit.setEnabled, (true));
        calls[2] = abi.encodeCall(credit.setPeriodLength, (WEEK));
        calls[3] = abi.encodeCall(credit.setPoolSource, (address(source)));
        calls[4] = abi.encodeCall(credit.spend, (timy, 1));
        calls[5] = abi.encodeCall(credit.refund, (1, 1));
        for (uint256 i; i < calls.length; i++) {
            vm.prank(timy);
            (bool ok, bytes memory ret) = address(credit).call(calls[i]);
            assertFalse(ok);
            assertEq(
                ret, abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, timy)
            );
        }
    }

    /*------------------------------- params -------------------------------*/

    function testRationParamBounds() public {
        bytes32 ratio = params.RATION_RATIO_BPS();
        bytes32 carry = params.RATION_CARRYOVER_PERIODS();
        bytes32 factor = params.RATION_CAP_FACTOR_BPS();
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Ration ratio too high")
        );
        params.setUint256(COMMUNITY_ID, ratio, 10_001);
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Ration carryover too high")
        );
        params.setUint256(COMMUNITY_ID, carry, 13);
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Ration cap factor too high")
        );
        params.setUint256(COMMUNITY_ID, factor, 1_000_001);
        params.setUint256(COMMUNITY_ID, ratio, 10_000);
        params.setUint256(COMMUNITY_ID, carry, 12);
        params.setUint256(COMMUNITY_ID, factor, 1_000_000);
        params.setBool(COMMUNITY_ID, params.RATION_RESERVE_STOCK(), true);
    }

    /*------------------------------- fuzz -------------------------------*/

    function testFuzzNoTransferPathExists(address to, uint256 amount) public {
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        bytes[] memory calls = new bytes[](3);
        calls[0] = abi.encodeWithSignature("transfer(address,uint256)", to, amount);
        calls[1] = abi.encodeWithSignature("approve(address,uint256)", to, amount);
        calls[2] =
            abi.encodeWithSignature("transferFrom(address,address,uint256)", timy, to, amount);
        for (uint256 i; i < calls.length; i++) {
            vm.prank(timy);
            (bool ok,) = address(credit).call(calls[i]);
            assertFalse(ok);
        }
        assertEq(credit.balanceOf(timy), 40e6);
    }

    function testFuzzClaimsNeverExceedThePool(
        uint32 a,
        uint32 b,
        uint32 c,
        uint96 stock,
        uint16 ratio
    ) public {
        ratio = uint16(bound(ratio, 1, 10_000));
        uint256[3] memory ids;
        ids[0] = _position(timy, uint32(bound(a, 1, type(uint32).max)));
        ids[1] = _position(murcia, uint32(bound(b, 1, type(uint32).max)));
        ids[2] = _position(paco, uint32(bound(c, 1, type(uint32).max)));
        sbt.closePositionToken(timyToken, 0);
        sbt.closePositionToken(murciaToken, 0);
        sbt.closePositionToken(pacoToken, 0);
        skip(1);
        _activate(stock, ratio);
        (, uint128 pool) = credit.lockCurrentPeriod();

        address[3] memory who = [timy, murcia, paco];
        uint256 sum;
        for (uint256 i; i < 3; i++) {
            vm.prank(who[i]);
            try credit.claim(_ids(ids[i])) returns (uint256 amount) {
                sum += amount;
            } catch (bytes memory reason) {
                assertEq(bytes4(reason), RationCredit.NothingToClaim.selector);
            }
        }
        assertLe(sum, pool);
    }

    function testFuzzCreditsExpireAfterCarryover(uint8 carry, uint8 elapsed) public {
        carry = uint8(bound(carry, 0, 12));
        elapsed = uint8(bound(elapsed, 0, 40));
        _carryover(carry);
        _activate(1_000e6, 1_000);
        _claim(timy, timyToken);
        skip(uint256(elapsed) * WEEK);
        assertEq(credit.balanceOf(timy), elapsed <= carry ? 40e6 : 0);
    }
}
