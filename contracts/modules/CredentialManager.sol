// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {Errors} from "../libs/Errors.sol";
import {Types} from "../libs/Types.sol";
import {ValuableActionRegistry} from "./ValuableActionRegistry.sol";
import {ValuableActionSBT} from "./ValuableActionSBT.sol";

/// @title CredentialManager
/// @notice Manages course-scoped credential applications with verifier approval and governance-only revocation
contract CredentialManager is AccessManaged {
    /*//////////////////////////////////////////////////////////////
                                    EVENTS
    //////////////////////////////////////////////////////////////*/
    event CourseDefined(bytes32 indexed courseId, uint256 indexed communityId, address indexed verifier, bool active);
    event CourseActivationUpdated(bytes32 indexed courseId, bool active);
    event CourseVerifierUpdated(bytes32 indexed courseId, address indexed oldVerifier, address indexed newVerifier);
    event CredentialApplied(uint256 indexed appId, address indexed applicant, bytes32 indexed courseId, uint256 communityId);
    event CredentialIssued(
        uint256 indexed appId,
        uint256 indexed tokenId,
        address indexed applicant,
        bytes32 courseId,
        uint256 communityId
    );
    event CredentialRejected(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant, bytes reason);
    event CredentialWithdrawn(uint256 indexed appId, bytes32 indexed courseId, address indexed applicant);
    event CredentialRevoked(uint256 indexed tokenId, bytes32 indexed courseId, address indexed applicant, bytes metadata);

    /*//////////////////////////////////////////////////////////////
                                   STRUCTS
    //////////////////////////////////////////////////////////////*/
    struct Course {
        address verifier;
        bool active;
        bool exists;
    }

    struct CredentialApplication {
        address applicant;
        bytes32 courseId;
        uint8 status; // 1 = pending, 2 = approved, 3 = revoked, 4 = rejected, 5 = withdrawn
        uint256 tokenId;
    }

    /*//////////////////////////////////////////////////////////////
                                   STORAGE
    //////////////////////////////////////////////////////////////*/
    /// @dev Numeric constants keep wire/storage compatibility with existing tests and consumers.
    uint8 private constant STATUS_PENDING = 1;
    uint8 private constant STATUS_APPROVED = 2;
    uint8 private constant STATUS_REVOKED = 3;
    uint8 private constant STATUS_REJECTED = 4;
    uint8 private constant STATUS_WITHDRAWN = 5;

    ValuableActionRegistry public immutable valuableActionRegistry;
    ValuableActionSBT public immutable sbt;
    uint256 public immutable communityId;

    mapping(bytes32 => Course) public courses;
    mapping(uint256 => CredentialApplication) public applications;
    mapping(bytes32 => mapping(address => uint256)) public pendingApplicationId;
    mapping(bytes32 => mapping(address => bool)) public hasCredential;
    mapping(uint256 => uint256) public applicationIdByToken;
    mapping(uint256 => bytes) public issuanceMetadata;
    mapping(uint256 => bytes) public revocationMetadata;

    /// @notice Course whose active credential defines community membership (no voting power attached).
    bytes32 public constant MEMBER_COURSE = bytes32("community-member");

    /// @notice Active credential token per course and holder (0 when none or revoked).
    mapping(bytes32 => mapping(address => uint256)) public credentialTokenId;

    uint256 public nextAppId = 1;

    /*//////////////////////////////////////////////////////////////
                                 CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/
    constructor(address manager, address _valuableActionRegistry, address _sbt, uint256 _communityId)
        AccessManaged(manager)
    {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_valuableActionRegistry == address(0)) revert Errors.ZeroAddress();
        if (_sbt == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");

        valuableActionRegistry = ValuableActionRegistry(_valuableActionRegistry);
        sbt = ValuableActionSBT(_sbt);
        communityId = _communityId;
    }

    /*//////////////////////////////////////////////////////////////
                               COURSE MANAGEMENT
    //////////////////////////////////////////////////////////////*/
    function defineCourse(bytes32 courseId, address verifier, bool active)
        external
        restricted
    {
        if (courseId == bytes32(0)) revert Errors.InvalidInput("Missing courseId");
        if (verifier == address(0)) revert Errors.ZeroAddress();
        if (courses[courseId].exists) revert Errors.InvalidInput("Course already exists");
        courses[courseId] = Course({verifier: verifier, active: active, exists: true});

        emit CourseDefined(courseId, communityId, verifier, active);
    }

    /// @notice Hand a course to a new verifier (teacher or auto-grading contract). Governance/admin only.
    function setCourseVerifier(bytes32 courseId, address newVerifier) external restricted {
        Course storage course = courses[courseId];
        if (!course.exists) revert Errors.InvalidInput("Unknown courseId");
        if (newVerifier == address(0)) revert Errors.ZeroAddress();
        address oldVerifier = course.verifier;
        course.verifier = newVerifier;
        emit CourseVerifierUpdated(courseId, oldVerifier, newVerifier);
    }

    function setCourseActive(bytes32 courseId, bool active) external restricted {
        Course storage course = courses[courseId];
        if (!course.exists) revert Errors.InvalidInput("Unknown courseId");
        course.active = active;
        emit CourseActivationUpdated(courseId, active);
    }

    /*//////////////////////////////////////////////////////////////
                              APPLICATION FLOW
    //////////////////////////////////////////////////////////////*/
    function applyForCredential(bytes32 courseId, bytes calldata evidence) external returns (uint256 appId) {
        evidence; // Evidence can be verified off-chain; empty payload is permitted.
        Course memory course = courses[courseId];
        if (!course.exists) revert Errors.InvalidInput("Unknown courseId");
        if (!course.active) revert Errors.InvalidInput("Course inactive");
        if (hasCredential[courseId][msg.sender]) revert Errors.InvalidInput("Credential already issued");
        if (pendingApplicationId[courseId][msg.sender] != 0) revert Errors.InvalidInput("Application already pending");

        appId = nextAppId++;
        applications[appId] = CredentialApplication({
            applicant: msg.sender,
            courseId: courseId,
            status: STATUS_PENDING,
            tokenId: 0
        });

        pendingApplicationId[courseId][msg.sender] = appId;
        emit CredentialApplied(appId, msg.sender, courseId, communityId);
    }

    /// @dev The course verifier acts for its own course only; every other caller needs the AccessManager
    ///      permission for the called selector (approver role, fallback).
    function _checkVerifierOrApprover(bytes32 courseId) internal {
        Course storage course = courses[courseId];
        // Emergency closure (AccessManager.setTargetClosed) must stop the course verifier too
        if (course.exists && msg.sender == course.verifier && !IAccessManager(authority()).isTargetClosed(address(this))) return;
        _checkCanCall(msg.sender, msg.data);
    }

    function approveApplication(uint256 appId) external returns (uint256 tokenId) {
        _checkVerifierOrApprover(applications[appId].courseId);
        tokenId = _approve(appId);
    }

    /// @notice Reject a pending application (course verifier or approver role); the applicant may re-apply.
    function rejectApplication(uint256 appId, bytes calldata reason) external {
        CredentialApplication storage application = applications[appId];
        // Whoever may approve may reject: the approver role needs no separate wiring for this function
        (bool mayApprove,) =
            IAccessManager(authority()).canCall(msg.sender, address(this), this.approveApplication.selector);
        if (!mayApprove) _checkVerifierOrApprover(application.courseId);
        if (application.status != STATUS_PENDING) revert Errors.InvalidInput("Application not pending");

        application.status = STATUS_REJECTED;
        pendingApplicationId[application.courseId][application.applicant] = 0;
        emit CredentialRejected(appId, application.courseId, application.applicant, reason);
    }

    /// @notice Applicant withdraws their own pending application.
    function withdrawApplication(uint256 appId) external {
        CredentialApplication storage application = applications[appId];
        if (msg.sender != application.applicant) revert Errors.NotAuthorized(msg.sender);
        if (application.status != STATUS_PENDING) revert Errors.InvalidInput("Application not pending");

        application.status = STATUS_WITHDRAWN;
        pendingApplicationId[application.courseId][application.applicant] = 0;
        emit CredentialWithdrawn(appId, application.courseId, application.applicant);
    }

    /// @notice Issue a credential without a prior application (invitations, bootstrap admission).
    /// @dev Same approver role as `approveApplication`. If the applicant already has a pending
    ///      application for the course it is resolved instead of leaving a dangling request.
    function grantCredential(bytes32 courseId, address applicant) external returns (uint256 tokenId) {
        _checkVerifierOrApprover(courseId);
        if (applicant == address(0)) revert Errors.ZeroAddress();
        if (!courses[courseId].exists) revert Errors.InvalidInput("Unknown courseId");

        uint256 appId = pendingApplicationId[courseId][applicant];
        if (appId == 0) {
            appId = nextAppId++;
            applications[appId] = CredentialApplication({
                applicant: applicant,
                courseId: courseId,
                status: STATUS_PENDING,
                tokenId: 0
            });
            emit CredentialApplied(appId, applicant, courseId, communityId);
        }
        tokenId = _approve(appId);
    }

    function _approve(uint256 appId) internal returns (uint256 tokenId) {
        CredentialApplication storage application = applications[appId];
        if (application.status != STATUS_PENDING) revert Errors.InvalidInput("Application not pending");
        if (application.applicant == address(0)) revert Errors.InvalidInput("Application not found");

        Course memory course = courses[application.courseId];
        if (!course.active) revert Errors.InvalidInput("Course inactive");
        if (hasCredential[application.courseId][application.applicant]) {
            revert Errors.InvalidInput("Credential already issued");
        }

        // Effects before the external call: a contract verifier or holder cannot re-enter into a second issuance.
        application.status = STATUS_APPROVED;
        hasCredential[application.courseId][application.applicant] = true;
        pendingApplicationId[application.courseId][application.applicant] = 0;

        bytes memory metadata = abi.encode(application.courseId, appId);
        tokenId = valuableActionRegistry.issueEngagement(
            application.applicant,
            Types.EngagementSubtype.CREDENTIAL,
            application.courseId,
            metadata
        );

        application.tokenId = tokenId;
        credentialTokenId[application.courseId][application.applicant] = tokenId;
        applicationIdByToken[tokenId] = appId;
        issuanceMetadata[tokenId] = metadata;

        emit CredentialIssued(appId, tokenId, application.applicant, application.courseId, communityId);
    }

    /*//////////////////////////////////////////////////////////////
                                 REVOCATION
    //////////////////////////////////////////////////////////////*/
    function revokeCredential(uint256 tokenId, bytes32 courseId, bytes calldata reason) external restricted {
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        if (data.communityId != communityId) {
            revert Errors.InvalidInput("Community mismatch");
        }
        if (data.kind != ValuableActionSBT.TokenKind.CREDENTIAL) revert Errors.InvalidInput("Not a credential token");
        if (data.actionTypeId != courseId) revert Errors.InvalidInput("Course mismatch");
        if (data.endedAt != 0) revert Errors.InvalidInput("Credential already closed");

        bytes memory metadata = abi.encode(courseId, reason);
        sbt.setEndedAt(tokenId, uint64(block.timestamp));

        revocationMetadata[tokenId] = metadata;

        uint256 appId = applicationIdByToken[tokenId];
        if (appId != 0 && applications[appId].status == STATUS_APPROVED) {
            applications[appId].status = STATUS_REVOKED;
        }

        address owner = sbt.ownerOf(tokenId);
        // Only clear the holder's active credential if it is this very token, so a revoked token can never
        // erase a credential issued later; clearing it also lets the holder apply again.
        if (credentialTokenId[courseId][owner] == tokenId) {
            credentialTokenId[courseId][owner] = 0;
            hasCredential[courseId][owner] = false;
        }
        emit CredentialRevoked(tokenId, courseId, owner, metadata);
    }

    /*//////////////////////////////////////////////////////////////
                                   VIEWS
    //////////////////////////////////////////////////////////////*/
    /// @notice True when `account` holds an active (not revoked) Community Member credential.
    function isMember(address account) external view returns (bool) {
        return credentialTokenId[MEMBER_COURSE][account] != 0;
    }

    /// @notice Token id of the account's active Community Member credential, 0 if not a member.
    function memberTokenId(address account) external view returns (uint256) {
        return credentialTokenId[MEMBER_COURSE][account];
    }

    function getCourse(bytes32 courseId) external view returns (Course memory) {
        return courses[courseId];
    }

    function getApplication(uint256 appId) external view returns (CredentialApplication memory) {
        return applications[appId];
    }

}
