// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {CredentialManager} from "contracts/modules/CredentialManager.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";

contract CommunityRegistryMock {
    struct ModuleAddresses {
        address accessManager;
        address membershipToken;
        address governor;
        address timelock;
        address countingMultiChoice;
        address requestHub;
        address draftsManager;
        address engagementsManager;
        address valuableActionRegistry;
        address verifierPowerToken;
        address verifierElection;
        address verifierManager;
        address valuableActionSBT;
        address positionManager;
        address credentialManager;
        address cohortRegistry;
        address investmentCohortManager;
        address revenueRouter;
        address treasuryVault;
        address treasuryAdapter;
        address paramController;
        address commerceDisputes;
        address marketplace;
        address storeCatalog;
        address sbtPermissions;
        address positionSanctions;
        address housingManager;
        address projectFactory;
    }

    mapping(uint256 => ModuleAddresses) internal modulesByCommunity;

    function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external {
        modulesByCommunity[communityId] = modules;
    }

    function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory) {
        return modulesByCommunity[communityId];
    }
}

/// @notice Contract verifier that auto-approves and tries to re-enter from the SBT receive hook.
contract ReentrantVerifier {
    CredentialManager public manager;
    uint256 public appId;
    bytes32 public courseId;
    address public applicant;
    bool public reentered;
    bool public reentryReverted;

    function set(CredentialManager m, uint256 _appId, bytes32 _courseId, address _applicant) external {
        manager = m;
        appId = _appId;
        courseId = _courseId;
        applicant = _applicant;
    }

    function approve() external returns (uint256) {
        return manager.approveApplication(appId);
    }

    /// @dev Called by the SBT when it mints to this contract is not applicable; the applicant hook is simulated
    ///      by calling back from the registry path through `onERC721Received` when applicant == this.
    function onERC721Received(address, address, uint256, bytes calldata) external returns (bytes4) {
        if (!reentered) {
            reentered = true;
            try manager.grantCredential(courseId, applicant) {} catch { reentryReverted = true; }
        }
        return this.onERC721Received.selector;
    }
}

contract CredentialManagerTest is Test {
    ValuableActionRegistry registry;
    ValuableActionSBT sbt;
    CredentialManager manager;
    AccessManager accessManager;
    CommunityRegistryMock communityRegistry;

    address governance = makeAddr("governance");
    address verifier = makeAddr("verifier");
    address user = makeAddr("user");
    address teacher = makeAddr("teacher");
    address teacher2 = makeAddr("teacher2");
    bytes32 constant COURSE_A = bytes32("course:solidity");
    bytes32 constant COURSE_B = bytes32("course:rust");

    event CourseVerifierUpdated(bytes32 indexed courseId, address indexed oldVerifier, address indexed newVerifier);
    event CredentialRejected(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant, bytes reason);
    event CredentialWithdrawn(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant);

    uint256 constant COMMUNITY_ID = 1;
    bytes32 constant COURSE_ID = bytes32("course:web3");

    function setUp() public {
        communityRegistry = new CommunityRegistryMock();
        accessManager = new AccessManager(governance);
        registry = new ValuableActionRegistry(address(accessManager), address(communityRegistry), governance, COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        manager = new CredentialManager(address(accessManager), address(registry), address(sbt), COMMUNITY_ID);

        communityRegistry.setModuleAddresses(
            COMMUNITY_ID,
            CommunityRegistryMock.ModuleAddresses({
                accessManager: address(0),
                membershipToken: address(0),
                governor: address(0xBEEF),
                timelock: governance,
                countingMultiChoice: address(0),
                requestHub: address(0),
                draftsManager: address(0),
                engagementsManager: address(0),
                valuableActionRegistry: address(registry),
                verifierPowerToken: address(0),
                verifierElection: address(0),
                verifierManager: address(0),
                valuableActionSBT: address(0),
                positionManager: address(0),
                credentialManager: address(0),
                cohortRegistry: address(0),
                investmentCohortManager: address(0),
                revenueRouter: address(0),
                treasuryVault: address(0),
                treasuryAdapter: address(0),
                paramController: address(0),
                commerceDisputes: address(0),
                marketplace: address(0),
                storeCatalog: address(0),
                sbtPermissions: address(0),
                positionSanctions: address(0),
                housingManager: address(0),
                projectFactory: address(0)
            })
        );

        vm.startPrank(governance);
        registry.setValuableActionSBT(address(sbt));
        // Wire SBT manager selectors to MANAGER_ROLE
        bytes4[] memory sbtManagerSelectors = new bytes4[](6);
        sbtManagerSelectors[0] = sbt.mintEngagement.selector;
        sbtManagerSelectors[1] = sbt.mintPosition.selector;
        sbtManagerSelectors[2] = sbt.mintRoleFromPosition.selector;
        sbtManagerSelectors[3] = sbt.mintInvestment.selector;
        sbtManagerSelectors[4] = sbt.setEndedAt.selector;
        sbtManagerSelectors[5] = sbt.closePositionToken.selector;
        accessManager.setTargetFunctionRole(address(sbt), sbtManagerSelectors, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);

        bytes4[] memory registryIssuerSelectors = new bytes4[](1);
        registryIssuerSelectors[0] = registry.issueEngagement.selector;
        accessManager.setTargetFunctionRole(
            address(registry),
            registryIssuerSelectors,
            Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE
        );

        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(registry), 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(manager), 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, address(manager), 0);
        bytes4[] memory credentialApproverSelectors = new bytes4[](3);
        credentialApproverSelectors[0] = manager.approveApplication.selector;
        credentialApproverSelectors[1] = manager.grantCredential.selector;
        credentialApproverSelectors[2] = manager.rejectApplication.selector;
        accessManager.setTargetFunctionRole(
            address(manager),
            credentialApproverSelectors,
            Roles.CREDENTIAL_MANAGER_APPROVER_ROLE
        );
        accessManager.grantRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, verifier, 0);
        accessManager.grantRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, governance, 0);
        registry.setIssuanceModule(address(manager), true);
        manager.defineCourse(COURSE_ID, verifier, true);
        // SHI-282: teachers hold NO AccessManager role; they are only per-course verifiers
        manager.defineCourse(COURSE_A, teacher, true);
        manager.defineCourse(COURSE_B, teacher2, true);
        vm.stopPrank();
    }

    function testApplyAndApproveFlow() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_ID, bytes("evidence"));

        vm.prank(verifier);
        uint256 tokenId = manager.approveApplication(appId);

        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertEq(uint256(data.kind), uint256(ValuableActionSBT.TokenKind.CREDENTIAL));
        assertEq(data.communityId, COMMUNITY_ID);
        assertEq(data.actionTypeId, COURSE_ID);
        assertEq(data.endedAt, 0);
        assertTrue(manager.hasCredential(COURSE_ID, user));

        (bytes32 courseRef, uint256 storedApp) = abi.decode(manager.issuanceMetadata(tokenId), (bytes32, uint256));
        assertEq(courseRef, COURSE_ID);
        assertEq(storedApp, appId);
    }

    function testOnlyVerifierOrGovernanceCanApprove() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_ID, "");

        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.approveApplication(appId);

        vm.prank(governance);
        manager.approveApplication(appId);
    }

    function testOneCredentialPerCoursePerUser() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_ID, "");

        vm.prank(verifier);
        manager.approveApplication(appId);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Credential already issued"));
        vm.prank(user);
        manager.applyForCredential(COURSE_ID, "");
    }

    function testCannotApplyWhenInactive() public {
        vm.prank(governance);
        manager.setCourseActive(COURSE_ID, false);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Course inactive"));
        vm.prank(user);
        manager.applyForCredential(COURSE_ID, "");
    }

    function testConstructorZeroCommunityReverts() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
        new CredentialManager(address(accessManager), address(registry), address(sbt), 0);
    }

    function testPendingApplicationEnforced() public {
        vm.prank(user);
        manager.applyForCredential(COURSE_ID, "");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application already pending"));
        vm.prank(user);
        manager.applyForCredential(COURSE_ID, "");
    }

    function testGovernanceRevoke() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_ID, "");
        vm.prank(verifier);
        uint256 tokenId = manager.approveApplication(appId);

        vm.warp(1_000);
        bytes memory reason = bytes("plagiarism");

        vm.prank(governance);
        manager.revokeCredential(tokenId, COURSE_ID, reason);

        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertEq(data.endedAt, block.timestamp);

        (bytes32 courseRef, bytes memory storedReason) = abi.decode(manager.revocationMetadata(tokenId), (bytes32, bytes));
        assertEq(courseRef, COURSE_ID);
        assertEq(keccak256(storedReason), keccak256(reason));

        CredentialManager.CredentialApplication memory application = manager.getApplication(appId);
        assertEq(application.status, 3); // STATUS_REVOKED
    }

    function testCannotRevokeTwice() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_ID, "");
        vm.prank(verifier);
        uint256 tokenId = manager.approveApplication(appId);

        vm.prank(governance);
        manager.revokeCredential(tokenId, COURSE_ID, "bad");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Credential already closed"));
        vm.prank(governance);
        manager.revokeCredential(tokenId, COURSE_ID, "bad");
    }

    function testRevokeCourseMismatchReverts() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_ID, "");
        vm.prank(verifier);
        uint256 tokenId = manager.approveApplication(appId);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Course mismatch"));
        vm.prank(governance);
        manager.revokeCredential(tokenId, bytes32("other"), "bad");
    }


    bytes32 constant MEMBER_COURSE = bytes32("community-member");

    function _admitMember(address who) internal returns (uint256 tokenId) {
        vm.prank(who);
        uint256 appId = manager.applyForCredential(MEMBER_COURSE, "");
        vm.prank(verifier);
        tokenId = manager.approveApplication(appId);
    }

    function testIsMemberFollowsTheMemberCredential() public {
        vm.prank(governance);
        manager.defineCourse(MEMBER_COURSE, verifier, true);

        assertFalse(manager.isMember(user));
        assertEq(manager.memberTokenId(user), 0);

        uint256 tokenId = _admitMember(user);
        assertTrue(manager.isMember(user));
        assertEq(manager.memberTokenId(user), tokenId);
        assertFalse(manager.isMember(makeAddr("stranger")));
    }

    function testOtherCoursesDoNotMakeAMember() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_ID, "");
        vm.prank(verifier);
        manager.approveApplication(appId);

        assertFalse(manager.isMember(user));
    }

    function testRevokedMemberIsNoLongerMemberAndCanApplyAgain() public {
        vm.prank(governance);
        manager.defineCourse(MEMBER_COURSE, verifier, true);
        uint256 tokenId = _admitMember(user);

        vm.prank(governance);
        manager.revokeCredential(tokenId, MEMBER_COURSE, "left");
        assertFalse(manager.isMember(user));
        assertEq(manager.memberTokenId(user), 0);
        assertFalse(manager.hasCredential(MEMBER_COURSE, user));

        uint256 newToken = _admitMember(user);
        assertTrue(newToken != tokenId);
        assertTrue(manager.isMember(user));
        assertEq(manager.memberTokenId(user), newToken);
    }

    function testRevokingAnOldTokenDoesNotClearTheNewCredential() public {
        vm.prank(governance);
        manager.defineCourse(MEMBER_COURSE, verifier, true);
        uint256 first = _admitMember(user);
        vm.prank(governance);
        manager.revokeCredential(first, MEMBER_COURSE, "x");
        uint256 second = _admitMember(user);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Credential already closed"));
        vm.prank(governance);
        manager.revokeCredential(first, MEMBER_COURSE, "again");
        assertEq(manager.memberTokenId(user), second);
        assertTrue(manager.isMember(user));
    }

    function testGrantCredentialIssuesWithoutApplication() public {
        vm.prank(governance);
        manager.defineCourse(MEMBER_COURSE, verifier, true);

        vm.prank(verifier);
        uint256 tokenId = manager.grantCredential(MEMBER_COURSE, user);
        assertTrue(manager.isMember(user));
        assertEq(manager.memberTokenId(user), tokenId);
        assertEq(manager.getApplication(manager.applicationIdByToken(tokenId)).status, 2);
    }

    function testGrantCredentialResolvesAPendingApplication() public {
        vm.prank(governance);
        manager.defineCourse(MEMBER_COURSE, verifier, true);
        vm.prank(user);
        uint256 appId = manager.applyForCredential(MEMBER_COURSE, "");

        vm.prank(verifier);
        uint256 tokenId = manager.grantCredential(MEMBER_COURSE, user);
        assertEq(manager.applicationIdByToken(tokenId), appId);
        assertEq(manager.pendingApplicationId(MEMBER_COURSE, user), 0);
    }

    function testGrantCredentialIsApproverOnlyAndRejectsDuplicates() public {
        vm.prank(governance);
        manager.defineCourse(MEMBER_COURSE, verifier, true);

        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.grantCredential(MEMBER_COURSE, user);

        vm.prank(verifier);
        manager.grantCredential(MEMBER_COURSE, user);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Credential already issued"));
        vm.prank(verifier);
        manager.grantCredential(MEMBER_COURSE, user);

        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        vm.prank(verifier);
        manager.grantCredential(MEMBER_COURSE, address(0));
    }

    /*//////////////////////////////////////////////////////////////
                 SHI-282 T1: course verifier gate
    //////////////////////////////////////////////////////////////*/

    function testCourseVerifierApprovesOwnCourseWithoutAnyRole() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        vm.prank(teacher);
        uint256 tokenId = manager.approveApplication(appId);
        assertTrue(manager.hasCredential(COURSE_A, user));
        assertEq(manager.credentialTokenId(COURSE_A, user), tokenId);
    }

    function testClosedTargetBlocksTheCourseVerifierOnEveryPath() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        vm.prank(user);
        uint256 appId2 = manager.applyForCredential(COURSE_B, "");
        vm.prank(governance);
        accessManager.setTargetClosed(address(manager), true);

        vm.startPrank(teacher);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        manager.approveApplication(appId);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        manager.grantCredential(COURSE_A, user);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        manager.rejectApplication(appId, "");
        vm.stopPrank();
        appId2; // second application stays pending

        vm.prank(governance);
        accessManager.setTargetClosed(address(manager), false);
        vm.prank(teacher);
        manager.approveApplication(appId);
        assertTrue(manager.hasCredential(COURSE_A, user));
    }

    function testCourseVerifierCannotApproveAnotherCourse() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_B, "");
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        vm.prank(teacher);
        manager.approveApplication(appId);
    }

    function testStrangerStillReverts() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.approveApplication(appId);
    }

    function testApproverRoleFallbackStillApprovesAnyCourse() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        vm.prank(verifier); // role 16 holder, not the verifier of COURSE_A
        manager.approveApplication(appId);
        assertTrue(manager.hasCredential(COURSE_A, user));
    }

    function testCourseVerifierGrantsOnlyForOwnCourse() public {
        vm.prank(teacher);
        manager.grantCredential(COURSE_A, user);
        assertTrue(manager.hasCredential(COURSE_A, user));

        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        vm.prank(teacher);
        manager.grantCredential(COURSE_B, user);
    }

    function testCourseVerifierCannotDefineReactivateOrRevoke() public {
        vm.startPrank(teacher);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        manager.defineCourse(bytes32("x"), teacher, true);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        manager.setCourseActive(COURSE_A, false);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        manager.setCourseVerifier(COURSE_A, user);
        vm.stopPrank();
    }

    function testSetCourseVerifierIsRestrictedAndValidated() public {
        vm.startPrank(governance);
        vm.expectEmit(true, true, true, true);
        emit CourseVerifierUpdated(COURSE_A, teacher, teacher2);
        manager.setCourseVerifier(COURSE_A, teacher2);
        assertEq(manager.getCourse(COURSE_A).verifier, teacher2);

        vm.expectRevert(Errors.ZeroAddress.selector);
        manager.setCourseVerifier(COURSE_A, address(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown courseId"));
        manager.setCourseVerifier(bytes32("nope"), teacher);
        vm.stopPrank();

        // old verifier lost the power, new one has it; pending applications keep working
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        vm.prank(teacher);
        manager.approveApplication(appId);
        vm.prank(teacher2);
        manager.approveApplication(appId);
    }

    function testContractVerifierCannotDoubleIssueByReentry() public {
        ReentrantVerifier rv = new ReentrantVerifier();
        vm.prank(governance);
        manager.setCourseVerifier(COURSE_A, address(rv));

        // the applicant is the contract itself so the SBT mint calls back into it
        vm.prank(address(rv));
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        rv.set(manager, appId, COURSE_A, address(rv));

        rv.approve();
        assertTrue(manager.hasCredential(COURSE_A, address(rv)));
        // a re-entrant second grant cannot create another credential for the same course and holder
        assertEq(manager.applicationIdByToken(manager.credentialTokenId(COURSE_A, address(rv))), appId);
        assertEq(manager.nextAppId(), appId + 1, "no extra application created by re-entry");
    }

    /*//////////////////////////////////////////////////////////////
                 SHI-282 T2: reject and withdraw
    //////////////////////////////////////////////////////////////*/

    function testVerifierRejectsAndApplicantCanReapply() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");

        vm.expectEmit(true, true, true, true);
        emit CredentialRejected(appId, COURSE_A, user, bytes("incomplete"));
        vm.prank(teacher);
        manager.rejectApplication(appId, bytes("incomplete"));

        assertEq(manager.getApplication(appId).status, 4);
        assertEq(manager.pendingApplicationId(COURSE_A, user), 0);

        vm.prank(user);
        uint256 appId2 = manager.applyForCredential(COURSE_A, "");
        assertEq(appId2, appId + 1);
    }

    function testRejectGateIsVerifierOrApproverOnly() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_B, "");

        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, teacher));
        vm.prank(teacher); // verifier of another course
        manager.rejectApplication(appId, "");
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.rejectApplication(appId, "");

        vm.prank(verifier); // approver role fallback
        manager.rejectApplication(appId, "no");
        assertEq(manager.getApplication(appId).status, 4);
    }

    /// @dev S24: whoever may approve may reject, with no extra selector wiring for reject
    function testApproverRoleRejectsWithoutItsOwnSelectorWiring() public {
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = manager.rejectApplication.selector;
        uint64 adminRole = accessManager.ADMIN_ROLE();
        vm.prank(governance);
        accessManager.setTargetFunctionRole(address(manager), sel, adminRole);

        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_B, "");
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        vm.prank(user);
        manager.rejectApplication(appId, "");

        vm.prank(verifier); // holds role 16 only
        manager.rejectApplication(appId, "no");
        assertEq(manager.getApplication(appId).status, 4);
    }

    function testCannotRejectNonPending() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        vm.prank(teacher);
        manager.approveApplication(appId);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(teacher);
        manager.rejectApplication(appId, "");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(user);
        manager.withdrawApplication(appId);
    }

    function testApplicantWithdrawsAndCanReapply() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, teacher));
        vm.prank(teacher);
        manager.withdrawApplication(appId);

        vm.expectEmit(true, true, true, true);
        emit CredentialWithdrawn(appId, COURSE_A, user);
        vm.prank(user);
        manager.withdrawApplication(appId);

        assertEq(manager.getApplication(appId).status, 5);
        assertEq(manager.pendingApplicationId(COURSE_A, user), 0);
        vm.prank(user);
        manager.applyForCredential(COURSE_A, "");

        // cannot withdraw twice
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(user);
        manager.withdrawApplication(appId);
    }

    function testRejectedApplicationCannotBeApproved() public {
        vm.prank(user);
        uint256 appId = manager.applyForCredential(COURSE_A, "");
        vm.prank(teacher);
        manager.rejectApplication(appId, "");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Application not pending"));
        vm.prank(teacher);
        manager.approveApplication(appId);
    }
}
