// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StdStorage, Vm, stdStorage} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Engagements} from "../contracts/modules/Engagements.sol";
import {VerifierManager} from "../contracts/modules/VerifierManager.sol";
import {VerifierElection} from "../contracts/modules/VerifierElection.sol";
import {VerifierPowerToken1155} from "../contracts/tokens/VerifierPowerToken1155.sol";
import {ParamController} from "../contracts/modules/ParamController.sol";
import {ValuableActionRegistry} from "../contracts/modules/ValuableActionRegistry.sol";
import {MembershipTokenERC20Votes} from "../contracts/tokens/MembershipTokenERC20Votes.sol";
import {Types} from "../contracts/libs/Types.sol";
import {Errors} from "../contracts/libs/Errors.sol";
import {Roles} from "../contracts/libs/Roles.sol";
import {PositionManager} from "../contracts/modules/PositionManager.sol";
import {ShiftGovernor} from "../contracts/core/ShiftGovernor.sol";
import {ShiftTimelockController} from "../contracts/core/ShiftTimelockController.sol";
import {JuryDraws} from "./mocks/JuryDraws.sol";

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
    mapping(uint256 => mapping(address => bool)) internal admins;

    function setModuleAddresses(uint256 communityId, ModuleAddresses calldata modules) external {
        modulesByCommunity[communityId] = modules;
    }

    function setCommunityAdmin(uint256 communityId, address admin, bool isAdmin) external {
        admins[communityId][admin] = isAdmin;
    }

    function getCommunityModules(uint256 communityId) external view returns (ModuleAddresses memory) {
        return modulesByCommunity[communityId];
    }

    function getTimelock(uint256 communityId) external view returns (address) {
        return modulesByCommunity[communityId].timelock;
    }

    function communityAdmins(uint256 communityId, address account) external view returns (bool) {
        return admins[communityId][account];
    }
}

contract MockValuableActionSBT {
    mapping(uint256 => uint64) public endedAt;
    bool public failSetEndedAt;

    function setEndedAt(uint256 tokenId, uint64 ts) external {
        require(!failSetEndedAt, "boom");
        endedAt[tokenId] = ts;
    }

    function setFailSetEndedAt(bool v) external {
        failSetEndedAt = v;
    }

    event TokenMinted(address indexed to, Types.EngagementSubtype subtype, bytes32 refId, bytes metadata);

    function mintEngagement(
        address to,
        Types.EngagementSubtype subtype,
        bytes32 actionTypeId,
        bytes calldata metadata
    ) external returns (uint256 tokenId) {
        tokenId = 1;
        emit TokenMinted(to, subtype, actionTypeId, metadata);
    }

    function mintPosition(
        address to,
        bytes32 positionTypeId,
        uint32,
        bytes calldata metadata
    ) external returns (uint256 tokenId) {
        tokenId = 1;
        emit TokenMinted(to, Types.EngagementSubtype.ROLE, positionTypeId, metadata);
    }

    function mintInvestment(
        address to,
        uint256 cohortId,
        uint32,
        bytes calldata metadata
    ) external returns (uint256 tokenId) {
        tokenId = 1;
        emit TokenMinted(to, Types.EngagementSubtype.WORK, bytes32(cohortId), metadata);
    }
}

/// @title Engagements Test Suite - VPT Integration
/// @notice Tests Engagements contract with VerifierManager and ValuableActionRegistry wiring
contract EngagementsTest is JuryDraws {
    using stdStorage for StdStorage;

    Engagements public engagements;
    AccessManager public accessManager;
    VerifierManager public verifierManager;
    VerifierElection public verifierElection;
    VerifierPowerToken1155 public vpt;
    ParamController public paramController;
    ValuableActionRegistry public actionRegistry;
    MembershipTokenERC20Votes public membershipToken;
    MockValuableActionSBT public valuableActionSBT;
    CommunityRegistryMock public communityRegistry;

    address public governance = makeAddr("governance");
    address public timelock = makeAddr("timelock");

    address public worker1 = makeAddr("worker1");
    address public worker2 = makeAddr("worker2");

    address public verifier1 = makeAddr("verifier1");
    address public verifier2 = makeAddr("verifier2");
    address public verifier3 = makeAddr("verifier3");
    address public verifier4 = makeAddr("verifier4");
    address public verifier5 = makeAddr("verifier5");

    uint256 public constant COMMUNITY_ID = 1;
    uint256 public constant ACTION_TYPE_1 = 1;
    uint256 public constant ACTION_TYPE_2 = 2;
    string public constant BASE_URI = "https://api.shift.com/metadata/";
    string public constant EVIDENCE_CID = "QmTestEvidenceHash";
    string public constant REASON_CID = "QmTestReasonHash";
    bytes32 public constant PROPOSAL_REF_1 = bytes32("proposal-1");
    bytes32 public constant PROPOSAL_REF_2 = bytes32("proposal-2");

    event EngagementSubmitted(uint256 indexed engagementId, uint256 indexed typeId, address indexed participant, string evidenceCID);
    event JurorsAssigned(uint256 indexed engagementId, address[] jurors);
    event EngagementVerified(uint256 indexed engagementId, address indexed verifier, bool approve);
    event EngagementResolved(
        uint256 indexed engagementId,
        Types.EngagementStatus status,
        uint32 finalApprovals,
        uint32 finalRejections
    );
    event CooldownUpdated(address indexed participant, uint256 indexed typeId, uint64 nextAllowed);
    event JurorsNonParticipation(uint256 indexed engagementId, address[] jurors);
    event AppealResolved(uint256 indexed appealId, Types.EngagementStatus status);
    event MembershipRewardSkipped(uint256 indexed engagementId, address indexed participant, uint256 amount);
    event MembershipTokenMinted(address indexed recipient, uint256 amount, address indexed minter, string reason);
    event VerificationFinalized(uint256 indexed engagementId, Types.EngagementStatus finalStatus);
    event FraudReportOutcome(uint256 indexed engagementId, uint256 indexed communityId, address[] offenders, bool success, string evidenceCID);
    event VerificationActionSet(uint256 indexed oldActionId, uint256 indexed newActionId);
    event VerificationCreditClaimed(uint256 indexed engagementId, address indexed juror, uint256 indexed actionId, uint256 sbtTokenId);
    event TokenMinted(address indexed to, Types.EngagementSubtype subtype, bytes32 refId, bytes metadata);

    function setUp() public {
        // Deploy core VPT infrastructure
        accessManager = new AccessManager(governance);
        vpt = new VerifierPowerToken1155(address(accessManager), BASE_URI, COMMUNITY_ID);
        verifierElection = new VerifierElection(address(accessManager), address(vpt), COMMUNITY_ID, address(0xE1EC), address(0xE1EC1));
        paramController = new ParamController(governance);
        verifierManager = new VerifierManager(
            address(accessManager),
            address(verifierElection),
            address(paramController),
            COMMUNITY_ID
        );

        // Deploy action registry and membership token
        communityRegistry = new CommunityRegistryMock();
        actionRegistry = new ValuableActionRegistry(
            address(accessManager),
            address(communityRegistry),
            governance,
            COMMUNITY_ID
        );
        membershipToken = new MembershipTokenERC20Votes("Test Community Token", "TCT", COMMUNITY_ID, address(accessManager), address(paramController));
        valuableActionSBT = new MockValuableActionSBT();

        vm.prank(governance);
        paramController.setCommunityRegistry(address(communityRegistry));

        // Allow governance (AccessManager admin) to call registry admin functions
        vm.startPrank(governance);
        bytes4[] memory registryAdminSelectors = new bytes4[](7);
        registryAdminSelectors[0] = actionRegistry.setValuableActionSBT.selector;
        registryAdminSelectors[1] = actionRegistry.setIssuanceModule.selector;
        registryAdminSelectors[2] = actionRegistry.setCommunityNarrowing.selector;
        registryAdminSelectors[3] = actionRegistry.setCommunityIssuanceModule.selector;
        registryAdminSelectors[4] = actionRegistry.setModerator.selector;
        registryAdminSelectors[5] = actionRegistry.addFounder.selector;
        registryAdminSelectors[6] = actionRegistry.setIssuancePaused.selector;
        accessManager.setTargetFunctionRole(address(actionRegistry), registryAdminSelectors, accessManager.ADMIN_ROLE());

        // Allow governance to manage verifier contracts
        bytes4[] memory electionSelectors = new bytes4[](4);
        electionSelectors[0] = verifierElection.setVerifierSet.selector;
        electionSelectors[1] = verifierElection.banVerifiers.selector;
        electionSelectors[2] = verifierElection.unbanVerifier.selector;
        electionSelectors[3] = verifierElection.adjustVerifierPower.selector;
        accessManager.setTargetFunctionRole(address(verifierElection), electionSelectors, accessManager.ADMIN_ROLE());

        // Configure VPT selectors (default admin role sufficient)
        bytes4[] memory vptSelectors = new bytes4[](3);
        vptSelectors[0] = bytes4(keccak256("initializeCommunity(string)"));
        vptSelectors[1] = bytes4(keccak256("mint(address,uint256,string)"));
        vptSelectors[2] = bytes4(keccak256("burn(address,uint256,string)"));
        accessManager.setTargetFunctionRole(address(vpt), vptSelectors, accessManager.ADMIN_ROLE());

        // Configure membership token minter selectors and grant role to engagements later
        bytes4[] memory membershipMinterSelectors = new bytes4[](2);
        membershipMinterSelectors[0] = membershipToken.mint.selector;
        membershipMinterSelectors[1] = membershipToken.batchMint.selector;
        accessManager.setTargetFunctionRole(address(membershipToken), membershipMinterSelectors, membershipToken.MINTER_ROLE());
        vm.stopPrank();

        // Deploy Engagements contract
        engagements = new Engagements(
            address(accessManager),
            address(actionRegistry),
            address(verifierManager),
            address(valuableActionSBT),
            address(membershipToken),
            COMMUNITY_ID
        );

        vm.startPrank(governance);
        bytes4[] memory adminSelectors = new bytes4[](1);
        adminSelectors[0] = engagements.updateContracts.selector;
        accessManager.setTargetFunctionRole(address(engagements), adminSelectors, accessManager.ADMIN_ROLE());
        _wireVerifierManager(accessManager, address(verifierManager), address(engagements));
        _wireJuryRandomness(accessManager, engagements);
        // SHI-284: engagement SBTs are issued through the registry so issuancePaused is honored
        actionRegistry.setValuableActionSBT(address(valuableActionSBT));
        bytes4[] memory verifiedIssuer = new bytes4[](1);
        verifiedIssuer[0] = actionRegistry.issueVerifiedEngagement.selector;
        accessManager.setTargetFunctionRole(address(actionRegistry), verifiedIssuer, Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE);
        accessManager.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, address(engagements), 0);
        vm.stopPrank();

        communityRegistry.setModuleAddresses(
            COMMUNITY_ID,
            CommunityRegistryMock.ModuleAddresses({
                accessManager: address(accessManager),
                membershipToken: address(membershipToken),
                governor: address(0xBEEF),
                timelock: governance,
                countingMultiChoice: address(0),
                requestHub: address(0),
                draftsManager: address(0),
                engagementsManager: address(engagements),
                valuableActionRegistry: address(actionRegistry),
                verifierPowerToken: address(vpt),
                verifierElection: address(verifierElection),
                verifierManager: address(verifierManager),
                valuableActionSBT: address(valuableActionSBT),
                positionManager: address(0),
                credentialManager: address(0),
                cohortRegistry: address(0),
                investmentCohortManager: address(0),
                revenueRouter: address(0),
                treasuryVault: address(0),
                treasuryAdapter: address(0),
                paramController: address(paramController),
                commerceDisputes: address(0),
                marketplace: address(0),
                storeCatalog: address(0),
                sbtPermissions: address(0),
                positionSanctions: address(0),
                housingManager: address(0),
                projectFactory: address(0)
            })
        );

        // Initialize VPT system
        vm.startPrank(governance);
        vpt.initializeCommunity("metadata");
        accessManager.grantRole(accessManager.ADMIN_ROLE(), address(verifierElection), 0);

        // Set up verifiers with power tokens
        address[] memory verifiers = new address[](5);
        verifiers[0] = verifier1;
        verifiers[1] = verifier2;
        verifiers[2] = verifier3;
        verifiers[3] = verifier4;
        verifiers[4] = verifier5;

        uint256[] memory weights = new uint256[](5);
        weights[0] = 100;
        weights[1] = 200;
        weights[2] = 300;
        weights[3] = 150;
        weights[4] = 250;

        verifierElection.setVerifierSet(verifiers, weights, REASON_CID);

        // Configure verification params
        paramController.setUint256(COMMUNITY_ID, verifierManager.VERIFIER_PANEL_SIZE(), 3);
        paramController.setUint256(COMMUNITY_ID, verifierManager.VERIFIER_MIN(), 2);
        paramController.setBool(COMMUNITY_ID, verifierManager.USE_VPT_WEIGHTING(), false);

        // Initialize membership token minter role
        accessManager.grantRole(membershipToken.MINTER_ROLE(), address(engagements), 0);

        // Create test ValuableActions
        Types.ValuableAction memory action1 = Types.ValuableAction({
            membershipTokenReward: 100,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 3,
            verifyWindow: 86400, // 1 day
            cooldownPeriod: 3600, // 1 hour
            maxConcurrent: 2,
            proposer: governance,
            evidenceSpecCID: "QmCodeReviewSpec",
            titleTemplate: "Code Review #{engagementId}"
        });

        uint256 actionId1 = actionRegistry.proposeValuableActionByAuthority(action1, PROPOSAL_REF_1);
        actionRegistry.activateFromGovernance(actionId1, PROPOSAL_REF_1);

        Types.ValuableAction memory action2 = Types.ValuableAction({
            membershipTokenReward: 200,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 3,
            panelSize: 5,
            verifyWindow: 172800, // 2 days
            cooldownPeriod: 86400, // 1 day
            maxConcurrent: 1,
            proposer: governance,
            evidenceSpecCID: "QmDocumentationSpec",
            titleTemplate: "Documentation #{engagementId}"
        });
        actionRegistry.proposeValuableActionByAuthority(action2, PROPOSAL_REF_2);
        vm.stopPrank();
    }

    /*//////////////////////////////////////////////////////////////
                           CONSTRUCTOR TESTS
    //////////////////////////////////////////////////////////////*/

    function testConstructor() public view {
        assertEq(address(engagements.actionRegistry()), address(actionRegistry));
        assertEq(engagements.verifierManager(), address(verifierManager));
        assertEq(engagements.valuableActionSBT(), address(valuableActionSBT));
        assertEq(engagements.membershipToken(), address(membershipToken));
        assertEq(engagements.communityId(), COMMUNITY_ID);
    }

    function testConstructorZeroAddressesRevert() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new Engagements(address(0), address(actionRegistry), address(verifierManager), address(valuableActionSBT), address(membershipToken), COMMUNITY_ID);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new Engagements(governance, address(0), address(verifierManager), address(valuableActionSBT), address(membershipToken), COMMUNITY_ID);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new Engagements(governance, address(actionRegistry), address(0), address(valuableActionSBT), address(membershipToken), COMMUNITY_ID);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new Engagements(governance, address(actionRegistry), address(verifierManager), address(0), address(membershipToken), COMMUNITY_ID);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new Engagements(governance, address(actionRegistry), address(verifierManager), address(valuableActionSBT), address(0), COMMUNITY_ID);
    }

    function testConstructorZeroCommunityIdReverts() public {
        vm.expectRevert(Engagements.InvalidCommunityId.selector);
        new Engagements(
            governance,
            address(actionRegistry),
            address(verifierManager),
            address(valuableActionSBT),
            address(membershipToken),
            0
        );
    }

    /*//////////////////////////////////////////////////////////////
                        ENGAGEMENT SUBMISSION
    //////////////////////////////////////////////////////////////*/

    function testSubmitEngagementAssignsJurors() public {
        vm.expectEmit(true, true, true, true);
        emit EngagementSubmitted(1, ACTION_TYPE_1, worker1, EVIDENCE_CID);

        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        assertEq(engagementId, 1);

        (
            uint256 typeId,
            address worker,
            string memory evidenceCID,
            Types.EngagementStatus status,
            uint64 createdAt,
            uint64 verifyDeadline,
            address[] memory jurors,
            uint32 approvalsCount,
            uint32 rejectionsCount,
            bool resolved
        ) = engagements.getEngagement(engagementId);

        assertEq(typeId, ACTION_TYPE_1);
        assertEq(worker, worker1);
        assertEq(evidenceCID, EVIDENCE_CID);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Pending));
        assertTrue(createdAt > 0);
        assertTrue(verifyDeadline > createdAt);
        assertEq(jurors.length, 3);
        assertEq(approvalsCount, 0);
        assertEq(rejectionsCount, 0);
        assertFalse(resolved);

        for (uint256 i = 0; i < jurors.length; i++) {
            assertTrue(verifierManager.hasVerifierPower(jurors[i]));
        }
    }

    /// @dev The oracle answers and the jury is drawn (SHI-348)
    function _select(uint256 engagementId) internal {
        _answerJury(engagementId);
    }

    function testSubmitRequestsANumberAndAssignsNoJurors() public {
        vm.expectEmit(address(engagements));
        emit Engagements.JuryRequested(1, 0, 1, address(randomness), 0);
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);

        assertEq(engagements.getEngagementJurors(id).length, 0);
    }

    function testTheJuryDoesNotDependOnWhenTheNumberArrives() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        uint256 snap = vm.snapshotState();

        _answerJury(id);
        address[] memory first = engagements.getEngagementJurors(id);

        vm.revertToState(snap);
        vm.roll(vm.getBlockNumber() + 40);
        vm.warp(vm.getBlockTimestamp() + 1 hours);
        vm.prevrandao(bytes32(uint256(999)));
        _answerJury(id);
        address[] memory second = engagements.getEngagementJurors(id);

        assertEq(first, second);
    }

    function testSelectJurorsStartsVerificationWindowAtSelection() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.warp(block.timestamp + 1 hours);
        _select(id);
        (, , , , , uint64 deadline, , , , ) = engagements.getEngagement(id);
        assertEq(deadline, block.timestamp + actionRegistry.getValuableAction(ACTION_TYPE_1).verifyWindow);
    }

    function testSubmitEngagementInactiveActionReverts() public {
        vm.expectRevert(Engagements.ActionNotActive.selector);
        vm.prank(worker1);
        engagements.submit(ACTION_TYPE_2, EVIDENCE_CID);
    }

    function testSubmitEngagementEmptyEvidenceReverts() public {
        vm.expectRevert(Engagements.EmptyEvidence.selector);
        vm.prank(worker1);
        engagements.submit(ACTION_TYPE_1, "");
    }

    function testSubmitEngagementRevertsWhenJurorSelectionFails() public {
        Types.ValuableAction memory action = Types.ValuableAction({
            membershipTokenReward: 50,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 6,
            verifyWindow: 86400,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title"
        });

        vm.startPrank(governance);
        uint256 actionId = actionRegistry.proposeValuableActionByAuthority(action, bytes32("proposal-fail-jurors"));
        actionRegistry.activateFromGovernance(actionId, bytes32("proposal-fail-jurors"));
        vm.stopPrank();

        vm.prank(worker1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVerifiers.selector, 5, 6));
        engagements.submit(actionId, EVIDENCE_CID);
    }

    function testActiveEngagementCounterTracksPendingState() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        assertEq(engagements.activeEngagementCounts(worker1, ACTION_TYPE_1), 1);

        address[] memory jurors = engagements.getEngagementJurors(engagementId);
        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);
        vm.prank(jurors[1]);
        engagements.verify(engagementId, true);

        assertEq(engagements.activeEngagementCounts(worker1, ACTION_TYPE_1), 0);
    }

    function testMaxConcurrentReleasedAfterResolution() public {
        Types.ValuableAction memory action = Types.ValuableAction({
            membershipTokenReward: 50,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 3,
            verifyWindow: 86400,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title"
        });

        vm.startPrank(governance);
        uint256 actionId = actionRegistry.proposeValuableActionByAuthority(action, bytes32("proposal-max-concurrent"));
        actionRegistry.activateFromGovernance(actionId, bytes32("proposal-max-concurrent"));
        vm.stopPrank();

        vm.prank(worker1);
        uint256 firstEngagementId = engagements.submit(actionId, EVIDENCE_CID);
        _select(firstEngagementId);

        vm.expectRevert(Engagements.TooManyConcurrent.selector);
        vm.prank(worker1);
        engagements.submit(actionId, "QmSecondEvidence");

        address[] memory jurors = engagements.getEngagementJurors(firstEngagementId);
        vm.prank(jurors[0]);
        engagements.verify(firstEngagementId, true);
        vm.prank(jurors[1]);
        engagements.verify(firstEngagementId, true);

        assertEq(engagements.activeEngagementCounts(worker1, actionId), 0);

        vm.warp(block.timestamp + 2);
        vm.prank(worker1);
        uint256 secondEngagementId = engagements.submit(actionId, "QmSecondEvidence");
        _select(secondEngagementId);
        assertGt(secondEngagementId, firstEngagementId);
    }

    /*//////////////////////////////////////////////////////////////
                        VERIFICATION WORKFLOW
    //////////////////////////////////////////////////////////////*/

    function testVerifyEngagementMajorityApproves() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        address[] memory jurors = engagements.getEngagementJurors(engagementId);

        vm.expectEmit(true, true, false, true);
        emit EngagementVerified(engagementId, jurors[0], true);
        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);

        vm.expectEmit(true, false, false, true);
        emit EngagementResolved(engagementId, Types.EngagementStatus.Approved, 2, 0);
        vm.prank(jurors[1]);
        engagements.verify(engagementId, true);

        (, , , Types.EngagementStatus status, , , , uint32 approvals, uint32 rejections, bool resolved) = engagements.getEngagement(engagementId);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Approved));
        assertEq(approvals, 2);
        assertEq(rejections, 0);
        assertTrue(resolved);
    }

    function testHasJurorVotedTracksApproveRejectAndNoVote() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        address[] memory jurors = engagements.getEngagementJurors(engagementId);
        assertGe(jurors.length, 3);

        assertFalse(engagements.hasJurorVoted(engagementId, jurors[0]));
        assertFalse(engagements.hasJurorVoted(engagementId, jurors[1]));

        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);
        vm.prank(jurors[1]);
        engagements.verify(engagementId, false);

        // approve vote and reject vote both count as having voted
        assertTrue(engagements.hasJurorVoted(engagementId, jurors[0]));
        assertTrue(engagements.hasJurorVoted(engagementId, jurors[1]));
        // juror who has not voted
        assertFalse(engagements.hasJurorVoted(engagementId, jurors[2]));
    }

    function _assertJurorVote(uint256 id, address juror, bool voted, bool approve) internal view {
        (bool v, bool a) = engagements.getJurorVote(id, juror);
        assertEq(v, voted, "voted");
        assertEq(a, approve, "approve");
    }

    function _assertAppealVote(uint256 id, address juror, bool voted, bool approve) internal view {
        (bool v, bool a) = engagements.getAppealJurorVote(id, juror);
        assertEq(v, voted, "voted");
        assertEq(a, approve, "approve");
    }

    function testGetJurorVoteReportsApproveRejectAndNoVote() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        _assertJurorVote(id, jurors[0], false, false);

        vm.prank(jurors[0]);
        engagements.verify(id, true);
        vm.prank(jurors[1]);
        engagements.verify(id, false);

        _assertJurorVote(id, jurors[0], true, true);
        _assertJurorVote(id, jurors[1], true, false);
        _assertJurorVote(id, jurors[2], false, false);
        _assertJurorVote(id + 1, jurors[0], false, false);
    }

    function testGetAppealJurorVoteReportsApproveRejectAndNoVote() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        _assertAppealVote(appealId, panel[0], false, false);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, false);

        _assertAppealVote(appealId, panel[0], true, true);
        _assertAppealVote(appealId, panel[1], true, false);
        _assertAppealVote(appealId, panel[2], false, false);
        // appeal votes are not visible as first-instance votes
        _assertJurorVote(id, panel[0], false, false);
    }

    function testVerifyEngagementRejectsWithMajority() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        address[] memory jurors = engagements.getEngagementJurors(engagementId);

        vm.prank(jurors[0]);
        engagements.verify(engagementId, false);

        vm.expectEmit(true, false, false, true);
        emit EngagementResolved(engagementId, Types.EngagementStatus.Rejected, 0, 2);
        vm.prank(jurors[1]);
        engagements.verify(engagementId, false);

        (, , , Types.EngagementStatus status, , , , uint32 approvals, uint32 rejections, bool resolved) = engagements.getEngagement(engagementId);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Rejected));
        assertEq(approvals, 0);
        assertEq(rejections, 2);
        assertTrue(resolved);
    }

    function testVerifyUsesConfiguredJurorsMin() public {
        Types.ValuableAction memory action = Types.ValuableAction({
            membershipTokenReward: 50,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 1,
            panelSize: 3,
            verifyWindow: 86400,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title"
        });

        vm.startPrank(governance);
        uint256 actionId = actionRegistry.proposeValuableActionByAuthority(action, bytes32("proposal-jurors-min"));
        actionRegistry.activateFromGovernance(actionId, bytes32("proposal-jurors-min"));
        vm.stopPrank();

        vm.prank(worker1);
        uint256 engagementId = engagements.submit(actionId, EVIDENCE_CID);
        _select(engagementId);

        address[] memory jurors = engagements.getEngagementJurors(engagementId);
        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);

        (, , , Types.EngagementStatus status, , , , uint32 approvals, uint32 rejections, bool resolved) = engagements.getEngagement(engagementId);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Approved));
        assertEq(approvals, 1);
        assertEq(rejections, 0);
        assertTrue(resolved);
    }

    function _setVerifierSet(address[] memory verifiers) internal {
        uint256[] memory weights = new uint256[](verifiers.length);
        for (uint256 i = 0; i < verifiers.length; i++) weights[i] = 100;
        vm.prank(governance);
        verifierElection.setVerifierSet(verifiers, weights, REASON_CID);
    }

    function testSubmitterWhoIsVerifierIsNeverOnOwnPanel() public {
        // worker1 becomes an eligible verifier alongside the five existing ones
        address[] memory verifiers = new address[](6);
        verifiers[0] = verifier1;
        verifiers[1] = verifier2;
        verifiers[2] = verifier3;
        verifiers[3] = verifier4;
        verifiers[4] = verifier5;
        verifiers[5] = worker1;
        _setVerifierSet(verifiers);

        // every verifier submits once (per-participant concurrency limit); none may sit on their own panel
        for (uint256 i = 0; i < 6; i++) {
            address submitter = verifiers[i];
            vm.roll(block.number + 1);
            vm.warp(block.timestamp + 13);
            vm.prank(submitter);
            uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
            _select(engagementId);

            address[] memory jurors = engagements.getEngagementJurors(engagementId);
            assertGe(jurors.length, 2);
            for (uint256 j = 0; j < jurors.length; j++) {
                assertTrue(jurors[j] != submitter);
            }
        }
    }

    function testSubmitRevertsWhenSubmitterIsOnlyEligibleVerifier() public {
        address[] memory verifiers = new address[](1);
        verifiers[0] = worker1;
        _setVerifierSet(verifiers);

        vm.prank(worker1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVerifiers.selector, 0, 3));
        engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
    }

    function testNonJurorCannotVerify() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, worker2));
        vm.prank(worker2);
        engagements.verify(engagementId, true);
    }

    function testJurorCannotDoubleVote() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        address[] memory jurors = engagements.getEngagementJurors(engagementId);

        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);

        vm.expectRevert(Engagements.JurorAlreadyVoted.selector);
        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);
    }

    function testCooldownEnforced() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        address[] memory jurors = engagements.getEngagementJurors(engagementId);
        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);
        vm.prank(jurors[1]);
        engagements.verify(engagementId, true);

        // Attempt another submission immediately should revert due to cooldown
        vm.expectRevert(Engagements.CooldownActive.selector);
        vm.prank(worker1);
        engagements.submit(ACTION_TYPE_1, "QmSecondEvidence");

        vm.warp(block.timestamp + 3601);
        vm.prank(worker1);
        uint256 secondId = engagements.submit(ACTION_TYPE_1, "QmSecondEvidence");
        _select(secondId);
        assertEq(secondId, 2);
    }

    function testResolveExpiredEngagement() public {
        vm.prank(worker1);
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(engagementId);

        (, , , , , uint64 verifyDeadline, , , , ) = engagements.getEngagement(engagementId);
        vm.warp(uint256(verifyDeadline) + 1);

        engagements.resolveExpired(engagementId);

        (, , , Types.EngagementStatus status, , , , uint32 approvals, uint32 rejections, bool resolved) = engagements.getEngagement(engagementId);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Rejected));
        assertEq(approvals, 0);
        assertEq(rejections, 0);
        assertTrue(resolved);
    }

    function testSubmitGasTrendBoundedWithGrowingHistory() public {
        Types.ValuableAction memory action = Types.ValuableAction({
            membershipTokenReward: 50,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 3,
            verifyWindow: 86400,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title"
        });

        vm.startPrank(governance);
        uint256 actionId = actionRegistry.proposeValuableActionByAuthority(action, bytes32("proposal-gas-trend"));
        actionRegistry.activateFromGovernance(actionId, bytes32("proposal-gas-trend"));
        vm.stopPrank();

        uint256 firstSubmitGas;
        uint256 latestSubmitGas;

        for (uint256 i = 0; i < 12; i++) {
            uint256 gasBefore = gasleft();
            vm.prank(worker1);
            uint256 engagementId = engagements.submit(actionId, string(abi.encodePacked("QmEvidence", vm.toString(i))));
            _select(engagementId);
            uint256 gasUsed = gasBefore - gasleft();

            if (i == 0) {
                firstSubmitGas = gasUsed;
            }
            latestSubmitGas = gasUsed;

            address[] memory jurors = engagements.getEngagementJurors(engagementId);
            vm.prank(jurors[0]);
            engagements.verify(engagementId, true);
            vm.prank(jurors[1]);
            engagements.verify(engagementId, true);

            vm.warp(block.timestamp + 2);
        }

        assertLt(latestSubmitGas, firstSubmitGas + 120000);
    }

    /*//////////////////////////////////////////////////////////////
                        APPEAL RESOLUTION (SHI-131)
    //////////////////////////////////////////////////////////////*/

    function _eightVerifiers() internal {
        address[] memory v = new address[](8);
        v[0] = verifier1;
        v[1] = verifier2;
        v[2] = verifier3;
        v[3] = verifier4;
        v[4] = verifier5;
        v[5] = makeAddr("verifier6");
        v[6] = makeAddr("verifier7");
        v[7] = makeAddr("verifier8");
        _setVerifierSet(v);
    }

    function _rejectedEngagement() internal returns (uint256 id) {
        _eightVerifiers();
        vm.prank(worker1);
        id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, false);
        vm.prank(jurors[1]);
        engagements.verify(id, false);
        (, , , Types.EngagementStatus st, , , , , , ) = engagements.getEngagement(id);
        assertEq(uint8(st), uint8(Types.EngagementStatus.Rejected));
    }

    function _appealWithPanel(uint256 id) internal returns (uint256 appealId, address[] memory panel) {
        vm.prank(worker1);
        appealId = engagements.submitAppeal(id, "wrongly rejected");
        _answerAppealJury(appealId);
        (, , , , , , panel, , , ) = engagements.getAppeal(appealId);
    }

    function testAppealSubmitGuards() public {
        uint256 id = _rejectedEngagement();

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, worker2));
        vm.prank(worker2);
        engagements.submitAppeal(id, "x");

        vm.expectRevert(Engagements.EmptyAppealReason.selector);
        vm.prank(worker1);
        engagements.submitAppeal(id, "");

        vm.prank(worker1);
        engagements.submitAppeal(id, "reason");
        vm.expectRevert(Engagements.AlreadyAppealed.selector);
        vm.prank(worker1);
        engagements.submitAppeal(id, "again");
    }

    function testAppealWindowCloses() public {
        uint256 id = _rejectedEngagement();
        vm.warp(block.timestamp + engagements.APPEAL_WINDOW() + 1);
        vm.expectRevert(Engagements.AppealWindowClosed.selector);
        vm.prank(worker1);
        engagements.submitAppeal(id, "late");
    }

    function testCannotAppealApprovedOrPending() public {
        _eightVerifiers();
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.expectRevert(Engagements.NotRejected.selector);
        vm.prank(worker1);
        engagements.submitAppeal(id, "x");
    }

    function testAppealPanelExcludesParticipantAndOriginalJurors() public {
        uint256 id = _rejectedEngagement();
        address[] memory original = engagements.getEngagementJurors(id);

        vm.prank(worker1);
        uint256 appealId = engagements.submitAppeal(id, "reason");
        _answerAppealJury(appealId);
        (, , , , , uint64 deadline, address[] memory panel, , , ) = engagements.getAppeal(appealId);

        assertEq(panel.length, 3);
        assertGt(deadline, block.timestamp);
        for (uint256 i = 0; i < panel.length; i++) {
            assertTrue(panel[i] != worker1);
            for (uint256 j = 0; j < original.length; j++) assertTrue(panel[i] != original[j]);
        }
    }

    function testAppealWinApprovesEngagementWithNormalEffects() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        uint256 balBefore = membershipToken.balanceOf(worker1);
        uint256 activeBefore = engagements.activeEngagementCounts(worker1, ACTION_TYPE_1);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);

        vm.expectEmit(true, false, false, true);
        emit AppealResolved(appealId, Types.EngagementStatus.Approved);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, true);

        (, , , Types.EngagementStatus status, , , , , , bool resolved) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Approved));
        assertTrue(resolved);
        assertGt(membershipToken.balanceOf(worker1), balBefore);
        assertGt(engagements.getParticipantCooldown(worker1, ACTION_TYPE_1), 0);
        assertEq(engagements.activeEngagementCounts(worker1, ACTION_TYPE_1), activeBefore); // no double release

        (, , , Types.EngagementStatus appealStatus, , , , , , bool appealResolved) = engagements.getAppeal(appealId);
        assertEq(uint8(appealStatus), uint8(Types.EngagementStatus.Approved));
        assertTrue(appealResolved);
    }

    function testOverCapMembershipRewardIsSkippedAndEngagementStillResolves() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        // Four real members (the default cap threshold) with worker1 far above 33%: the reward mint is over cap.
        vm.startPrank(address(engagements));
        membershipToken.mint(worker1, 100 ether, "seed");
        membershipToken.mint(address(0xA001), 1 ether, "seed");
        membershipToken.mint(address(0xA002), 1 ether, "seed");
        membershipToken.mint(address(0xA003), 1 ether, "seed");
        vm.stopPrank();
        uint256 balBefore = membershipToken.balanceOf(worker1);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        vm.expectEmit(true, true, false, true);
        emit MembershipRewardSkipped(id, worker1, 100 ether);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, true);

        (, , , Types.EngagementStatus status, , , , , , bool resolved) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Approved));
        assertTrue(resolved);
        assertEq(membershipToken.balanceOf(worker1), balBefore, "reward forgone");
        assertGt(engagements.getParticipantCooldown(worker1, ACTION_TYPE_1), 0, "other effects still applied");
    }

    /*//////////////////////////////////////////////////////////////
              SHI-297: verifying engagements is a paid action
    //////////////////////////////////////////////////////////////*/

    function _enableVerificationAction() internal {
        vm.prank(governance);
        engagements.setVerificationAction(ACTION_TYPE_1);
    }

    function _approvedByFirstPanel() internal returns (uint256 id, address[] memory jurors) {
        vm.prank(worker1);
        id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
    }

    function testSetVerificationActionGuards() public {
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, worker1));
        vm.prank(worker1);
        engagements.setVerificationAction(ACTION_TYPE_1);

        vm.startPrank(governance);
        vm.expectRevert(Engagements.VerificationActionNotActive.selector);
        engagements.setVerificationAction(2); // proposed, never activated
        vm.expectRevert(Engagements.VerificationActionNotActive.selector);
        engagements.setVerificationAction(999);

        vm.expectEmit(true, true, false, false);
        emit VerificationActionSet(0, ACTION_TYPE_1);
        engagements.setVerificationAction(ACTION_TYPE_1);
        assertEq(engagements.verificationAction(), ACTION_TYPE_1);

        vm.expectEmit(true, true, false, false);
        emit VerificationActionSet(ACTION_TYPE_1, 0);
        engagements.setVerificationAction(0);
        vm.stopPrank();
    }

    function testIsFinalForFirstResolutionAndAppealWindow() public {
        // unresolved
        vm.prank(worker1);
        uint256 pending = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        assertFalse(engagements.isFinal(pending));

        // approved is final immediately
        (uint256 approved,) = _approvedByFirstPanel();
        assertTrue(engagements.isFinal(approved));

        // rejected is final only after the appeal window
        vm.warp(block.timestamp + 2 hours); // clear the worker cooldown
        uint256 rejected = _rejectedEngagement();
        assertFalse(engagements.isFinal(rejected));
        vm.warp(block.timestamp + engagements.APPEAL_WINDOW() + 1);
        assertTrue(engagements.isFinal(rejected));
    }

    function testIsFinalWaitsForTheAppealToResolve() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        assertFalse(engagements.isFinal(id), "open appeal keeps the outcome open");

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, false);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, false);
        assertTrue(engagements.isFinal(id), "appeal confirmed the rejection");
    }

    function testMajorityJurorClaimsExactlyOneCreditAndMembershipReward() public {
        _enableVerificationAction();
        (uint256 id, address[] memory jurors) = _approvedByFirstPanel();
        uint256 balBefore = membershipToken.balanceOf(jurors[0]);
        uint256 workerSbt = engagements.engagementSbtId(id);

        vm.expectEmit(true, true, true, true);
        emit VerificationCreditClaimed(id, jurors[0], ACTION_TYPE_1, 1);
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);

        assertEq(membershipToken.balanceOf(jurors[0]), balBefore + 100 ether);
        assertTrue(engagements.verificationClaimed(id, jurors[0]));
        assertEq(engagements.engagementSbtId(id), workerSbt, "worker data untouched");

        vm.expectRevert(Engagements.AlreadyClaimed.selector);
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);
    }

    function testVerificationCreditsAreLimitedPerEpoch() public {
        _enableVerificationAction();
        vm.prank(governance);
        paramController.setUint256(COMMUNITY_ID, keccak256("MAX_PANELS_PER_EPOCH"), 1);

        (uint256 id1, address[] memory jurors1) = _approvedByFirstPanel();
        address repeated = jurors1[0];
        vm.prank(repeated);
        engagements.claimVerificationCredit(id1);
        assertEq(engagements.verificationCreditsInEpoch(repeated, block.timestamp / engagements.VERIFICATION_EPOCH()), 1);

        // draw further panels until the same juror is selected again (5 verifiers, panels of 3)
        uint256 id2;
        bool found;
        for (uint256 n; n < 12 && !found; n++) {
            vm.warp(block.timestamp + 2 hours); // worker cooldown
            vm.roll(block.number + 3);
            vm.prank(worker1);
            id2 = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
            _select(id2);
            address[] memory panel = engagements.getEngagementJurors(id2);
            for (uint256 i; i < panel.length; i++) {
                if (panel[i] == repeated) found = true;
            }
            if (found) {
                vm.prank(repeated);
                engagements.verify(id2, true);
                vm.prank(panel[0] == repeated ? panel[1] : panel[0]);
                engagements.verify(id2, true);
            }
        }
        assertTrue(found, "the same juror was drawn again");
        vm.expectRevert(Engagements.CreditLimitReached.selector);
        vm.prank(repeated);
        engagements.claimVerificationCredit(id2);

        vm.warp(block.timestamp + 31 days);
        vm.prank(repeated);
        engagements.claimVerificationCredit(id2);
    }

    function testClaimGates() public {
        (uint256 id, address[] memory jurors) = _approvedByFirstPanel();

        // feature disabled by default
        vm.expectRevert(Engagements.VerificationCreditsDisabled.selector);
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);

        _enableVerificationAction();

        // not a juror
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, worker2));
        vm.prank(worker2);
        engagements.claimVerificationCredit(id);

        // juror who never voted
        vm.expectRevert(Engagements.NoMatchingVote.selector);
        vm.prank(jurors[2]);
        engagements.claimVerificationCredit(id);

        // unresolved engagement
        vm.prank(worker2);
        uint256 pending = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.expectRevert(Engagements.OutcomeNotFinal.selector);
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(pending);
    }

    function testRejectedOutcomePaysRejectersOnlyAfterFinality() public {
        _enableVerificationAction();
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true); // minority
        vm.prank(jurors[1]);
        engagements.verify(id, false);
        vm.prank(jurors[2]);
        engagements.verify(id, false); // rejected

        vm.expectRevert(Engagements.OutcomeNotFinal.selector);
        vm.prank(jurors[1]);
        engagements.claimVerificationCredit(id);

        vm.warp(block.timestamp + engagements.APPEAL_WINDOW() + 1);
        vm.prank(jurors[1]);
        engagements.claimVerificationCredit(id);
        vm.expectRevert(Engagements.NoMatchingVote.selector);
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);
    }

    function testAppealFlipPaysAppealJurorsNotTheOverturnedPanel() public {
        _enableVerificationAction();
        uint256 id = _rejectedEngagement();
        address[] memory first = engagements.getEngagementJurors(id);
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, true);

        // first panel rejected an engagement that is now approved: no credit
        vm.expectRevert(Engagements.NoMatchingVote.selector);
        vm.prank(first[0]);
        engagements.claimVerificationCredit(id);

        vm.prank(panel[0]);
        engagements.claimVerificationCredit(id);
        assertTrue(engagements.verificationClaimed(id, panel[0]));
    }

    /*//////////////////////////////////////////////////////////////
          SHI-356: an action sets its reward in whole tokens
    //////////////////////////////////////////////////////////////*/

    function _actionRewarding(uint32 reward) internal returns (uint256 actionId) {
        Types.ValuableAction memory action = actionRegistry.getValuableAction(ACTION_TYPE_1);
        action.membershipTokenReward = reward;
        bytes32 ref = keccak256(abi.encode("reward", reward));
        vm.startPrank(governance);
        actionId = actionRegistry.proposeValuableActionByAuthority(action, ref);
        actionRegistry.activateFromGovernance(actionId, ref);
        vm.stopPrank();
    }

    /// @dev One approval short: the second juror still has to approve
    function _almostApproved(address worker, uint256 actionId) internal returns (uint256 id, address[] memory jurors) {
        vm.prank(worker);
        id = engagements.submit(actionId, EVIDENCE_CID);
        _select(id);
        jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true);
    }

    function _approved(address worker, uint256 actionId) internal returns (uint256 id, address[] memory jurors) {
        (id, jurors) = _almostApproved(worker, actionId);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
    }

    function _seed(address to, uint256 amount) internal {
        vm.prank(address(engagements));
        membershipToken.mint(to, amount, "seed");
    }

    function _expectMinted(address to, uint256 amount, string memory reason) internal {
        vm.expectEmit(address(membershipToken));
        emit MembershipTokenMinted(to, amount, address(engagements), reason);
    }

    function _assertApproved(uint256 id) internal view {
        (,,, Types.EngagementStatus status,,,,,, bool resolved) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Approved));
        assertTrue(resolved);
    }

    function testApprovedWorkGivesWholeTokensAndTheSameVotes() public {
        (uint256 id, address[] memory jurors) = _almostApproved(worker1, _actionRewarding(10));

        // The WORK record keeps the plain number
        bytes memory metadata = abi.encodePacked(
            '{"type":"engagement","id":1,"valuableAction":3,"points":10,"timestamp":', vm.toString(block.timestamp), "}"
        );
        vm.expectEmit(address(valuableActionSBT));
        emit TokenMinted(worker1, Types.EngagementSubtype.WORK, bytes32(uint256(3)), metadata);
        vm.prank(jurors[1]);
        engagements.verify(id, true);

        assertEq(membershipToken.balanceOf(worker1), 10 ether);
        assertEq(membershipToken.getVotes(worker1), 10 ether);
        assertEq(membershipToken.holderCount(), 1, "a rewarded worker counts as a member");
    }

    function testVerificationCreditGivesTheJurorWholeTokensAndTheSameVotes() public {
        uint256 actionId = _actionRewarding(10);
        vm.prank(governance);
        engagements.setVerificationAction(actionId);
        (uint256 id, address[] memory jurors) = _approvedByFirstPanel();

        _expectMinted(jurors[0], 10 ether, "Verification credit - Engagement #1");
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);

        assertEq(membershipToken.balanceOf(jurors[0]), 10 ether);
        assertEq(membershipToken.getVotes(jurors[0]), 10 ether);
        assertEq(membershipToken.balanceOf(worker1), 100 ether, "the worker keeps only its own reward");
    }

    /// @dev The event of the token is the only record of what each engagement gave
    function testTheMintEventSaysWhatEachEngagementGave() public {
        uint256 actionId = _actionRewarding(10);
        (uint256 first, address[] memory jurors) = _almostApproved(worker1, actionId);
        assertEq(first, 1);
        _expectMinted(worker1, 10 ether, "ValuableAction #3 completion - Engagement #1");
        vm.prank(jurors[1]);
        engagements.verify(first, true);

        uint256 second;
        (second, jurors) = _almostApproved(worker2, actionId);
        assertEq(second, 2);
        _expectMinted(worker2, 10 ether, "ValuableAction #3 completion - Engagement #2");
        vm.prank(jurors[1]);
        engagements.verify(second, true);

        assertEq(membershipToken.balanceOf(worker1), 10 ether);
        assertEq(membershipToken.balanceOf(worker2), 10 ether);
    }

    function testTheStoredRewardIsGone() public {
        (uint256 id,) = _approved(worker1, _actionRewarding(10));
        (bool ok,) = address(engagements).staticcall(abi.encodeWithSignature("mintedMembershipReward(uint256)", id));
        assertFalse(ok);
    }

    function testAPositionAndAnActionOfTenTokensGiveEqualVotes() public {
        PositionManager positions = new PositionManager(
            address(accessManager), address(actionRegistry), address(valuableActionSBT), address(membershipToken), COMMUNITY_ID
        );
        address router = makeAddr("router");
        vm.mockCall(router, abi.encodeWithSignature("registerPosition(uint256)"), "");
        bytes32 role = bytes32("role:ops");

        vm.startPrank(governance);
        accessManager.grantRole(accessManager.ADMIN_ROLE(), address(positions), 0); // issuePosition has no role here
        accessManager.grantRole(membershipToken.MINTER_ROLE(), address(positions), 0);
        positions.setRevenueRouter(router);
        positions.definePositionType(role, 1, true, 10 ether);
        positions.appoint(worker2, role, "");
        vm.stopPrank();
        _approved(worker1, _actionRewarding(10));

        assertEq(membershipToken.getVotes(worker2), 10 ether);
        assertEq(membershipToken.getVotes(worker1), membershipToken.getVotes(worker2));
    }

    function testARewardReachesTheProposalThresholdAndCountsInTheQuorum() public {
        ShiftTimelockController timelockController =
            new ShiftTimelockController(1 days, new address[](0), new address[](0), address(this));
        ShiftGovernor governor = new ShiftGovernor(address(membershipToken), timelockController);
        stdstore.target(address(governor)).sig(governor.proposalThreshold.selector).checked_write(10 ether);
        _seed(makeAddr("founder"), 10 ether);

        _approved(worker1, _actionRewarding(10));
        vm.warp(vm.getBlockTimestamp() + 1);

        assertEq(governor.quorum(vm.getBlockTimestamp() - 1), 10.2 ether);
        address[] memory targets = new address[](1);
        targets[0] = address(governor);
        bytes[] memory calls = new bytes[](1);
        calls[0] = abi.encodeCall(governor.setVotingDelay, (2 days));
        vm.prank(worker1);
        assertGt(governor.propose(targets, new uint256[](1), calls, "first proposal of a worker"), 0);
    }

    function testTheHoldingsCapOfASmallCommunityRefusesTheRewardAndNotTheApproval() public {
        uint256 actionId = _actionRewarding(10);
        _seed(address(0xA001), 10 ether);
        _seed(address(0xA002), 10 ether);
        _seed(address(0xA003), 10 ether);

        // The fourth member turns the cap on and holds 25%
        _approved(worker1, actionId);
        assertEq(membershipToken.balanceOf(worker1), 10 ether);

        // A second reward would be 20 of 50 tokens: 40%
        vm.warp(vm.getBlockTimestamp() + 2 hours);
        (uint256 id, address[] memory jurors) = _almostApproved(worker1, actionId);
        vm.expectEmit(address(engagements));
        emit MembershipRewardSkipped(id, worker1, 10 ether);
        vm.prank(jurors[1]);
        engagements.verify(id, true);

        _assertApproved(id);
        assertEq(membershipToken.balanceOf(worker1), 10 ether);
        assertEq(membershipToken.totalSupply(), 40 ether, "nothing was minted");
    }

    function testTheLargestRewardNeverBlocksAnApprovalOrACredit() public {
        uint256 actionId = _actionRewarding(type(uint32).max);
        vm.prank(governance);
        engagements.setVerificationAction(actionId);
        uint256 reward = uint256(type(uint32).max) * 1 ether;

        // Above the maximum supply of the token
        (uint256 id, address[] memory jurors) = _almostApproved(worker1, actionId);
        vm.expectEmit(address(engagements));
        emit MembershipRewardSkipped(id, worker1, reward);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
        _assertApproved(id);
        assertEq(engagements.engagementSbtId(id), 1);

        vm.expectEmit(address(engagements));
        emit MembershipRewardSkipped(id, jurors[0], reward);
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);
        assertTrue(engagements.verificationClaimed(id, jurors[0]));
        assertEq(membershipToken.totalSupply(), 0);
    }

    /*//////////////////////////////////////////////////////////////
          SHI-298: fraud report measured against the FINAL outcome
    //////////////////////////////////////////////////////////////*/

    bytes32 internal constant FRAUD_TOPIC = keccak256("FraudReportOutcome(uint256,uint256,address[],bool,string)");

    function _countFraudLogs(Vm.Log[] memory logs) internal pure returns (uint256 n) {
        for (uint256 i; i < logs.length; i++) if (logs[i].topics[0] == FRAUD_TOPIC) n++;
    }

    function testNoFraudReportAtFirstResolution() public {
        vm.recordLogs();
        (uint256 id,) = _approvedByFirstPanel();
        assertEq(_countFraudLogs(vm.getRecordedLogs()), 0);
        assertFalse(engagements.verificationFinalized(id));
    }

    function testFinalizeVerificationReportsOnlyVotersAgainstTheFinalOutcome() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true);
        vm.prank(jurors[1]);
        engagements.verify(id, true); // approved at 2 approvals
        vm.prank(jurors[2]);
        // jurors[2] never voted: not an offender

        assertTrue(engagements.isFinal(id));
        vm.expectEmit(true, false, false, true);
        emit VerificationFinalized(id, Types.EngagementStatus.Approved);
        engagements.finalizeVerification(id); // permissionless, no offenders so no FraudReportOutcome
        assertTrue(engagements.verificationFinalized(id));

        vm.expectRevert(Engagements.AlreadyFinalized.selector);
        engagements.finalizeVerification(id);
    }

    function testRetryOfUnsuccessfulFraudReportCountsOffenderOnce() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[2]);
        engagements.verify(id, false); // will be outvoted
        vm.prank(jurors[0]);
        engagements.verify(id, true);
        vm.prank(jurors[1]);
        engagements.verify(id, true);

        bytes4 sel = bytes4(keccak256("reportFraud(uint256,address[],string)"));
        vm.mockCallRevert(address(verifierManager), abi.encodeWithSelector(sel), "down");
        engagements.finalizeVerification(id);
        assertTrue(engagements.verificationFinalized(id));
        assertEq(engagements.incorrectVoteCount(jurors[2]), 1);

        vm.clearMockedCalls();
        vm.recordLogs();
        engagements.retryFraudReport(id);
        assertEq(_countFraudLogs(vm.getRecordedLogs()), 1, "retry emits the outcome");
        assertEq(engagements.incorrectVoteCount(jurors[2]), 1, "offender counted once");

        vm.expectRevert(Engagements.NoPendingReport.selector);
        engagements.retryFraudReport(id);
    }

    /*//////////////////////////////////////////////////////////////
           SHI-343, SHI-348: EACH PANEL KEEPS THE QUORUM OF ITS REQUEST
    //////////////////////////////////////////////////////////////*/

    function _updateQuorum(uint32 jurorsMin, uint32 panelSize) internal {
        Types.ValuableAction memory action = actionRegistry.getValuableAction(ACTION_TYPE_1);
        action.jurorsMin = jurorsMin;
        action.panelSize = panelSize;
        vm.prank(governance);
        actionRegistry.update(ACTION_TYPE_1, action);
    }

    function _drawnEngagement() internal returns (uint256 id, address[] memory jurors) {
        _eightVerifiers();
        vm.prank(worker1);
        id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        jurors = engagements.getEngagementJurors(id);
        assertEq(jurors.length, 3);
    }

    function _assertEngagementStatus(uint256 id, Types.EngagementStatus expected) internal view {
        (, , , Types.EngagementStatus status, , , , , , ) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(expected));
    }

    function _assertAppealStatus(uint256 id, Types.EngagementStatus expected) internal view {
        (, , , Types.EngagementStatus status, , , , , , ) = engagements.getAppeal(id);
        assertEq(uint8(status), uint8(expected));
    }

    function testRaisedQuorumDoesNotBlockADrawnPanelFromApproving() public {
        (uint256 id, address[] memory jurors) = _drawnEngagement();
        _updateQuorum(4, 5);

        vm.prank(jurors[0]);
        engagements.verify(id, true);
        _assertEngagementStatus(id, Types.EngagementStatus.Pending);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
        _assertEngagementStatus(id, Types.EngagementStatus.Approved);
    }

    function testRaisedQuorumDoesNotRejectADrawnPanelEarly() public {
        (uint256 id, address[] memory jurors) = _drawnEngagement();
        _updateQuorum(3, 3); // live value would reject with a single vote

        vm.prank(jurors[0]);
        engagements.verify(id, false);
        _assertEngagementStatus(id, Types.EngagementStatus.Pending);
        vm.prank(jurors[1]);
        engagements.verify(id, false);
        _assertEngagementStatus(id, Types.EngagementStatus.Rejected);
    }

    function testLoweredQuorumDoesNotApproveADrawnPanelEarly() public {
        (uint256 id, address[] memory jurors) = _drawnEngagement();
        _updateQuorum(1, 3);

        vm.prank(jurors[0]);
        engagements.verify(id, true);
        _assertEngagementStatus(id, Types.EngagementStatus.Pending);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
        _assertEngagementStatus(id, Types.EngagementStatus.Approved);
    }

    function testPanelDrawnAfterAnUpdateKeepsTheQuorumOfItsRequest() public {
        _eightVerifiers();
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _updateQuorum(4, 5); // after the submission, before the draw
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        assertEq(jurors.length, 3);

        for (uint256 i = 0; i < 2; i++) {
            _assertEngagementStatus(id, Types.EngagementStatus.Pending);
            vm.prank(jurors[i]);
            engagements.verify(id, true);
        }
        _assertEngagementStatus(id, Types.EngagementStatus.Approved);
    }

    function testQuorumUpdateDoesNotChangeADrawnAppealPanel() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);

        _updateQuorum(4, 5);
        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        _assertAppealStatus(appealId, Types.EngagementStatus.Pending);

        _updateQuorum(1, 3);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, false);
        _assertAppealStatus(appealId, Types.EngagementStatus.Pending);
        vm.prank(panel[2]);
        engagements.voteAppeal(appealId, true);
        _assertAppealStatus(appealId, Types.EngagementStatus.Approved);
        _assertEngagementStatus(id, Types.EngagementStatus.Approved);
    }

    function testAppealPanelUsesTheQuorumInForceWhenItIsFiled() public {
        uint256 id = _rejectedEngagement(); // first panel: 2 of 3
        _updateQuorum(1, 3);
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        _assertAppealStatus(appealId, Types.EngagementStatus.Approved);
    }

    function testFinalizeJudgesEachPanelByItsOwnQuorum() public {
        (uint256 id, address[] memory jurors) = _drawnEngagement();
        vm.prank(jurors[0]);
        engagements.verify(id, true); // against the final outcome
        vm.prank(jurors[1]);
        engagements.verify(id, false);
        vm.prank(jurors[2]);
        engagements.verify(id, false); // rejected 2-1 with quorum

        vm.warp(block.timestamp + 30 days);
        _updateQuorum(1, 3); // live value would need three rejections
        engagements.finalizeVerification(id);
        assertEq(engagements.incorrectVoteCount(jurors[0]), 1);
        assertEq(engagements.incorrectVoteCount(jurors[1]), 0);
    }

    function testFinalizeSurvivesAQuorumAboveThePanelSize() public {
        (uint256 id, address[] memory jurors) = _drawnEngagement();
        vm.prank(jurors[0]);
        engagements.verify(id, true);
        uint256 t0 = vm.getBlockTimestamp();
        vm.warp(t0 + 30 days);
        engagements.resolveExpired(id);
        vm.warp(t0 + 60 days);
        _updateQuorum(5, 5);

        engagements.finalizeVerification(id);
        assertTrue(engagements.verificationFinalized(id));
        assertEq(engagements.incorrectVoteCount(jurors[0]), 0, "no quorum, no offence");
    }

    function testFinalizeAnEngagementWhoseJuryWasNeverDrawn() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        uint256 t0 = vm.getBlockTimestamp();
        vm.warp(t0 + 30 days);
        engagements.resolveExpired(id);
        vm.warp(t0 + 60 days);

        engagements.finalizeVerification(id);
        assertTrue(engagements.verificationFinalized(id));
    }

    /// @dev One approval in the first panel, which then expires without a quorum
    function _expiredWithOneApproval() internal returns (uint256 id, address approver) {
        address[] memory jurors;
        (id, jurors) = _drawnEngagement();
        approver = jurors[0];
        vm.prank(approver);
        engagements.verify(id, true);
        vm.warp(vm.getBlockTimestamp() + 2 days);
        engagements.resolveExpired(id);
    }

    function testFinalizeJudgesTheAppealPanelByItsOwnQuorum() public {
        (uint256 id, address approver) = _expiredWithOneApproval(); // first panel: 2 of 3
        _updateQuorum(3, 3);
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id); // appeal panel: 3 of 3
        _updateQuorum(1, 5);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, false); // one rejection is its whole rejection quorum
        engagements.finalizeVerification(id);
        assertEq(engagements.incorrectVoteCount(approver), 1);
    }

    function testFinalizeReportsNobodyWhenTheAppealPanelMissesItsOwnQuorum() public {
        (uint256 id, address approver) = _expiredWithOneApproval(); // first panel: 2 of 3
        _updateQuorum(1, 3);
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id); // appeal panel: 1 of 3
        _updateQuorum(3, 3);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, false);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, false); // two rejections, its quorum needs three
        vm.warp(vm.getBlockTimestamp() + 2 days);
        engagements.resolveExpiredAppeal(appealId);
        engagements.finalizeVerification(id);
        assertEq(engagements.incorrectVoteCount(approver), 0);
    }

    function testApprovalsRequiredIsReadableFromTheSubmission() public {
        _eightVerifiers();
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        (, , , , , , , , , uint32 required) = engagements.engagements(id);
        assertEq(required, 2);
        _select(id);
        (, , , , , , , , , required) = engagements.engagements(id);
        assertEq(required, 2);
    }

    function testRejectionWithoutQuorumReportsNobody() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true); // partial approval, no quorum
        uint256 t0 = block.timestamp;
        vm.warp(t0 + 30 days);
        engagements.resolveExpired(id);
        vm.warp(t0 + 60 days);
        assertTrue(engagements.isFinal(id));
        engagements.finalizeVerification(id);
        assertEq(engagements.incorrectVoteCount(jurors[0]), 0, "an approver is not wrong when quorum was never reached");
    }

    function testFinalizeBeforeFinalityReverts() public {
        uint256 id = _rejectedEngagement();
        vm.expectRevert(Engagements.OutcomeNotFinal.selector);
        engagements.finalizeVerification(id);
    }

    function testOutvotedJurorVindicatedByAppealIsNotReported() public {
        _eightVerifiers();
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory first = engagements.getEngagementJurors(id);
        vm.prank(first[0]);
        engagements.verify(id, true); // right, will be vindicated
        vm.prank(first[1]);
        engagements.verify(id, false);
        vm.prank(first[2]);
        engagements.verify(id, false); // rejected 2-1

        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, true); // flipped to Approved

        vm.recordLogs();
        engagements.finalizeVerification(id);
        assertEq(_countFraudLogs(vm.getRecordedLogs()), 1, "first-panel report only; appeal panel was right");
        assertEq(engagements.incorrectVoteCount(first[0]), 0, "vindicated juror is not an offender");
        assertEq(engagements.incorrectVoteCount(first[1]), 1);
        assertEq(engagements.incorrectVoteCount(first[2]), 1);
        assertEq(engagements.incorrectVoteCount(panel[0]), 0);
    }

    function testAppealPanelJurorAgainstTheFinalOutcomeIsReported() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true); // loses
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, false);
        vm.prank(panel[2]);
        engagements.voteAppeal(appealId, false); // rejection confirmed

        engagements.finalizeVerification(id);
        assertEq(engagements.incorrectVoteCount(panel[0]), 1);
        assertEq(engagements.incorrectVoteCount(panel[1]), 0);
    }

    function testAppealLossIsFinalAndNoDoubleResolution() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);
        uint256 balBefore = membershipToken.balanceOf(worker1);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, false);
        vm.expectEmit(true, false, false, true);
        emit AppealResolved(appealId, Types.EngagementStatus.Rejected);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, false);

        (, , , Types.EngagementStatus status, , , , , , ) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Rejected));
        assertEq(membershipToken.balanceOf(worker1), balBefore);

        vm.expectRevert(Engagements.AppealAlreadyResolved.selector);
        vm.prank(panel[2]);
        engagements.voteAppeal(appealId, true);

        vm.prank(worker1);
        vm.expectRevert(Engagements.AlreadyAppealed.selector);
        engagements.submitAppeal(id, "second try");
    }

    function testAppealVoteGuards() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, worker2));
        vm.prank(worker2);
        engagements.voteAppeal(appealId, true);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        vm.expectRevert(Engagements.JurorAlreadyVoted.selector);
        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
    }

    function testExpiredAppealIsRejected() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);

        vm.expectRevert(Engagements.AppealDeadlineNotReached.selector);
        engagements.resolveExpiredAppeal(appealId);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        (, , , , , uint64 deadline, , , , ) = engagements.getAppeal(appealId);
        vm.warp(uint256(deadline) + 1);

        vm.expectRevert(Engagements.AppealDeadlinePassed.selector);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, true);

        engagements.resolveExpiredAppeal(appealId);
        (, , , Types.EngagementStatus status, , , , , , ) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Rejected));
        vm.expectRevert(Engagements.AppealAlreadyResolved.selector);
        engagements.resolveExpiredAppeal(appealId);
    }

    /*//////////////////////////////////////////////////////////////
               SHI-346: APPEALS WHOSE JURY WAS NEVER DRAWN
    //////////////////////////////////////////////////////////////*/

    function _undrawnAppeal() internal returns (uint256 id, uint256 appealId, uint256 closableAfter) {
        id = _rejectedEngagement();
        vm.prank(worker1);
        appealId = engagements.submitAppeal(id, "wrongly rejected");
        (, , , , uint64 createdAt, , , , , ) = engagements.getAppeal(appealId);
        closableAfter = uint256(createdAt) + engagements.APPEAL_WINDOW();
    }

    function testUndrawnAppealStaysOpenUntilTheWindowHasPassed() public {
        (uint256 id, uint256 appealId, uint256 closableAfter) = _undrawnAppeal();

        vm.expectRevert(Engagements.AppealPanelNotDrawn.selector);
        engagements.resolveExpiredAppeal(appealId);

        vm.warp(closableAfter);
        vm.expectRevert(Engagements.AppealPanelNotDrawn.selector);
        engagements.resolveExpiredAppeal(appealId);
        assertFalse(engagements.isFinal(id));

        vm.warp(closableAfter + 1);
        engagements.resolveExpiredAppeal(appealId);
        _assertAppealStatus(appealId, Types.EngagementStatus.Rejected);
    }

    function testAnyoneClosesAnUndrawnAppealAndTheRejectionStands() public {
        (uint256 id, uint256 appealId, uint256 closableAfter) = _undrawnAppeal();
        uint256 balBefore = membershipToken.balanceOf(worker1);
        vm.warp(closableAfter + 1);

        vm.expectEmit(address(engagements));
        emit AppealResolved(appealId, Types.EngagementStatus.Rejected);
        vm.prank(makeAddr("passer-by"));
        engagements.resolveExpiredAppeal(appealId);

        (, , , , , , address[] memory panel, , , bool resolved) = engagements.getAppeal(appealId);
        assertTrue(resolved);
        assertEq(panel.length, 0);
        _assertEngagementStatus(id, Types.EngagementStatus.Rejected);
        assertEq(membershipToken.balanceOf(worker1), balBefore, "no reward");
        assertTrue(engagements.isFinal(id));

        vm.expectRevert(Engagements.AppealAlreadyResolved.selector);
        engagements.resolveExpiredAppeal(appealId);
        vm.prank(worker1);
        vm.expectRevert(Engagements.AlreadyAppealed.selector);
        engagements.submitAppeal(id, "second try");
    }

    function testAppealPanelCanStillBeDrawnAfterTheWindow() public {
        (, uint256 appealId, uint256 closableAfter) = _undrawnAppeal();
        vm.warp(closableAfter + 1);
        _answerAppealJury(appealId);

        (, , , , , uint64 deadline, address[] memory panel, , , ) = engagements.getAppeal(appealId);
        assertEq(panel.length, 3);

        // A drawn appeal follows its own deadline, however old the appeal is.
        vm.warp(deadline);
        vm.expectRevert(Engagements.AppealDeadlineNotReached.selector);
        engagements.resolveExpiredAppeal(appealId);
        vm.warp(uint256(deadline) + 1);
        engagements.resolveExpiredAppeal(appealId);
        _assertAppealStatus(appealId, Types.EngagementStatus.Rejected);
    }

    function testNoPanelIsDrawnForAClosedAppeal() public {
        (, uint256 appealId, uint256 closableAfter) = _undrawnAppeal();
        vm.warp(closableAfter + 1);
        engagements.resolveExpiredAppeal(appealId);

        _answerAppealJury(appealId);
        (, , , , , , address[] memory panel, , , ) = engagements.getAppeal(appealId);
        assertEq(panel.length, 0);
    }

    function testClosingAnUndrawnAppealSettlesTheOriginalJury() public {
        _enableVerificationAction();
        (uint256 id, uint256 appealId, uint256 closableAfter) = _undrawnAppeal();
        address[] memory jurors = engagements.getEngagementJurors(id);

        vm.expectRevert(Engagements.OutcomeNotFinal.selector);
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);
        vm.expectRevert(Engagements.OutcomeNotFinal.selector);
        engagements.finalizeVerification(id);

        vm.warp(closableAfter + 1);
        engagements.resolveExpiredAppeal(appealId);

        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);
        assertTrue(engagements.verificationClaimed(id, jurors[0]));

        vm.recordLogs();
        engagements.finalizeVerification(id);
        assertEq(_countFraudLogs(vm.getRecordedLogs()), 0, "no appeal jurors to report");
        assertTrue(engagements.verificationFinalized(id));
    }

    function testClosingAnUndrawnAppealDoesNotMakeAnExpiryAQuorumRejection() public {
        (uint256 id, address approver) = _expiredWithOneApproval();
        vm.prank(worker1);
        uint256 appealId = engagements.submitAppeal(id, "nobody else voted");
        vm.warp(vm.getBlockTimestamp() + engagements.APPEAL_WINDOW() + 1);
        engagements.resolveExpiredAppeal(appealId);

        engagements.finalizeVerification(id);
        assertEq(engagements.incorrectVoteCount(approver), 0, "no quorum, no offence");
    }

    function testUndrawnAppealOfAnUndrawnEngagementCloses() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.warp(vm.getBlockTimestamp() + 30 days);
        engagements.resolveExpired(id);
        vm.prank(worker1);
        uint256 appealId = engagements.submitAppeal(id, "no jury was ever drawn");
        vm.warp(vm.getBlockTimestamp() + engagements.APPEAL_WINDOW() + 1);
        engagements.resolveExpiredAppeal(appealId);

        assertTrue(engagements.isFinal(id));
        engagements.finalizeVerification(id);
        assertTrue(engagements.verificationFinalized(id));
        _assertEngagementStatus(id, Types.EngagementStatus.Rejected);
    }

    /*//////////////////////////////////////////////////////////////
                  TIMEOUT / NON-PARTICIPATION (SHI-133)
    //////////////////////////////////////////////////////////////*/

    function testExpiryRecordsSilentJurorsAndKeepsRejection() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);

        vm.prank(jurors[0]);
        engagements.verify(id, true); // partial approval, quorum is 2

        (, , , , , uint64 deadline, , , , ) = engagements.getEngagement(id);
        vm.warp(uint256(deadline) + 1);

        address[] memory silent = new address[](2);
        silent[0] = jurors[1];
        silent[1] = jurors[2];
        vm.expectEmit(true, false, false, true);
        emit JurorsNonParticipation(id, silent);
        engagements.resolveExpired(id);

        (, , , Types.EngagementStatus status, , , , uint32 approvals, , ) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Rejected));
        assertEq(approvals, 1);
        assertEq(engagements.nonParticipationCount(jurors[0]), 0);
        assertEq(engagements.nonParticipationCount(jurors[1]), 1);
        assertEq(engagements.nonParticipationCount(jurors[2]), 1);
    }

    function testQuorumResolutionDoesNotRecordNonParticipation() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
        assertEq(engagements.nonParticipationCount(jurors[2]), 0);
    }

    function testAssignJurorsPathRemoved() public {
        (bool ok, ) = address(engagements).call(abi.encodeWithSignature("assignJurors(uint256,address[])", 1, new address[](1)));
        assertFalse(ok);
    }

    /*//////////////////////////////////////////////////////////////
                    REVOCATION SIDE EFFECTS (SHI-54)
    //////////////////////////////////////////////////////////////*/

    function _approvedEngagement() internal returns (uint256 id) {
        vm.prank(worker1);
        id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
    }

    function testPausedIssuanceBlocksApprovalAndResumesOnce() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true);

        vm.prank(governance);
        actionRegistry.setIssuancePaused(true);

        uint256 balance = membershipToken.balanceOf(worker1);
        vm.prank(jurors[1]);
        vm.expectRevert();
        engagements.verify(id, true);
        assertEq(engagements.engagementSbtId(id), 0, "nothing minted while paused");
        assertEq(membershipToken.balanceOf(worker1), balance, "membership mint is atomic with the SBT");

        vm.prank(governance);
        actionRegistry.setIssuancePaused(false);
        vm.prank(jurors[1]);
        engagements.verify(id, true);
        assertEq(engagements.engagementSbtId(id), 1);
        assertGt(membershipToken.balanceOf(worker1), balance);
    }

    function testOnlyIssuerRoleCanCallRegistryVerifiedIssue() public {
        vm.prank(worker1);
        vm.expectRevert();
        actionRegistry.issueVerifiedEngagement(worker1, Types.EngagementSubtype.WORK, bytes32(ACTION_TYPE_1), "");
    }

}
