// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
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

contract CredentialMock {
    mapping(address => bool) public isMember;

    function setMember(address who, bool value) external {
        isMember[who] = value;
    }
}

contract MembershipMock {
    mapping(address => uint256) public balanceOf;

    function setBalance(address who, uint256 amount) external {
        balanceOf[who] = amount;
    }
}

contract ParamsMock {
    mapping(uint256 => mapping(bytes32 => uint256)) internal values;

    function setUint256(uint256 communityId, bytes32 key, uint256 value) external {
        values[communityId][key] = value;
    }

    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256) {
        return values[communityId][key];
    }
}

contract ValuableActionRegistryTest is Test {
    ValuableActionRegistry registry;
    CommunityRegistryMock communityRegistry;
    ValuableActionSBT sbt;
    AccessManager accessManager;
    MembershipMock membership;
    CredentialMock credentials;
    ParamsMock params;
    
    address governance = makeAddr("governance");
    address moderator = makeAddr("moderator");
    address founder1 = makeAddr("founder1");
    address founder2 = makeAddr("founder2");
    address user = makeAddr("user");
    address requestHubModule = makeAddr("requestHub");
    
    uint256 constant COMMUNITY_ID = 1;
    bytes32 constant PROPOSAL_REF_1 = bytes32("proposal-1");
    bytes32 constant PROPOSAL_REF_2 = bytes32("proposal-2");
    bytes32 constant PROPOSAL_REF_3 = bytes32("proposal-3");
    bytes32 constant BAD_PROPOSAL_REF = bytes32("bad-proposal");
    
    // Sample ValuableAction parameters
    Types.ValuableAction sampleAction;
    
    function setUp() public {
        communityRegistry = new CommunityRegistryMock();
        membership = new MembershipMock();
        credentials = new CredentialMock();
        params = new ParamsMock();
        accessManager = new AccessManager(governance);
        registry = new ValuableActionRegistry(
            address(accessManager),
            address(communityRegistry),
            governance,
            COMMUNITY_ID
        );
        sbt = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);

        communityRegistry.setModuleAddresses(
            COMMUNITY_ID,
            CommunityRegistryMock.ModuleAddresses({
                accessManager: address(0),
                membershipToken: address(membership),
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
                credentialManager: address(credentials),
                cohortRegistry: address(0),
                investmentCohortManager: address(0),
                revenueRouter: address(0),
                treasuryVault: address(0),
                treasuryAdapter: address(0),
                paramController: address(params),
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
        bytes4[] memory registryAdminSelectors = new bytes4[](8);
        registryAdminSelectors[0] = registry.setValuableActionSBT.selector;
        registryAdminSelectors[1] = registry.setIssuancePaused.selector;
        registryAdminSelectors[2] = registry.setIssuanceModule.selector;
        registryAdminSelectors[3] = registry.setCommunityNarrowing.selector;
        registryAdminSelectors[4] = registry.setCommunityIssuanceModule.selector;
        registryAdminSelectors[5] = registry.addFounder.selector;
        registryAdminSelectors[6] = registry.proposeValuableActionByAuthority.selector;
        registryAdminSelectors[7] = registry.rejectPendingValuableAction.selector;
        accessManager.setTargetFunctionRole(address(registry), registryAdminSelectors, accessManager.ADMIN_ROLE());

        bytes4[] memory registryModeratorSelectors = new bytes4[](1);
        registryModeratorSelectors[0] = registry.setModerator.selector;
        accessManager.setTargetFunctionRole(address(registry), registryModeratorSelectors, Roles.VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE);

        bytes4[] memory registryIssuerSelectors = new bytes4[](5);
        registryIssuerSelectors[0] = registry.issueEngagement.selector;
        registryIssuerSelectors[1] = registry.issuePosition.selector;
        registryIssuerSelectors[2] = registry.issueInvestment.selector;
        registryIssuerSelectors[3] = registry.closePositionToken.selector;
        registryIssuerSelectors[4] = registry.issueRoleFromPosition.selector;
        accessManager.setTargetFunctionRole(address(registry), registryIssuerSelectors, Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE);

        bytes4[] memory sbtSelectors = new bytes4[](6);
        sbtSelectors[0] = sbt.mintEngagement.selector;
        sbtSelectors[1] = sbt.mintPosition.selector;
        sbtSelectors[2] = sbt.mintInvestment.selector;
        sbtSelectors[3] = sbt.setEndedAt.selector;
        sbtSelectors[4] = sbt.closePositionToken.selector;
        sbtSelectors[5] = sbt.updateTokenURI.selector;
        accessManager.setTargetFunctionRole(address(sbt), sbtSelectors, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        registry.setValuableActionSBT(address(sbt));
        accessManager.grantRole(Roles.VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE, governance, 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(registry), 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, requestHubModule, 0);
        registry.setIssuanceModule(requestHubModule, true);
        vm.stopPrank();
        
        // Setup sample valuable action
        sampleAction = Types.ValuableAction({
            membershipTokenReward: 100,
            investorSBTReward: 0,
            category: Types.ActionCategory.ENGAGEMENT_ONE_SHOT,
            roleTypeId: bytes32(0),
            positionPoints: 0,
            verifierPolicy: Types.VerifierPolicy.JURY,
            metadataSchemaId: bytes32("schema:work:v1"),
            jurorsMin: 2,
            panelSize: 3,
            verifyWindow: 7 days,
            verifierRewardWeight: 10,
            slashVerifierBps: 1000,
            cooldownPeriod: 1 days,
            maxConcurrent: 5,
            revocable: true,
            evidenceTypes: 1,
            proposalThreshold: 1000,
            proposer: user,
            evidenceSpecCID: "QmTestEvidenceSpec",
            titleTemplate: "Test Action: {{description}}",
            automationRules: new bytes32[](0)
        });
        
        // Setup moderators and founders
        vm.startPrank(governance);
        registry.setModerator(moderator, true);
        registry.addFounder(founder1);
        registry.addFounder(founder2);
        vm.stopPrank();
    }
    
    function testConstructor() public view {
        assertTrue(registry.isModerator(governance)); // Governance is initial moderator
        assertEq(registry.lastId(), 0);
    }
    
    function testConstructorZeroAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new ValuableActionRegistry(address(0), address(communityRegistry), governance, COMMUNITY_ID);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new ValuableActionRegistry(address(accessManager), address(0), governance, COMMUNITY_ID);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new ValuableActionRegistry(address(accessManager), address(communityRegistry), address(0), COMMUNITY_ID);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
        new ValuableActionRegistry(address(accessManager), address(communityRegistry), governance, 0);
    }
    
    function testSetModerator() public {
        address newModerator = makeAddr("newModerator");
        
        vm.startPrank(governance);
        
        vm.expectEmit(true, true, false, true);
        emit ValuableActionRegistry.ModeratorUpdated(newModerator, true, governance);
        
        registry.setModerator(newModerator, true);
        assertTrue(registry.isModerator(newModerator));
        
        // Remove moderator status
        registry.setModerator(newModerator, false);
        assertFalse(registry.isModerator(newModerator));
        
        vm.stopPrank();
    }
    
    function testSetModeratorUnauthorized() public {
        vm.startPrank(user);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        registry.setModerator(moderator, true);
        vm.stopPrank();
    }
    
    function testSetModeratorZeroAddress() public {
        vm.startPrank(governance);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.setModerator(address(0), true);
        vm.stopPrank();
    }
    
    function testAddFounder() public {
        address newFounder = makeAddr("newFounder");
        uint256 communityId = COMMUNITY_ID;

        address[] memory foundersBefore = registry.getCommunityFounders();
        uint256 lengthBefore = foundersBefore.length;
        
        vm.startPrank(governance);
        registry.addFounder(newFounder);
        
        // Check founder was added to whitelist and list
        assertTrue(registry.founderWhitelist(newFounder));
        address[] memory founders = registry.getCommunityFounders();
        assertEq(founders.length, lengthBefore + 1);
        assertEq(founders[founders.length - 1], newFounder);
        
        vm.stopPrank();
    }
    
    function testAddFounderDuplicate() public {
        // Adding same founder twice should not duplicate
        vm.startPrank(governance);
        registry.addFounder(founder1);
        
        address[] memory foundersBefore = registry.getCommunityFounders();
        uint256 lengthBefore = foundersBefore.length;
        
        registry.addFounder(founder1); // Add again
        
        address[] memory foundersAfter = registry.getCommunityFounders();
        assertEq(foundersAfter.length, lengthBefore); // No increase
        
        vm.stopPrank();
    }
    
    function testProposeValuableActionDirect() public {
        vm.startPrank(governance);
        
        vm.expectEmit(true, false, false, true);
        emit ValuableActionRegistry.ValuableActionCreated(1, sampleAction, governance);
        
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1
        );
        
        assertEq(actionId, 1);
        assertEq(registry.lastId(), 1);
        assertFalse(registry.isValuableActionActive(actionId));
        
        vm.stopPrank();
    }
    
    function testProposeValuableActionFailsWhenProposalIdUsed() public {
        vm.startPrank(governance);
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Proposal ref already used"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testActivateFromGovernance() public {
        vm.startPrank(governance);
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1
        );
        vm.stopPrank();
        
        bytes32 proposalRef = registry.pendingValuableActions(actionId);
        
        vm.startPrank(governance);
        
        vm.expectEmit(true, true, false, true);
        emit ValuableActionRegistry.ValuableActionActivated(actionId, uint256(proposalRef));
        
        registry.activateFromGovernance(actionId, proposalRef);
        
        assertTrue(registry.isValuableActionActive(actionId));
        assertEq(registry.pendingValuableActions(actionId), bytes32(0)); // Cleared
        
        vm.stopPrank();
    }
    
    function testActivateFromGovernanceInvalidProposal() public {
        vm.startPrank(governance);
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1
        );
        vm.stopPrank();
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Proposal ref mismatch"));
        registry.activateFromGovernance(actionId, BAD_PROPOSAL_REF); // Wrong proposal ref
        vm.stopPrank();
    }
    
    function testUpdateValuableAction() public {
        // Create action first
        vm.startPrank(governance);
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1
        );
        registry.activateFromGovernance(actionId, PROPOSAL_REF_1);
        vm.stopPrank();
        
        // Update as governance/timelock authority
        sampleAction.membershipTokenReward = 200;
        
        vm.startPrank(governance);
        
        vm.expectEmit(true, false, false, true);
        emit ValuableActionRegistry.ValuableActionUpdated(actionId, sampleAction, governance);
        
        registry.update(actionId, sampleAction);
        
        Types.ValuableAction memory updated = registry.getValuableAction(actionId);
        assertEq(updated.membershipTokenReward, 200);
        
        vm.stopPrank();
    }
    
    function testUpdateValuableActionUnauthorized() public {
        vm.startPrank(governance);
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1
        );
        registry.activateFromGovernance(actionId, PROPOSAL_REF_1);
        vm.stopPrank();

        vm.startPrank(user);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        registry.update(actionId, sampleAction);
        vm.stopPrank();
    }

    function testUpdateValuableActionModeratorUnauthorized() public {
        vm.startPrank(governance);
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1
        );
        registry.activateFromGovernance(actionId, PROPOSAL_REF_1);
        vm.stopPrank();

        vm.startPrank(moderator);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, moderator));
        registry.update(actionId, sampleAction);
        vm.stopPrank();
    }
    
    function testDeactivateValuableAction() public {
        vm.startPrank(governance);
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1
        );
        registry.activateFromGovernance(actionId, PROPOSAL_REF_1);
        vm.stopPrank();
        
        vm.startPrank(governance);
        
        vm.expectEmit(true, false, false, true);
        emit ValuableActionRegistry.ValuableActionDeactivated(actionId, governance);
        
        registry.deactivate(actionId);
        
        assertFalse(registry.isValuableActionActive(actionId));
        
        vm.stopPrank();
    }
    
    function testGetActiveValuableActions() public {
        // Create multiple actions
        vm.startPrank(governance);
        uint256 action1 = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        uint256 action2 = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_2);
        uint256 action3 = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_3);
        registry.activateFromGovernance(action1, PROPOSAL_REF_1);
        registry.activateFromGovernance(action2, PROPOSAL_REF_2);
        registry.activateFromGovernance(action3, PROPOSAL_REF_3);
        vm.stopPrank();
        
        // Deactivate one
        vm.startPrank(governance);
        registry.deactivate(action2);
        vm.stopPrank();
        
        uint256[] memory activeActions = registry.getActiveValuableActions();
        assertEq(activeActions.length, 2);
        
        // Check correct actions are in the list
        bool found1 = false;
        bool found3 = false;
        for (uint i = 0; i < activeActions.length; i++) {
            if (activeActions[i] == action1) found1 = true;
            if (activeActions[i] == action3) found3 = true;
        }
        assertTrue(found1);
        assertTrue(found3);
    }
    
    function testValidationMembershipTokenRewardZero() public {
        sampleAction.membershipTokenReward = 0;
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "MembershipToken reward cannot be zero"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testValidationJurorsMinZero() public {
        sampleAction.jurorsMin = 0;
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Minimum jurors cannot be zero"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testValidationPanelSizeZero() public {
        sampleAction.panelSize = 0;
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Panel size cannot be zero"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testValidationJurorsMinExceedsPanelSize() public {
        sampleAction.jurorsMin = 5;
        sampleAction.panelSize = 3;
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Minimum jurors cannot exceed panel size"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testValidationVerifyWindowZero() public {
        sampleAction.verifyWindow = 0;
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Verify window cannot be zero"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testValidationSlashRateExceeds100Percent() public {
        sampleAction.slashVerifierBps = 10001; // > 10000 (100%)
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Slash rate cannot exceed 100%"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testValidationEmptyEvidenceSpecCID() public {
        sampleAction.evidenceSpecCID = "";
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Evidence spec CID cannot be empty"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }
    
    function testValidationCooldownPeriodZero() public {
        sampleAction.cooldownPeriod = 0;
        
        vm.startPrank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cooldown period cannot be zero"));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }

    function testProposeValuableActionUnauthorized() public {
        vm.startPrank(user);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        vm.stopPrank();
    }

    function testIssueEngagementModuleOnly() public {
        vm.prank(user);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, user));
        registry.issueEngagement(user, Types.EngagementSubtype.WORK, bytes32("actionType"), hex"01");
    }

    function testIssueEngagementMintsAndEmits() public {
        bytes32 actionTypeId = bytes32("actionType");
        bytes memory metadata = hex"1234";

        vm.expectEmit(true, true, true, true);
        emit ValuableActionRegistry.EngagementIssued(user, 1, Types.EngagementSubtype.WORK, actionTypeId);

        vm.prank(requestHubModule);
        uint256 tokenId = registry.issueEngagement(user, Types.EngagementSubtype.WORK, actionTypeId, metadata);

        assertEq(tokenId, 1);
        assertEq(sbt.ownerOf(tokenId), user);
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertEq(uint8(data.kind), uint8(ValuableActionSBT.TokenKind.WORK));
    }

    function testIssuePositionMintsAndEmits() public {
        bytes32 positionTypeId = bytes32("roleType");
        bytes memory metadata = hex"cafebabe";

        vm.expectEmit(true, true, true, true);
        emit ValuableActionRegistry.PositionIssued(user, 1, positionTypeId, 10);

        vm.prank(requestHubModule);
        uint256 tokenId = registry.issuePosition(user, positionTypeId, 10, metadata);

        assertEq(tokenId, 1);
        assertEq(sbt.ownerOf(tokenId), user);
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertEq(uint8(data.kind), uint8(ValuableActionSBT.TokenKind.POSITION));
        assertEq(data.points, 10);
    }

    function testIssueInvestmentMintsAndEmits() public {
        uint256 cohortId = 1;
        bytes memory metadata = hex"deadbeef";
        vm.expectEmit(true, true, true, true);
        emit ValuableActionRegistry.InvestmentIssued(user, 1, cohortId, 5);

        vm.prank(requestHubModule);
        uint256 tokenId = registry.issueInvestment(user, cohortId, 5, metadata);

        assertEq(tokenId, 1);
        assertEq(sbt.ownerOf(tokenId), user);
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertEq(uint8(data.kind), uint8(ValuableActionSBT.TokenKind.INVESTMENT));
        assertEq(data.weight, 5);
    }

    function testClosePositionSetsEndedAt() public {
        vm.prank(requestHubModule);
        uint256 tokenId = registry.issuePosition(user, bytes32("pos"), 10, hex"00");

        vm.startPrank(governance);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, governance, 0);
        vm.stopPrank();

        vm.prank(governance);
        sbt.closePositionToken(tokenId, 1);

        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertTrue(data.endedAt > 0);
        assertEq(data.closeOutcome, 1);
    }

    function testCommunityNarrowingBlocksUnlistedModule() public {
        address unlistedModule = makeAddr("unlistedModule");

        vm.prank(governance);
        registry.setCommunityNarrowing(true);

        vm.prank(unlistedModule);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, unlistedModule));
        registry.issueEngagement(user, Types.EngagementSubtype.WORK, bytes32("actionType"), hex"01");
    }

    function testProposeValuableActionUsesImmutableCommunityScope() public {
        vm.prank(governance);
        uint256 actionId = registry.proposeValuableActionByAuthority(sampleAction, bytes32("proposal-other"));

        assertEq(registry.communityByActionId(actionId), COMMUNITY_ID);
    }

    function testCommunityNarrowingAllowsAuthorizedCommunity() public {
        vm.prank(governance);
        registry.setCommunityNarrowing(true);
        vm.prank(governance);
        registry.setCommunityIssuanceModule(requestHubModule, true);

        vm.prank(requestHubModule);
        uint256 tokenId = registry.issuePosition(user, bytes32("pos"), 1, hex"00");
        assertEq(tokenId, 1);

        assertEq(tokenId, 1);
        assertEq(sbt.ownerOf(tokenId), user);
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        assertEq(uint8(data.kind), uint8(ValuableActionSBT.TokenKind.POSITION));
        assertEq(data.points, 1);
    }
    
    function testGetValuableActionNonexistent() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidValuableAction.selector, 999));
        registry.getValuableAction(999);
    }

    // ---- SHI-238: member proposals, spam bounds, cancellation ----

    bytes32 constant CAP_KEY = keccak256("VALUABLE_ACTION_PENDING_CAP");
    bytes32 constant EXPIRY_KEY = keccak256("VALUABLE_ACTION_PENDING_EXPIRY");

    address member = makeAddr("member");
    address otherMember = makeAddr("otherMember");
    address stranger = makeAddr("stranger");

    function _asMember(address who) internal {
        credentials.setMember(who, true);
    }

    function _memberPropose(address who) internal returns (uint256 id) {
        vm.prank(who);
        id = registry.proposeValuableAction(sampleAction);
    }

    function _derivedRef(uint256 id) internal view returns (bytes32) {
        return keccak256(abi.encode(block.chainid, address(registry), id));
    }

    function testMemberProposesAndActionStaysPending() public {
        _asMember(member);

        vm.expectEmit(true, false, false, true);
        emit ValuableActionRegistry.ValuableActionCreated(1, sampleAction, member);
        uint256 id = _memberPropose(member);

        assertEq(id, 1);
        assertFalse(registry.isValuableActionActive(id));
        assertEq(registry.pendingValuableActions(id), _derivedRef(id));
        assertEq(registry.pendingProposer(id), member);
        assertEq(registry.pendingExpiresAt(id), block.timestamp + 30 days);
        assertEq(registry.pendingCountByProposer(member), 1);
    }

    function testNonMemberCannotPropose() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        registry.proposeValuableAction(sampleAction);
    }

    function testInvitedMemberWithZeroTokensProposes() public {
        _asMember(member);
        assertEq(membership.balanceOf(member), 0);
        uint256 id = _memberPropose(member);
        assertEq(registry.pendingProposer(id), member);
    }

    function testTokenHolderWithoutMemberCredentialCannotPropose() public {
        membership.setBalance(stranger, 1_000e18);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        registry.proposeValuableAction(sampleAction);
    }

    function testRevokedMemberCannotProposeButCanCancelOwnPending() public {
        _asMember(member);
        uint256 id = _memberPropose(member);

        credentials.setMember(member, false);

        vm.prank(member);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, member));
        registry.proposeValuableAction(sampleAction);

        vm.prank(member);
        registry.cancelPendingValuableAction(id);
        assertEq(registry.pendingCountByProposer(member), 0);
        assertEq(registry.pendingProposer(id), address(0));
    }

    function testRevokedMemberPendingStillExpiresForAnyone() public {
        _asMember(member);
        uint256 id = _memberPropose(member);
        credentials.setMember(member, false);
        vm.warp(block.timestamp + 30 days);
        vm.prank(stranger);
        registry.cancelPendingValuableAction(id);
        assertEq(registry.pendingCountByProposer(member), 0);
    }

    function testProposeRejectsValueSoItIsNonPayable() public {
        _asMember(member);
        vm.deal(member, 1 ether);
        vm.prank(member);
        (bool ok,) = address(registry).call{value: 1}(
            abi.encodeCall(registry.proposeValuableAction, (sampleAction))
        );
        assertFalse(ok);
    }

    function testPendingCapDefaultsToThreePerProposer() public {
        _asMember(member);
        _memberPropose(member);
        _memberPropose(member);
        _memberPropose(member);

        vm.prank(member);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Pending cap reached"));
        registry.proposeValuableAction(sampleAction);

        _asMember(otherMember);
        _memberPropose(otherMember);
    }

    function testPendingCapIsReadFromParamController() public {
        params.setUint256(COMMUNITY_ID, CAP_KEY, 1);
        _asMember(member);
        _memberPropose(member);

        vm.prank(member);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Pending cap reached"));
        registry.proposeValuableAction(sampleAction);
    }

    function testPendingExpiryIsReadFromParamController() public {
        params.setUint256(COMMUNITY_ID, EXPIRY_KEY, 2 days);
        _asMember(member);
        uint256 id = _memberPropose(member);
        assertEq(registry.pendingExpiresAt(id), block.timestamp + 2 days);
    }

    function testProposerCancelsOwnPendingAnytime() public {
        _asMember(member);
        uint256 id = _memberPropose(member);

        vm.expectEmit(true, true, false, true);
        emit ValuableActionRegistry.ValuableActionPendingCancelled(id, member);
        vm.prank(member);
        registry.cancelPendingValuableAction(id);

        assertEq(registry.pendingValuableActions(id), bytes32(0));
        assertEq(registry.pendingCountByProposer(member), 0);
        assertFalse(registry.isValuableActionActive(id));
        assertTrue(registry.proposalRefUsed(_derivedRef(id)));
        _memberPropose(member);
    }

    function testStrangerCannotCancelBeforeExpiry() public {
        _asMember(member);
        uint256 id = _memberPropose(member);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        registry.cancelPendingValuableAction(id);
    }

    function testAnyoneCancelsAfterExpiry() public {
        _asMember(member);
        uint256 id = _memberPropose(member);
        vm.warp(block.timestamp + 30 days);

        vm.expectEmit(true, true, false, true);
        emit ValuableActionRegistry.ValuableActionPendingCancelled(id, stranger);
        vm.prank(stranger);
        registry.cancelPendingValuableAction(id);

        assertEq(registry.pendingValuableActions(id), bytes32(0));
        assertEq(registry.pendingCountByProposer(member), 0);
    }

    function testCancelRevertsWhenNotPending() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not pending"));
        registry.cancelPendingValuableAction(1);

        _asMember(member);
        uint256 id = _memberPropose(member);
        vm.prank(governance);
        registry.activateFromGovernance(id, _derivedRef(id));
        vm.prank(member);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not pending"));
        registry.cancelPendingValuableAction(id);
    }

    function testActivationRevertsOnceExpired() public {
        _asMember(member);
        uint256 id = _memberPropose(member);
        vm.warp(block.timestamp + 30 days);

        vm.prank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Pending action expired"));
        registry.activateFromGovernance(id, _derivedRef(id));
    }

    function testActivationBeforeExpiryFreesProposerSlot() public {
        _asMember(member);
        uint256 id = _memberPropose(member);
        vm.warp(block.timestamp + 30 days - 1);

        vm.prank(governance);
        registry.activateFromGovernance(id, _derivedRef(id));

        assertTrue(registry.isValuableActionActive(id));
        assertEq(registry.pendingCountByProposer(member), 0);
        assertEq(registry.pendingProposer(id), address(0));
        assertEq(registry.pendingExpiresAt(id), 0);
    }

    function testGovernanceRejectsPendingBeforeExpiry() public {
        _asMember(member);
        uint256 id = _memberPropose(member);

        vm.expectEmit(true, true, false, true);
        emit ValuableActionRegistry.ValuableActionPendingRejected(id, governance);
        vm.prank(governance);
        registry.rejectPendingValuableAction(id);

        assertEq(registry.pendingValuableActions(id), bytes32(0));
        assertEq(registry.pendingCountByProposer(member), 0);
        assertFalse(registry.isValuableActionActive(id));
    }

    function testRejectIsRestricted() public {
        _asMember(member);
        uint256 id = _memberPropose(member);

        vm.prank(member);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, member));
        registry.rejectPendingValuableAction(id);
    }

    function testRejectRevertsWhenNotPending() public {
        vm.prank(governance);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not pending"));
        registry.rejectPendingValuableAction(1);
    }

    function testAuthorityPathBypassesMemberCheckCapAndExpiry() public {
        vm.startPrank(governance);
        for (uint256 i = 0; i < 5; i++) {
            registry.proposeValuableActionByAuthority(sampleAction, bytes32(uint256(100 + i)));
        }
        vm.stopPrank();
        assertEq(registry.pendingProposer(1), address(0));
        assertEq(registry.pendingExpiresAt(1), 0);

        vm.warp(block.timestamp + 365 days);
        vm.prank(governance);
        registry.activateFromGovernance(1, bytes32(uint256(100)));
        assertTrue(registry.isValuableActionActive(1));
    }

    function testAuthorityPathIsRestricted() public {
        _asMember(member);
        vm.prank(member);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, member));
        registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
    }

    // ---- SHI-241: member proposals derive the ref on-chain ----

    function testMemberRefIsDerivedFromChainRegistryAndId() public {
        _asMember(member);
        uint256 id = _memberPropose(member);
        bytes32 expected = keccak256(abi.encode(block.chainid, address(registry), id));
        assertEq(registry.pendingValuableActions(id), expected);
        assertTrue(registry.proposalRefUsed(expected));
    }

    function testTwoMembersWithIdenticalParamsBothSucceedWithDistinctRefs() public {
        _asMember(member);
        _asMember(otherMember);
        uint256 id1 = _memberPropose(member);
        uint256 id2 = _memberPropose(otherMember);
        assertTrue(id1 != id2);
        assertTrue(registry.pendingValuableActions(id1) != registry.pendingValuableActions(id2));
    }

    function testMemberCannotBlockAuthorityOrBootstrapRef() public {
        _asMember(member);
        _memberPropose(member);
        // Authority refs are caller-chosen; no member-controlled input can occupy them.
        vm.prank(governance);
        uint256 id = registry.proposeValuableActionByAuthority(sampleAction, PROPOSAL_REF_1);
        assertEq(registry.pendingValuableActions(id), PROPOSAL_REF_1);
    }

    function testActivationUsesDerivedRefFromPendingGetter() public {
        _asMember(member);
        uint256 id = _memberPropose(member);
        bytes32 ref = registry.pendingValuableActions(id);
        vm.prank(governance);
        registry.activateFromGovernance(id, ref);
        assertTrue(registry.isValuableActionActive(id));
    }

    function testMemberProposalRevertsIfAuthorityPreRegisteredItsDerivedRef() public {
        _asMember(member);
        // The authority takes id 1 with the ref a member proposal would derive for id 2
        bytes32 future = keccak256(abi.encode(block.chainid, address(registry), uint256(2)));
        vm.prank(governance);
        registry.proposeValuableActionByAuthority(sampleAction, future);

        vm.prank(member);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Proposal ref already used"));
        registry.proposeValuableAction(sampleAction);
    }
}
