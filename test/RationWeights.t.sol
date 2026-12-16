// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {RationWeights} from "contracts/modules/RationWeights.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Types} from "contracts/libs/Types.sol";
import {RationFixture} from "./utils/RationFixture.sol";

contract RationWeightsTest is RationFixture {
    function setUp() public {
        _deploy();
    }

    function testPositionIssueAndCloseMoveTheTotal() public {
        uint256 id = _position(timy, 40);
        _position(murcia, 30);
        assertEq(weights.totalWeight(), 70);

        skip(10);
        sbt.closePositionToken(id, 0);
        assertEq(weights.totalWeight(), 30);
        assertEq(weights.totalWeightAt(uint48(block.timestamp - 1)), 70);
    }

    function testSetEndedAtRemovesPositionPoints() public {
        uint256 id = _position(timy, 40);
        skip(10);
        _end(id);
        assertEq(weights.totalWeight(), 0);
    }

    function testListedCredentialAddsItsPoints() public {
        weights.setCoursePoints(DEPENDENT, 10);
        uint256 id = _credential(timy, DEPENDENT);
        assertEq(weights.totalWeight(), 10);
        assertEq(weights.activeCount(DEPENDENT), 1);

        skip(10);
        _end(id);
        assertEq(weights.totalWeight(), 0);
        assertEq(weights.activeCount(DEPENDENT), 0);
    }

    function testCourseListedLaterCountsExistingCredentials() public {
        _credential(timy, DEPENDENT);
        _credential(murcia, DEPENDENT);
        assertEq(weights.totalWeight(), 0);

        skip(10);
        weights.setCoursePoints(DEPENDENT, 7);
        assertEq(weights.totalWeight(), 14);
        assertEq(weights.coursePointsAt(DEPENDENT, uint48(block.timestamp - 1)), 0);
        assertEq(weights.coursePointsAt(DEPENDENT, uint48(block.timestamp)), 7);

        weights.setCoursePoints(DEPENDENT, 3);
        assertEq(weights.totalWeight(), 6);
        weights.setCoursePoints(DEPENDENT, 0);
        assertEq(weights.totalWeight(), 0);
    }

    function testOtherKindsDoNotCount() public {
        sbt.mintEngagement(timy, Types.EngagementSubtype.WORK, DEPENDENT, "");
        sbt.mintEngagement(timy, Types.EngagementSubtype.ROLE, DEPENDENT, "");
        sbt.mintInvestment(timy, 1, 100, "");
        sbt.mintRoleFromPosition(timy, ROLE_TYPE, 40, 1, 2, 0, "");
        weights.setCoursePoints(DEPENDENT, 7);
        assertEq(weights.totalWeight(), 0);
    }

    function testSetCoursePointsIsRestricted() public {
        vm.expectRevert(
            abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, timy)
        );
        vm.prank(timy);
        weights.setCoursePoints(DEPENDENT, 7);
    }

    function testHooksOnlyFromTheSbt() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(this)));
        weights.onPositionWeight(10, true);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(this)));
        weights.onCredentialWeight(DEPENDENT, true);
    }

    function testEndedTokenCannotBeEndedAgain() public {
        uint256 id = _credential(timy, DEPENDENT);
        skip(10);
        _end(id);
        skip(10);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Token already ended"));
        _end(id);
    }

    function testEndedAtMustBeNowOnWeightedTokens() public {
        uint256 id = _position(timy, 40);
        skip(10);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "endedAt must be now"));
        sbt.setEndedAt(id, uint64(block.timestamp + 1));
    }

    function testHookIsSetOnceBeforeAnyMint() public {
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Ration weights already set")
        );
        sbt.setRationWeights(address(weights));

        ValuableActionSBT late = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        RationWeights lateWeights = new RationWeights(address(accessManager), address(late));
        late.mintPosition(timy, ROLE_TYPE, 10, "");
        vm.expectRevert(
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Tokens already minted")
        );
        late.setRationWeights(address(lateWeights));

        ValuableActionSBT other = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "SBT mismatch"));
        other.setRationWeights(address(weights));
    }

    function testUnhookedSbtKeepsItsPreviousBehavior() public {
        ValuableActionSBT plain = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        uint256 id = plain.mintPosition(timy, ROLE_TYPE, 10, "");
        plain.setEndedAt(id, 1234);
        plain.setEndedAt(id, 5678);
        assertEq(plain.getTokenData(id).endedAt, 5678);
    }
}
