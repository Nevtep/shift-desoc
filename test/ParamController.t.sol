// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";

contract ParamControllerTest is Test {
    bytes32 internal constant REVIEW_PERIOD = keccak256("WORK_OFFER_REVIEW_PERIOD");

    ParamController internal params;

    function setUp() public {
        params = new ParamController(address(this));
        MockCommunityRegistry registry = new MockCommunityRegistry();
        registry.setAdmin(1, address(this), true);
        params.setCommunityRegistry(address(registry));
    }

    function testWorkOfferReviewPeriodKey() public view {
        assertEq(params.WORK_OFFER_REVIEW_PERIOD(), REVIEW_PERIOD);
    }

    function testWorkOfferReviewPeriodGoesFromOneToThirtyDays() public {
        bytes memory outOfRange =
            abi.encodeWithSelector(Errors.InvalidInput.selector, "Review period out of range");
        vm.expectRevert(outOfRange);
        params.setUint256(1, REVIEW_PERIOD, 1 days - 1);
        vm.expectRevert(outOfRange);
        params.setUint256(1, REVIEW_PERIOD, 30 days + 1);

        uint256[3] memory valid = [uint256(1 days), 30 days, 0]; // 0 goes back to the default
        for (uint256 i; i < 3; ++i) {
            params.setUint256(1, REVIEW_PERIOD, valid[i]);
            assertEq(params.getUint256(1, REVIEW_PERIOD), valid[i]);
        }
    }
}
