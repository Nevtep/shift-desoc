// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {CredentialManager} from "contracts/modules/CredentialManager.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Failure paths of CredentialManager over the real registry and SBT. This contract is the
///         AccessManager admin
contract CredentialManagerGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;
    bytes32 internal constant COURSE = bytes32("course");

    AccessManager internal am;
    ValuableActionRegistry internal registry;
    ValuableActionSBT internal sbt;
    CredentialManager internal manager;

    address internal alice = makeAddr("alice");
    address internal teacher = makeAddr("teacher");

    function setUp() public {
        am = new AccessManager(address(this));
        registry = new ValuableActionRegistry(address(am), address(0xC0), address(this), COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        manager = new CredentialManager(address(am), address(registry), address(sbt), COMMUNITY_ID);
    }

    function testConstructorNeedsItsModules() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CredentialManager(address(0), address(registry), address(sbt), COMMUNITY_ID);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CredentialManager(address(am), address(0), address(sbt), COMMUNITY_ID);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CredentialManager(address(am), address(registry), address(0), COMMUNITY_ID);
    }

    function testCourseNeedsAnIdAndAVerifierAndIsDefinedOnce() public {
        _expectInvalid("Missing courseId");
        manager.defineCourse(bytes32(0), teacher, true);
        vm.expectRevert(Errors.ZeroAddress.selector);
        manager.defineCourse(COURSE, address(0), true);

        manager.defineCourse(COURSE, teacher, true);
        _expectInvalid("Course already exists");
        manager.defineCourse(COURSE, alice, true);
        assertEq(manager.getCourse(COURSE).verifier, teacher);
    }

    function testUnknownCourseIsRejectedEverywhere() public {
        _expectInvalid("Unknown courseId");
        manager.setCourseVerifier(COURSE, teacher);
        _expectInvalid("Unknown courseId");
        manager.setCourseActive(COURSE, true);
        _expectInvalid("Unknown courseId");
        manager.applyForCredential(COURSE, "");
        _expectInvalid("Unknown courseId");
        manager.grantCredential(COURSE, alice);
    }

    function testACourseClosedAfterApplyingIssuesNothing() public {
        manager.defineCourse(COURSE, teacher, true);
        vm.prank(alice);
        uint256 appId = manager.applyForCredential(COURSE, "");
        manager.setCourseActive(COURSE, false);

        vm.prank(teacher);
        _expectInvalid("Course inactive");
        manager.approveApplication(appId);
        assertFalse(manager.hasCredential(COURSE, alice));
    }

    function testOnlyCredentialTokensCanBeRevoked() public {
        uint256 work = sbt.mintEngagement(alice, Types.EngagementSubtype.WORK, COURSE, "");
        _expectInvalid("Not a credential token");
        manager.revokeCredential(work, COURSE, "");
    }

    function testCannotRevokeACredentialOfAnotherCommunity() public {
        ValuableActionSBT foreign = new ValuableActionSBT(address(am), COMMUNITY_ID + 1);
        manager = new CredentialManager(address(am), address(registry), address(foreign), COMMUNITY_ID);
        uint256 credential = foreign.mintEngagement(alice, Types.EngagementSubtype.CREDENTIAL, COURSE, "");
        _expectInvalid("Community mismatch");
        manager.revokeCredential(credential, COURSE, "");
    }

    function _expectInvalid(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, reason));
    }
}
