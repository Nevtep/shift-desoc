// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterFixture} from "test/mocks/RouterFixture.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// SHI-292 T3: MAX_INVESTOR_COHORTS_ACTIVE is enforced by the registry.
contract CohortRegistryMaxActiveTest is RouterFixture {
    function setUp() public {
        _deployFixture(6);
    }

    function _tooMany() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Errors.InvalidInput.selector, "Too many active cohorts");
    }

    function testNoControllerMeansUnlimited() public {
        for (uint256 i = 0; i < 6; i++) _cohort(15_000, 1);
        assertEq(cohorts.getActiveCohorts().length, 6);
    }

    function testUnsetLimitMeansUnlimited() public {
        cohorts.setParamController(address(params)); // maxActive stays 0
        for (uint256 i = 0; i < 6; i++) _cohort(15_000, 1);
        assertEq(cohorts.getActiveCohorts().length, 6);
    }

    function testCreateActiveRevertsAtLimit() public {
        cohorts.setParamController(address(params));
        params.setCohortParams(COMMUNITY_ID, 2, 0);
        _cohort(15_000, 1);
        _cohort(15_000, 1);
        vm.expectRevert(_tooMany());
        cohorts.createCohort(15_000, 1, keccak256("t"), 0, 0, true);
        // inactive creation is fine
        uint256 idle = cohorts.createCohort(15_000, 1, keccak256("t"), 0, 0, false);
        vm.expectRevert(_tooMany());
        cohorts.setCohortActive(idle, true);
    }

    function testActivatingAfterCompletionFreesASlot() public {
        cohorts.setParamController(address(params));
        params.setCohortParams(COMMUNITY_ID, 1, 0);
        uint256 c = _cohort(10_000, 1);
        uint256 idle = cohorts.createCohort(15_000, 1, keccak256("t"), 0, 0, false);
        cohorts.setCohortActive(c, false);
        cohorts.setCohortActive(idle, true);
        assertEq(cohorts.getActiveCohorts().length, 1);
    }

    function testSetParamControllerIsRestricted() public {
        vm.prank(address(0xBAD));
        vm.expectRevert();
        cohorts.setParamController(address(params));
    }
}
