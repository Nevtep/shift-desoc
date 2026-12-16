// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {RationFixture} from "./utils/RationFixture.sol";

/// @notice Drives random issue / end / re-price / claim / spend / refund / time actions.
contract RationHandler is RationFixture {
    bytes32[2] internal COURSES = [bytes32("course:a"), bytes32("course:b")];
    address[3] internal members;
    uint256[] public tokens;
    uint256[] internal receipts;

    mapping(uint64 => uint256) public claimedIn;
    uint64[] public periods;

    constructor() {
        _deploy();
        members = [makeAddr("m0"), makeAddr("m1"), makeAddr("m2")];
        params.setUint256(COMMUNITY_ID, params.RATION_CARRYOVER_PERIODS(), 2);
        _activate(1_000e6, 1_000);
    }

    function issuePosition(uint256 who, uint32 points) external {
        tokens.push(_position(members[who % 3], uint32(bound(points, 1, 1_000))));
    }

    function issueCredential(uint256 who, uint256 course) external {
        tokens.push(_credential(members[who % 3], COURSES[course % 2]));
    }

    function end(uint256 i) external {
        if (tokens.length == 0) return;
        uint256 id = tokens[i % tokens.length];
        if (sbt.getTokenData(id).endedAt != 0) return;
        _end(id);
    }

    function price(uint256 course, uint32 points) external {
        weights.setCoursePoints(COURSES[course % 2], uint32(bound(points, 0, 500)));
    }

    function claim(uint256 i) external {
        if (tokens.length == 0) return;
        uint256 id = tokens[i % tokens.length];
        (uint64 period,,) = credit.currentPeriod();
        vm.prank(sbt.ownerOf(id));
        try credit.claim(_ids(id)) returns (uint256 amount) {
            if (claimedIn[period] == 0) periods.push(period);
            claimedIn[period] += amount;
        } catch {}
    }

    function spend(uint256 who, uint256 amount) external {
        address member = members[who % 3];
        uint256 balance = credit.balanceOf(member);
        if (balance == 0 || !credit.rationEnabled()) return;
        receipts.push(credit.spend(member, bound(amount, 1, balance)));
    }

    function refund(uint256 i, uint256 amount) external {
        if (receipts.length == 0) return;
        uint256 id = receipts[i % receipts.length];
        uint256 remaining = credit.receiptRemaining(id);
        if (remaining == 0) return;
        credit.refund(id, bound(amount, 1, remaining));
    }

    function advance(uint32 time) external {
        skip(bound(time, 1, 10 days));
    }

    function tokenCount() external view returns (uint256) {
        return tokens.length;
    }

    function periodCount() external view returns (uint256) {
        return periods.length;
    }

    function activeSum() external view returns (uint256 sum) {
        for (uint256 i; i < tokens.length; i++) {
            ValuableActionSBT.TokenData memory d = sbt.getTokenData(tokens[i]);
            if (d.endedAt != 0) continue;
            sum += d.kind == ValuableActionSBT.TokenKind.POSITION
                ? d.points
                : weights.coursePointsAt(d.actionTypeId, uint48(block.timestamp));
        }
    }

    function total() external view returns (uint256) {
        return weights.totalWeight();
    }

    function poolOf(uint64 period) external view returns (uint256 pool) {
        (pool,,,) = credit.periodInfo(period);
    }

    function heldAcrossMembers() external view returns (uint256 sum) {
        for (uint256 i; i < 3; i++) {
            sum += credit.balanceOf(members[i]);
        }
    }

    function aliveCeiling() external view returns (uint256 sum) {
        for (uint256 i; i < periods.length; i++) {
            sum += claimedIn[periods[i]];
        }
    }
}

contract RationInvariantTest is Test {
    RationHandler internal handler;

    function setUp() public {
        handler = new RationHandler();
        targetContract(address(handler));
        bytes4[] memory selectors = new bytes4[](8);
        selectors[0] = handler.issuePosition.selector;
        selectors[1] = handler.issueCredential.selector;
        selectors[2] = handler.end.selector;
        selectors[3] = handler.price.selector;
        selectors[4] = handler.claim.selector;
        selectors[5] = handler.spend.selector;
        selectors[6] = handler.refund.selector;
        selectors[7] = handler.advance.selector;
        targetSelector(FuzzSelector({addr: address(handler), selectors: selectors}));
    }

    function invariant_totalEqualsSumOfActiveWeights() public view {
        assertEq(handler.total(), handler.activeSum());
    }

    function invariant_claimedPerPeriodNeverExceedsThePool() public view {
        for (uint256 i; i < handler.periodCount(); i++) {
            uint64 period = handler.periods(i);
            assertLe(handler.claimedIn(period), handler.poolOf(period));
        }
    }

    function invariant_spendAndRefundNeverCreateCredits() public view {
        assertLe(handler.heldAcrossMembers(), handler.aliveCeiling());
    }
}
