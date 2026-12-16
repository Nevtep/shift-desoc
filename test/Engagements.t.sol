// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, console, Vm} from "forge-std/Test.sol";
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
        address communityToken;
        address paramController;
        address commerceDisputes;
        address marketplace;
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
contract EngagementsTest is Test {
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
    event JurySeedCommitted(uint256 indexed engagementId, uint64 seedBlock);
    event JurorsNonParticipation(uint256 indexed engagementId, address[] jurors);
    event EngagementRevoked(uint256 indexed engagementId, address indexed revoker);
    event EngagementRevocationEffects(
        uint256 indexed engagementId,
        address indexed participant,
        uint256 sbtTokenId,
        bool sbtClosed,
        uint256 membershipRewardIssued
    );
    event AppealResolved(uint256 indexed appealId, Types.EngagementStatus status);
    event MembershipRewardSkipped(uint256 indexed engagementId, address indexed participant, uint256 amount);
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

        bytes4[] memory managerCallerSelectors = new bytes4[](3);
            managerCallerSelectors[0] = bytes4(
                keccak256("selectJurors(uint256,uint256,uint256,bool,address)")
            );
            managerCallerSelectors[1] = bytes4(
                keccak256("reportFraud(uint256,address[],string)")
            );
            managerCallerSelectors[2] = bytes4(
                keccak256("selectJurorsExcluding(uint256,uint256,uint256,bool,address[])")
            );
        accessManager.setTargetFunctionRole(
            address(verifierManager),
            managerCallerSelectors,
            Roles.VERIFIER_MANAGER_CALLER_ROLE
        );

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
        bytes4[] memory adminSelectors = new bytes4[](2);
        adminSelectors[0] = engagements.revoke.selector;
        adminSelectors[1] = engagements.updateContracts.selector;
        accessManager.setTargetFunctionRole(address(engagements), adminSelectors, accessManager.ADMIN_ROLE());
        accessManager.grantRole(Roles.VERIFIER_MANAGER_CALLER_ROLE, address(engagements), 0);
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
                communityToken: address(0),
                paramController: address(paramController),
                commerceDisputes: address(0),
                marketplace: address(0),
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
            communityTokenReward: 50,
            investorSBTReward: 0,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 3,
            verifyWindow: 86400, // 1 day
            verifierRewardWeight: 10,
            slashVerifierBps: 500, // 5%
            cooldownPeriod: 3600, // 1 hour
            maxConcurrent: 2,
            revocable: true,
            evidenceTypes: 1,
            proposalThreshold: 1000,
            proposer: governance,
            evidenceSpecCID: "QmCodeReviewSpec",
            titleTemplate: "Code Review #{engagementId}",
            automationRules: new bytes32[](0)
        });

        uint256 actionId1 = actionRegistry.proposeValuableActionByAuthority(action1, PROPOSAL_REF_1);
        actionRegistry.activateFromGovernance(actionId1, PROPOSAL_REF_1);

        Types.ValuableAction memory action2 = Types.ValuableAction({
            membershipTokenReward: 200,
            communityTokenReward: 100,
            investorSBTReward: 10,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 3,
            panelSize: 5,
            verifyWindow: 172800, // 2 days
            verifierRewardWeight: 15,
            slashVerifierBps: 1000, // 10%
            cooldownPeriod: 86400, // 1 day
            maxConcurrent: 1,
            revocable: false,
            evidenceTypes: 3,
            proposalThreshold: 2000,
            proposer: governance,
            evidenceSpecCID: "QmDocumentationSpec",
            titleTemplate: "Documentation #{engagementId}",
            automationRules: new bytes32[](0)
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
        assertEq(engagements.getCommunityId(), COMMUNITY_ID);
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
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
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

    /// @dev Mine past the committed seed block and draw the jury (SHI-190)
    function _select(uint256 engagementId) internal {
        vm.roll(engagements.jurySeedBlock(engagementId) + 1);
        engagements.selectJurors(engagementId);
    }

    function testSubmitCommitsSeedBlockAndAssignsNoJurors() public {
        vm.expectEmit(true, false, false, true);
        emit JurySeedCommitted(1, uint64(block.number) + 2);
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);

        assertEq(engagements.jurySeedBlock(id), block.number + engagements.JUROR_SEED_DELAY());
        assertEq(engagements.getEngagementJurors(id).length, 0);
    }

    function testSelectJurorsRevertsBeforeSeedBlockMined() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Seed block not reached"));
        engagements.selectJurors(id);

        vm.roll(engagements.jurySeedBlock(id));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Seed block not reached"));
        engagements.selectJurors(id);
    }

    function testSelectJurorsIsPermissionlessAndOneShot() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.roll(engagements.jurySeedBlock(id) + 1);

        vm.prank(address(0xCAFE));
        engagements.selectJurors(id);
        assertEq(engagements.getEngagementJurors(id).length, 3);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Jurors already assigned"));
        engagements.selectJurors(id);
    }

    function testJurySeedDoesNotDependOnCallerOrCallTiming() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        uint256 snap = vm.snapshotState();
        uint256 seedBlock = engagements.jurySeedBlock(id);

        vm.roll(seedBlock + 1);
        vm.prank(address(0xA1));
        engagements.selectJurors(id);
        address[] memory first = engagements.getEngagementJurors(id);

        vm.revertToState(snap);
        vm.roll(seedBlock + 40);
        vm.prevrandao(bytes32(uint256(999)));
        vm.prank(address(0xB2));
        engagements.selectJurors(id);
        address[] memory second = engagements.getEngagementJurors(id);

        // blockhash(seedBlock) is identical in both runs, so the draw is too
        assertEq(first.length, second.length);
        for (uint256 i = 0; i < first.length; i++) assertEq(first[i], second[i]);
    }

    function testSelectJurorsRearmsWhenSeedBlockhashExpired() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        uint64 oldSeed = uint64(engagements.jurySeedBlock(id));

        vm.roll(oldSeed + 257);
        engagements.selectJurors(id);

        assertEq(engagements.getEngagementJurors(id).length, 0);
        assertEq(engagements.jurySeedBlock(id), oldSeed + 257 + 2);

        vm.roll(engagements.jurySeedBlock(id) + 1);
        engagements.selectJurors(id);
        assertEq(engagements.getEngagementJurors(id).length, 3);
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
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Action type is not active"));
        vm.prank(worker1);
        engagements.submit(ACTION_TYPE_2, EVIDENCE_CID);
    }

    function testSubmitEngagementEmptyEvidenceReverts() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Evidence CID cannot be empty"));
        vm.prank(worker1);
        engagements.submit(ACTION_TYPE_1, "");
    }

    function testSubmitEngagementRevertsWhenJurorSelectionFails() public {
        // Selection is deferred: submit succeeds, selectJurors reverts while the pool is too small
        Types.ValuableAction memory action = Types.ValuableAction({
            membershipTokenReward: 50,
            communityTokenReward: 0,
            investorSBTReward: 0,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 6,
            verifyWindow: 86400,
            verifierRewardWeight: 10,
            slashVerifierBps: 100,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            revocable: false,
            evidenceTypes: 1,
            proposalThreshold: 100,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title",
            automationRules: new bytes32[](0)
        });

        vm.startPrank(governance);
        uint256 actionId = actionRegistry.proposeValuableActionByAuthority(action, bytes32("proposal-fail-jurors"));
        actionRegistry.activateFromGovernance(actionId, bytes32("proposal-fail-jurors"));
        vm.stopPrank();

        vm.prank(worker1);
        uint256 engagementId = engagements.submit(actionId, EVIDENCE_CID);
        vm.roll(engagements.jurySeedBlock(engagementId) + 1);
        vm.expectRevert();
        engagements.selectJurors(engagementId);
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
            communityTokenReward: 0,
            investorSBTReward: 0,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 3,
            verifyWindow: 86400,
            verifierRewardWeight: 10,
            slashVerifierBps: 100,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            revocable: false,
            evidenceTypes: 1,
            proposalThreshold: 100,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title",
            automationRules: new bytes32[](0)
        });

        vm.startPrank(governance);
        uint256 actionId = actionRegistry.proposeValuableActionByAuthority(action, bytes32("proposal-max-concurrent"));
        actionRegistry.activateFromGovernance(actionId, bytes32("proposal-max-concurrent"));
        vm.stopPrank();

        vm.prank(worker1);
        uint256 firstEngagementId = engagements.submit(actionId, EVIDENCE_CID);
        _select(firstEngagementId);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Too many concurrent engagements for this action type"));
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
            communityTokenReward: 0,
            investorSBTReward: 0,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 1,
            panelSize: 3,
            verifyWindow: 86400,
            verifierRewardWeight: 10,
            slashVerifierBps: 100,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            revocable: false,
            evidenceTypes: 1,
            proposalThreshold: 100,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title",
            automationRules: new bytes32[](0)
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
        uint256 engagementId = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.roll(engagements.jurySeedBlock(engagementId) + 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InsufficientVerifiers.selector, 0, 3));
        engagements.selectJurors(engagementId);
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

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Juror already voted"));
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
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Participant is in cooldown period"));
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
            communityTokenReward: 0,
            investorSBTReward: 0,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 3,
            verifyWindow: 86400,
            verifierRewardWeight: 10,
            slashVerifierBps: 100,
            cooldownPeriod: 1,
            maxConcurrent: 1,
            revocable: false,
            evidenceTypes: 1,
            proposalThreshold: 100,
            proposer: governance,
            evidenceSpecCID: "QmSpec",
            titleTemplate: "Title",
            automationRules: new bytes32[](0)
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
        vm.roll(block.number + 3);
        engagements.selectAppealJurors(appealId);
        (, , , , , , panel, , , ) = engagements.getAppeal(appealId);
    }

    function testAppealSubmitGuards() public {
        uint256 id = _rejectedEngagement();

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, worker2));
        vm.prank(worker2);
        engagements.submitAppeal(id, "x");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Appeal reason cannot be empty"));
        vm.prank(worker1);
        engagements.submitAppeal(id, "");

        vm.prank(worker1);
        engagements.submitAppeal(id, "reason");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Engagement already appealed"));
        vm.prank(worker1);
        engagements.submitAppeal(id, "again");
    }

    function testAppealWindowCloses() public {
        uint256 id = _rejectedEngagement();
        vm.warp(block.timestamp + engagements.APPEAL_WINDOW() + 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Appeal window closed"));
        vm.prank(worker1);
        engagements.submitAppeal(id, "late");
    }

    function testCannotAppealApprovedOrPending() public {
        _eightVerifiers();
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Can only appeal rejected engagements"));
        vm.prank(worker1);
        engagements.submitAppeal(id, "x");
    }

    function testAppealPanelExcludesParticipantAndOriginalJurors() public {
        uint256 id = _rejectedEngagement();
        address[] memory original = engagements.getEngagementJurors(id);

        vm.prank(worker1);
        uint256 appealId = engagements.submitAppeal(id, "reason");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Seed block not reached"));
        engagements.selectAppealJurors(appealId);

        vm.roll(block.number + 3);
        engagements.selectAppealJurors(appealId);
        (, , , , , uint64 deadline, address[] memory panel, , , ) = engagements.getAppeal(appealId);

        assertEq(panel.length, 3);
        assertGt(deadline, block.timestamp);
        for (uint256 i = 0; i < panel.length; i++) {
            assertTrue(panel[i] != worker1);
            for (uint256 j = 0; j < original.length; j++) assertTrue(panel[i] != original[j]);
        }

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Jurors already assigned"));
        engagements.selectAppealJurors(appealId);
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
        vm.expectEmit(true, true, false, false);
        emit MembershipRewardSkipped(id, worker1, 0);
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, true);

        (, , , Types.EngagementStatus status, , , , , , bool resolved) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Approved));
        assertTrue(resolved);
        assertEq(membershipToken.balanceOf(worker1), balBefore, "reward forgone");
        assertGt(engagements.getParticipantCooldown(worker1, ACTION_TYPE_1), 0, "other effects still applied");

        // revocation reports the reward actually minted, which is zero when it was skipped over cap
        vm.expectEmit(true, true, false, true);
        emit EngagementRevocationEffects(id, worker1, 1, true, 0);
        vm.prank(governance);
        engagements.revoke(id);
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
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Verification action not active"));
        engagements.setVerificationAction(2); // proposed, never activated
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Verification action not active"));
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

        assertEq(membershipToken.balanceOf(jurors[0]), balBefore + 100);
        assertTrue(engagements.verificationClaimed(id, jurors[0]));
        assertEq(engagements.engagementSbtId(id), workerSbt, "worker data untouched");

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already claimed"));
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
            uint256 votes;
            for (uint256 i; i < panel.length && votes < 2; i++) {
                if (panel[i] == repeated) found = true;
            }
            if (found) {
                for (uint256 i; i < panel.length && votes < 2; i++) {
                    vm.prank(panel[i]);
                    engagements.verify(id2, true);
                    votes++;
                }
            }
        }
        assertTrue(found, "the same juror was drawn again");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Verification credit limit reached"));
        vm.prank(repeated);
        engagements.claimVerificationCredit(id2);

        vm.warp(block.timestamp + 31 days);
        vm.prank(repeated);
        engagements.claimVerificationCredit(id2);
    }

    function testClaimGates() public {
        (uint256 id, address[] memory jurors) = _approvedByFirstPanel();

        // feature disabled by default
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Verification credits disabled"));
        vm.prank(jurors[0]);
        engagements.claimVerificationCredit(id);

        _enableVerificationAction();

        // not a juror
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, worker2));
        vm.prank(worker2);
        engagements.claimVerificationCredit(id);

        // juror who never voted
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No matching vote"));
        vm.prank(jurors[2]);
        engagements.claimVerificationCredit(id);

        // unresolved engagement
        vm.prank(worker2);
        uint256 pending = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Outcome not final"));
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

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Outcome not final"));
        vm.prank(jurors[1]);
        engagements.claimVerificationCredit(id);

        vm.warp(block.timestamp + engagements.APPEAL_WINDOW() + 1);
        vm.prank(jurors[1]);
        engagements.claimVerificationCredit(id);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No matching vote"));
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
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No matching vote"));
        vm.prank(first[0]);
        engagements.claimVerificationCredit(id);

        vm.prank(panel[0]);
        engagements.claimVerificationCredit(id);
        assertTrue(engagements.verificationClaimed(id, panel[0]));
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

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already finalized"));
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

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No pending report"));
        engagements.retryFraudReport(id);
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
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Outcome not final"));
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

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Appeal already resolved"));
        vm.prank(panel[2]);
        engagements.voteAppeal(appealId, true);

        vm.prank(worker1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Engagement already appealed"));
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
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Juror already voted"));
        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
    }

    function testExpiredAppealIsRejected() public {
        uint256 id = _rejectedEngagement();
        (uint256 appealId, address[] memory panel) = _appealWithPanel(id);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Appeal deadline not reached"));
        engagements.resolveExpiredAppeal(appealId);

        vm.prank(panel[0]);
        engagements.voteAppeal(appealId, true);
        (, , , , , uint64 deadline, , , , ) = engagements.getAppeal(appealId);
        vm.warp(uint256(deadline) + 1);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Appeal deadline passed"));
        vm.prank(panel[1]);
        engagements.voteAppeal(appealId, true);

        engagements.resolveExpiredAppeal(appealId);
        (, , , Types.EngagementStatus status, , , , , , ) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Rejected));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Appeal already resolved"));
        engagements.resolveExpiredAppeal(appealId);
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

    function testRevokeApprovedEngagementClosesSbtAndReportsEffects() public {
        uint256 id = _approvedEngagement();
        assertEq(engagements.engagementSbtId(id), 1);
        uint256 balance = membershipToken.balanceOf(worker1);
        uint64 cooldown = engagements.getParticipantCooldown(worker1, ACTION_TYPE_1);
        uint256 active = engagements.activeEngagementCounts(worker1, ACTION_TYPE_1);

        vm.expectEmit(true, true, false, true);
        emit EngagementRevoked(id, governance);
        vm.expectEmit(true, true, false, true);
        emit EngagementRevocationEffects(id, worker1, 1, true, actionRegistry.getValuableAction(ACTION_TYPE_1).membershipTokenReward);
        vm.prank(governance);
        engagements.revoke(id);

        (, , , Types.EngagementStatus status, , , , , , bool resolved) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Revoked));
        assertTrue(resolved);
        assertEq(valuableActionSBT.endedAt(1), block.timestamp);
        // no automatic clawback, cooldown and counters untouched
        assertEq(membershipToken.balanceOf(worker1), balance);
        assertEq(engagements.getParticipantCooldown(worker1, ACTION_TYPE_1), cooldown);
        assertEq(engagements.activeEngagementCounts(worker1, ACTION_TYPE_1), active);
    }

    function testRevokeClosesTheSbtThatIssuanceUsed() public {
        uint256 id = _approvedEngagement();
        MockValuableActionSBT other = new MockValuableActionSBT();
        vm.prank(governance);
        engagements.updateContracts(address(0), address(other)); // local pointer diverges from the registry's SBT

        vm.prank(governance);
        engagements.revoke(id);
        assertEq(valuableActionSBT.endedAt(1), block.timestamp, "registry SBT closed");
        assertEq(other.endedAt(1), 0, "diverged local pointer untouched");
    }

    function testRevokeSucceedsWhenSbtCannotBeClosed() public {
        uint256 id = _approvedEngagement();
        valuableActionSBT.setFailSetEndedAt(true);
        vm.expectEmit(true, true, false, true);
        emit EngagementRevocationEffects(id, worker1, 1, false, actionRegistry.getValuableAction(ACTION_TYPE_1).membershipTokenReward);
        vm.prank(governance);
        engagements.revoke(id);
        (, , , Types.EngagementStatus status, , , , , , ) = engagements.getEngagement(id);
        assertEq(uint8(status), uint8(Types.EngagementStatus.Revoked));
    }

    function testRevokeRequiresApprovedEngagement() public {
        vm.prank(worker1);
        uint256 id = engagements.submit(ACTION_TYPE_1, EVIDENCE_CID);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Only approved engagements can be revoked"));
        vm.prank(governance);
        engagements.revoke(id);
    }

    function testRevokeTwiceReverts() public {
        uint256 id = _approvedEngagement();
        vm.prank(governance);
        engagements.revoke(id);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Only approved engagements can be revoked"));
        vm.prank(governance);
        engagements.revoke(id);
    }

    function testRevokeOnlyGovernance() public {
        uint256 id = _approvedEngagement();
        vm.expectRevert();
        vm.prank(worker2);
        engagements.revoke(id);
    }

    function testRevokeNonRevocableActionReverts() public {
        Types.ValuableAction memory action = actionRegistry.getValuableAction(ACTION_TYPE_1);
        assertTrue(action.revocable);
        action.revocable = false;
        action.maxConcurrent = 5;
        action.cooldownPeriod = 1;
        vm.startPrank(governance);
        uint256 actionId = actionRegistry.proposeValuableActionByAuthority(action, bytes32("non-revocable"));
        actionRegistry.activateFromGovernance(actionId, bytes32("non-revocable"));
        vm.stopPrank();

        vm.prank(worker1);
        uint256 id = engagements.submit(actionId, EVIDENCE_CID);
        _select(id);
        address[] memory jurors = engagements.getEngagementJurors(id);
        vm.prank(jurors[0]);
        engagements.verify(id, true);
        vm.prank(jurors[1]);
        engagements.verify(id, true);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Action type is not revocable"));
        vm.prank(governance);
        engagements.revoke(id);
    }
}
