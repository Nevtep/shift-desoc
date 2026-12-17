// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract CommunityRegistryTest is Test {
    CommunityRegistry public registry;
    ParamController public paramController;
    
    address public admin = address(0xAD01);
    address public user1 = address(0x101);
    address public user2 = address(0x102);
    address public moderator = address(0x201);
    address public curator = address(0x202);
    
    event CommunityRegistered(
        uint256 indexed communityId,
        string name,
        address indexed creator,
        uint256 parentCommunityId
    );
    
    event ModuleAddressUpdated(
        uint256 indexed communityId,
        bytes32 indexed moduleKey,
        address oldAddress,
        address newAddress
    );
    
    event CommunityRoleGranted(
        uint256 indexed communityId,
        address indexed user,
        bytes32 indexed role
    );
    
    event CommunityRoleRevoked(
        uint256 indexed communityId,
        address indexed user,
        bytes32 indexed role
    );
    
    event CommunityStatusChanged(
        uint256 indexed communityId,
        bool active
    );

    event CommunityMetadataURIUpdated(
        uint256 indexed communityId,
        string oldMetadataURI,
        string newMetadataURI
    );

    event CommunityParentUpdated(
        uint256 indexed communityId,
        uint256 indexed oldParentCommunityId,
        uint256 indexed newParentCommunityId
    );
    
    event CommunityParentApprovalSet(
        uint256 indexed parentCommunityId,
        uint256 indexed communityId,
        bool approved
    );
    
    function setUp() public {
        // SHI-286: module addresses must be contracts; give the placeholders code
        vm.etch(admin, hex"00");
        for (uint160 a = 0x1000; a <= 0x1024; a++) vm.etch(address(a), hex"00");
        vm.etch(address(0xBEEF), hex"00");
        vm.etch(address(0x1234), hex"00");
        vm.etch(address(0x5678), hex"00");
        vm.etch(address(0xABCD), hex"00");
        vm.startPrank(admin, admin);
        paramController = new ParamController(admin);
        registry = new CommunityRegistry(address(paramController));
        paramController.setCommunityRegistry(address(registry));
        vm.stopPrank();
    }
    
    /*//////////////////////////////////////////////////////////////
                            DEPLOYMENT TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testDeployment() public {
        assertEq(registry.nextCommunityId(), 1);
        assertEq(registry.activeCommunityCount(), 0);
    }
    
    function testDeploymentZeroAddress() public {
        ParamController testController = new ParamController(admin);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new CommunityRegistry(address(0));
    }
    
    /*//////////////////////////////////////////////////////////////
                      COMMUNITY REGISTRATION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testRegisterCommunity() public {
        vm.expectEmit(true, true, true, true);
        emit CommunityRegistered(1, "Test Community", user1, 0);
        
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity(
            "Test Community",
            "A test community",
            "ipfs://test-metadata",
            0
        );
        
        assertEq(communityId, 1);
        assertEq(registry.nextCommunityId(), 2);
        assertEq(registry.activeCommunityCount(), 1);
        
        CommunityRegistry.Community memory community = registry.getCommunity(1);
        assertEq(community.name, "Test Community");
        assertEq(community.description, "A test community");
        assertEq(community.metadataURI, "ipfs://test-metadata");
        assertTrue(community.active);
        assertEq(community.createdAt, block.timestamp);
        assertEq(community.parentCommunityId, 0);
        
        // Note: Parameters are now managed by ParamController
        // They need to be set separately via initializeDefaultParameters or ParamController directly
    }

    function testBootstrapCommunitySingleTxWiresParamsAndModules() public {
        CommunityRegistry.BootstrapParams memory bootstrapParams = CommunityRegistry.BootstrapParams({
            verifierPanelSize: 5,
            verifierMin: 3,
            maxPanelsPerEpoch: 20,
            useVPTWeighting: true,
            maxWeightPerVerifier: 1000,
            cooldownAfterFraud: 86400,
            debateWindow: 7200,
            voteWindow: 86400,
            executionDelay: 21600,
            minTreasuryBps: 1000,
            minPositionsBps: 2000,
            spilloverTarget: 1,
            spilloverSplitBpsToTreasury: 5000
        });

        CommunityRegistry.ModuleAddresses memory modules = CommunityRegistry.ModuleAddresses({
            accessManager: address(0x1000),
            membershipToken: address(0x100A),
            governor: address(0x1001),
            timelock: address(0),
            countingMultiChoice: address(0x100B),
            requestHub: address(0x1002),
            draftsManager: address(0x1003),
            engagementsManager: address(0x1004),
            valuableActionRegistry: address(0x1005),
            verifierPowerToken: address(0x1006),
            verifierElection: address(0x1007),
            verifierManager: address(0x1008),
            valuableActionSBT: address(0x1009),
            positionManager: address(0x1013),
            credentialManager: address(0x1014),
            cohortRegistry: address(0x1015),
            investmentCohortManager: address(0x1016),
            revenueRouter: address(0x1017),
            treasuryVault: address(0x1010),
            treasuryAdapter: address(0x1011),
            paramController: address(paramController),
            commerceDisputes: address(0x1018),
            marketplace: address(0x1019),
            storeCatalog: address(0x1022),
            sbtPermissions: address(0x1023),
            positionSanctions: address(0x1024),
            housingManager: address(0x1020),
            projectFactory: address(0x1021)
        });

        vm.prank(user1);
        uint256 communityId = registry.bootstrapCommunity(
            "Bootstrap Community",
            "One tx bootstrap",
            "ipfs://bootstrap",
            0,
            bootstrapParams,
            modules
        );

        assertEq(communityId, 1);
        assertTrue(registry.communityAdmins(communityId, user1));

        (
            uint256 panelSize,
            uint256 verifierMin,
            uint256 maxPanels,
            bool weighting,
            uint256 maxWeight,
            uint256 cooldown
        ) = paramController.getVerifierParams(communityId);
        assertEq(panelSize, 5);
        assertEq(verifierMin, 3);
        assertEq(maxPanels, 20);
        assertTrue(weighting);
        assertEq(maxWeight, 1000);
        assertEq(cooldown, 86400);

        (uint256 debateWindow, uint256 voteWindow, uint256 executionDelay) = paramController.getGovernanceParams(communityId);
        assertEq(debateWindow, 7200);
        assertEq(voteWindow, 86400);
        assertEq(executionDelay, 21600);

        (bool okParams,) = address(paramController).staticcall(abi.encodeWithSignature("getEligibilityParams(uint256)", communityId));
        assertFalse(okParams, "eligibility getter must not exist");

        (
            uint16 minTreasuryBps,
            uint16 minPositionsBps,
            uint8 spilloverTarget,
            uint16 spilloverSplit
        ) = paramController.getRevenuePolicy(communityId);
        assertEq(minTreasuryBps, 1000);
        assertEq(minPositionsBps, 2000);
        assertEq(spilloverTarget, 1);
        assertEq(spilloverSplit, 5000);

        CommunityRegistry.ModuleAddresses memory wired = registry.getCommunityModules(communityId);
        assertEq(wired.governor, modules.governor);
        assertEq(wired.requestHub, modules.requestHub);
        assertEq(wired.treasuryAdapter, modules.treasuryAdapter);
        assertEq(wired.paramController, modules.paramController);
    }
    
    function testRegisterCommunityEmptyName() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community name cannot be empty"));
        
        vm.prank(user1);
        registry.registerCommunity("", "Description", "ipfs://metadata", 0);
    }
    
    function testRegisterCommunityWithParent() public {
        // First create parent community
        vm.prank(user1);
        uint256 parentId = registry.registerCommunity(
            "Parent Community",
            "Parent description",
            "ipfs://parent-metadata",
            0
        );
        
        // Now create child community
        vm.prank(user2);
        uint256 childId = registry.registerCommunity(
            "Child Community",
            "Child description",
            "ipfs://child-metadata",
            parentId
        );
        
        CommunityRegistry.Community memory child = registry.getCommunity(childId);
        assertEq(child.parentCommunityId, parentId);
    }
    
    function testRegisterCommunityInactiveParent() public {
        // Create and deactivate parent community
        vm.prank(user1);
        uint256 parentId = registry.registerCommunity(
            "Parent Community",
            "Parent description",
            "ipfs://parent-metadata",
            0
        );

        vm.prank(user1);
        registry.setCommunityStatus(parentId, false);

        // Try to create child with inactive parent
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Parent community not active"));

        vm.prank(user2);
        registry.registerCommunity("Child Community", "Child description", "ipfs://child-metadata", parentId);
    }

    function testUpdateCommunityMetadataURISucceedsForTimelock() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "A test community", "ipfs://test", 0);

        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("timelock"), address(0xBEEF));

        vm.expectEmit(true, true, true, true);
        emit CommunityMetadataURIUpdated(communityId, "ipfs://test", "ipfs://updated");

        vm.prank(address(0xBEEF));
        registry.updateCommunityMetadataURI(communityId, "ipfs://updated");

        CommunityRegistry.Community memory community = registry.getCommunity(communityId);
        assertEq(community.metadataURI, "ipfs://updated");
    }

    function testUpdateCommunityMetadataURIUnauthorized() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "A test community", "ipfs://test", 0);

        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("timelock"), address(0xBEEF));

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user1));
        vm.prank(user1);
        registry.updateCommunityMetadataURI(communityId, "ipfs://updated");
    }

    function testUpdateCommunityMetadataURIMissingTimelock() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "A test community", "ipfs://test", 0);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community timelock not set"));
        vm.prank(user1);
        registry.updateCommunityMetadataURI(communityId, "ipfs://updated");
    }

    function testUpdateParentCommunitySucceedsForTimelock() public {
        vm.prank(user1);
        uint256 parentId = registry.registerCommunity("Parent", "Parent", "ipfs://parent", 0);

        vm.prank(user2);
        uint256 childId = registry.registerCommunity("Child", "Child", "ipfs://child", 0);

        vm.prank(user2);
        registry.setModuleAddress(childId, keccak256("timelock"), address(0xBEEF));

        vm.expectEmit(true, true, true, true);
        emit CommunityParentUpdated(childId, 0, parentId);

        vm.prank(address(0xBEEF));
        registry.updateParentCommunity(childId, parentId);

        CommunityRegistry.Community memory child = registry.getCommunity(childId);
        assertEq(child.parentCommunityId, parentId);
    }

    function testUpdateParentCommunityCanClearToRoot() public {
        vm.prank(user1);
        uint256 parentId = registry.registerCommunity("Parent", "Parent", "ipfs://parent", 0);

        vm.prank(user2);
        uint256 childId = registry.registerCommunity("Child", "Child", "ipfs://child", parentId);

        vm.prank(user2);
        registry.setModuleAddress(childId, keccak256("timelock"), address(0xBEEF));

        vm.prank(address(0xBEEF));
        registry.updateParentCommunity(childId, 0);

        CommunityRegistry.Community memory child = registry.getCommunity(childId);
        assertEq(child.parentCommunityId, 0);
    }

    function testUpdateParentCommunityRejectsInactiveParent() public {
        vm.prank(user1);
        uint256 parentId = registry.registerCommunity("Parent", "Parent", "ipfs://parent", 0);

        vm.prank(user2);
        uint256 childId = registry.registerCommunity("Child", "Child", "ipfs://child", 0);

        vm.prank(user1);
        registry.setCommunityStatus(parentId, false);

        vm.prank(user2);
        registry.setModuleAddress(childId, keccak256("timelock"), address(0xBEEF));

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Parent community not active"));
        vm.prank(address(0xBEEF));
        registry.updateParentCommunity(childId, parentId);
    }

    function testUpdateParentCommunityRejectsUnknownParent() public {
        vm.prank(user1);
        uint256 childId = registry.registerCommunity("Child", "Child", "ipfs://child", 0);

        vm.prank(user1);
        registry.setModuleAddress(childId, keccak256("timelock"), address(0xBEEF));

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Parent community does not exist"));
        vm.prank(address(0xBEEF));
        registry.updateParentCommunity(childId, 999);
    }

    function testUpdateParentCommunityRejectsSelfParent() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Self", "Self", "ipfs://self", 0);

        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("timelock"), address(0xBEEF));

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community cannot be its own parent"));
        vm.prank(address(0xBEEF));
        registry.updateParentCommunity(communityId, communityId);
    }

    function testUpdateParentCommunityUnauthorized() public {
        vm.prank(user1);
        uint256 parentId = registry.registerCommunity("Parent", "Parent", "ipfs://parent", 0);

        vm.prank(user2);
        uint256 childId = registry.registerCommunity("Child", "Child", "ipfs://child", 0);

        vm.prank(user2);
        registry.setModuleAddress(childId, keccak256("timelock"), address(0xBEEF));

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user2));
        vm.prank(user2);
        registry.updateParentCommunity(childId, parentId);
    }
    
    function testRegisterMultipleCommunities() public {
        vm.prank(user1);
        uint256 id1 = registry.registerCommunity("Community 1", "Desc 1", "ipfs://1", 0);
        
        vm.prank(user2);
        uint256 id2 = registry.registerCommunity("Community 2", "Desc 2", "ipfs://2", 0);
        
        assertEq(id1, 1);
        assertEq(id2, 2);
        assertEq(registry.activeCommunityCount(), 2);
        
        uint256[] memory activeCommunities = registry.getActiveCommunities();
        assertEq(activeCommunities.length, 2);
        assertEq(activeCommunities[0], 1);
        assertEq(activeCommunities[1], 2);
    }
    
    /*//////////////////////////////////////////////////////////////
                        PARAMETER MANAGEMENT TESTS
    //////////////////////////////////////////////////////////////*/
    

    
    function testParameterManagement() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        // Set parameters via ParamController
        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("timelock"), admin);
        vm.prank(admin);
        paramController.setGovernanceParams(communityId, 10 days, 5 days, 3 days);
        
        // Verify parameters are accessible through CommunityRegistry
        (uint256 debateWindow, uint256 voteWindow, uint256 executionDelay) = registry.getGovernanceParameters(communityId);
        assertEq(debateWindow, 10 days);
        assertEq(voteWindow, 5 days);
        assertEq(executionDelay, 3 days);
    }
    
    /*//////////////////////////////////////////////////////////////
                        MODULE MANAGEMENT TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testSetModuleAddress() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        address governorAddress = address(0x1234);
        
        vm.expectEmit(true, true, false, true);
        emit ModuleAddressUpdated(communityId, keccak256("governor"), address(0), governorAddress);
        
        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("governor"), governorAddress);
        
        assertEq(registry.getCommunityModules(communityId).governor, governorAddress);
    }
    
    function testSetModuleAddressUnauthorized() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user2));
        
        vm.prank(user2);
        registry.setModuleAddress(communityId, keccak256("governor"), address(0x1234));
    }
    
    function testSetModuleAddressUnknownKey() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown module key"));
        
        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("unknownModule"), address(0x1234));
    }
    
    function testSetAllModuleAddresses() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        address[] memory addresses = new address[](28);
        for (uint256 i = 0; i < 28; i++) {
            addresses[i] = address(uint160(0x1000 + i));
        }
        
        bytes32[] memory moduleKeys = new bytes32[](28);
        moduleKeys[0] = keccak256("accessManager");
        moduleKeys[1] = keccak256("membershipToken");
        moduleKeys[2] = keccak256("governor");
        moduleKeys[3] = keccak256("timelock");
        moduleKeys[4] = keccak256("countingMultiChoice");
        moduleKeys[5] = keccak256("requestHub");
        moduleKeys[6] = keccak256("draftsManager");
        moduleKeys[7] = keccak256("engagementsManager");
        moduleKeys[8] = keccak256("valuableActionRegistry");
        moduleKeys[9] = keccak256("verifierPowerToken");
        moduleKeys[10] = keccak256("verifierElection");
        moduleKeys[11] = keccak256("verifierManager");
        moduleKeys[12] = keccak256("valuableActionSBT");
        moduleKeys[13] = keccak256("positionManager");
        moduleKeys[14] = keccak256("credentialManager");
        moduleKeys[15] = keccak256("cohortRegistry");
        moduleKeys[16] = keccak256("investmentCohortManager");
        moduleKeys[17] = keccak256("revenueRouter");
        moduleKeys[18] = keccak256("treasuryVault");
        moduleKeys[19] = keccak256("treasuryAdapter");
        moduleKeys[20] = keccak256("paramController");
        moduleKeys[21] = keccak256("commerceDisputes");
        moduleKeys[22] = keccak256("marketplace");
        moduleKeys[23] = keccak256("housingManager");
        moduleKeys[24] = keccak256("projectFactory");
        moduleKeys[25] = keccak256("storeCatalog");
        moduleKeys[26] = keccak256("sbtPermissions");
        moduleKeys[27] = keccak256("positionSanctions");
        
        vm.startPrank(user1, user1);
        for (uint256 i = 0; i < 28; i++) {
            registry.setModuleAddress(communityId, moduleKeys[i], addresses[i]);
        }
        vm.stopPrank();
        
        CommunityRegistry.ModuleAddresses memory modules = registry.getCommunityModules(communityId);
        
        assertEq(modules.accessManager, addresses[0]);
        assertEq(modules.membershipToken, addresses[1]);
        assertEq(modules.governor, addresses[2]);
        assertEq(modules.timelock, addresses[3]);
        assertEq(modules.countingMultiChoice, addresses[4]);
        assertEq(modules.requestHub, addresses[5]);
        assertEq(modules.draftsManager, addresses[6]);
        assertEq(modules.engagementsManager, addresses[7]);
        assertEq(modules.valuableActionRegistry, addresses[8]);
        assertEq(modules.verifierPowerToken, addresses[9]);
        assertEq(modules.verifierElection, addresses[10]);
        assertEq(modules.verifierManager, addresses[11]);
        assertEq(modules.valuableActionSBT, addresses[12]);
        assertEq(modules.positionManager, addresses[13]);
        assertEq(modules.credentialManager, addresses[14]);
        assertEq(modules.cohortRegistry, addresses[15]);
        assertEq(modules.investmentCohortManager, addresses[16]);
        assertEq(modules.revenueRouter, addresses[17]);
        assertEq(modules.treasuryVault, addresses[18]);
        assertEq(modules.treasuryAdapter, addresses[19]);
        assertEq(modules.paramController, addresses[20]);
        assertEq(modules.commerceDisputes, addresses[21]);
        assertEq(modules.marketplace, addresses[22]);
        assertEq(modules.housingManager, addresses[23]);
        assertEq(modules.projectFactory, addresses[24]);
        assertEq(modules.storeCatalog, addresses[25]);
        assertEq(modules.sbtPermissions, addresses[26]);
        assertEq(modules.positionSanctions, addresses[27]);
    }
    
    /*//////////////////////////////////////////////////////////////
                            ROLE MANAGEMENT TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testGrantCommunityRole() public {
        vm.startPrank(user1, user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);

        vm.expectEmit(true, true, true, true);
        emit CommunityRoleGranted(communityId, moderator, registry.MODERATOR_ROLE());
        
        registry.grantCommunityRole(communityId, moderator, registry.MODERATOR_ROLE());
        vm.stopPrank();
        
        assertTrue(registry.hasRole(communityId, moderator, registry.MODERATOR_ROLE()));
        assertFalse(registry.hasRole(communityId, moderator, registry.CURATOR_ROLE()));
    }
    
    function testGrantCommunityRoleUnauthorized() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        bytes32 moderatorRole = registry.MODERATOR_ROLE();
        
        // Ensure user2 definitely does not have any admin privileges
        assertFalse(registry.communityAdmins(communityId, user2), "user2 should not be community admin");

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user2));
        vm.prank(user2);
        registry.grantCommunityRole(communityId, moderator, moderatorRole);
    }
    
    function testGrantCommunityRoleZeroAddress() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        bytes32 moderatorRole = registry.MODERATOR_ROLE();

        vm.expectRevert(Errors.ZeroAddress.selector);
        vm.prank(user1);
        registry.grantCommunityRole(communityId, address(0), moderatorRole);
    }
    
    function testGrantCommunityRoleInvalidRole() public {
        vm.startPrank(user1, user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid role"));

        registry.grantCommunityRole(communityId, moderator, keccak256("INVALID_ROLE"));
        vm.stopPrank();
    }
    
    function testRevokeCommunityRole() public {
        vm.startPrank(user1, user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        // Grant role first
        registry.grantCommunityRole(communityId, moderator, registry.MODERATOR_ROLE());
        
        assertTrue(registry.hasRole(communityId, moderator, registry.MODERATOR_ROLE()));
        
        vm.expectEmit(true, true, true, true);
        emit CommunityRoleRevoked(communityId, moderator, registry.MODERATOR_ROLE());
        
        registry.revokeCommunityRole(communityId, moderator, registry.MODERATOR_ROLE());
        vm.stopPrank();
        
        assertFalse(registry.hasRole(communityId, moderator, registry.MODERATOR_ROLE()));
    }
    
    function testMultipleRoles() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        // Grant both roles to same user
        vm.startPrank(user1, user1);
        registry.grantCommunityRole(communityId, moderator, registry.MODERATOR_ROLE());
        registry.grantCommunityRole(communityId, moderator, registry.CURATOR_ROLE());
        vm.stopPrank();
        
        assertTrue(registry.hasRole(communityId, moderator, registry.MODERATOR_ROLE()));
        assertTrue(registry.hasRole(communityId, moderator, registry.CURATOR_ROLE()));
    }
    
    /*//////////////////////////////////////////////////////////////
                          STATUS MANAGEMENT TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testSetCommunityStatus() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        assertEq(registry.activeCommunityCount(), 1);
        
        vm.expectEmit(true, false, false, true);
        emit CommunityStatusChanged(communityId, false);
        
        vm.prank(user1);
        registry.setCommunityStatus(communityId, false);
        
        assertEq(registry.activeCommunityCount(), 0);
        
        CommunityRegistry.Community memory community = registry.getCommunity(communityId);
        assertFalse(community.active);
        
        // Reactivate
        vm.prank(user1);
        registry.setCommunityStatus(communityId, true);
        
        assertEq(registry.activeCommunityCount(), 1);
    }
    
    function testSetCommunityStatusNoChange() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        uint256 countBefore = registry.activeCommunityCount();
        
        // Setting same status should not change count or emit event
        vm.prank(user1);
        registry.setCommunityStatus(communityId, true);
        
        assertEq(registry.activeCommunityCount(), countBefore);
    }
    
    /*//////////////////////////////////////////////////////////////
                       COMMUNITY RELATIONSHIPS TESTS
    //////////////////////////////////////////////////////////////*/
    
    function _parentAndChild() internal returns (uint256 parentId, uint256 childId) {
        vm.prank(user1);
        parentId = registry.registerCommunity("Parent", "Parent desc", "ipfs://parent", 0);
        vm.prank(user2);
        childId = registry.registerCommunity("Child", "Child desc", "ipfs://child", parentId);
    }

    function testAlliancesRemoved() public {
        (bool ok,) = address(registry).call(abi.encodeWithSignature("formAlliance(uint256,uint256)", 1, 2));
        assertFalse(ok, "alliances must not exist");
    }

    function testChildStartsUnapproved() public {
        (uint256 parentId, uint256 childId) = _parentAndChild();
        assertFalse(registry.parentApproved(childId));
        assertEq(registry.getCommunityRelationships(childId), parentId);
    }

    function testParentAdminApprovesAndRevokesChild() public {
        (uint256 parentId, uint256 childId) = _parentAndChild();

        vm.expectEmit(true, true, false, true, address(registry));
        emit CommunityParentApprovalSet(parentId, childId, true);
        vm.prank(user1);
        registry.setParentApproval(childId, true);
        assertTrue(registry.parentApproved(childId));

        vm.expectEmit(true, true, false, true, address(registry));
        emit CommunityParentApprovalSet(parentId, childId, false);
        vm.prank(user1);
        registry.setParentApproval(childId, false);
        assertFalse(registry.parentApproved(childId));
    }

    function testSetParentApprovalRejectsNonParentAdmin() public {
        (, uint256 childId) = _parentAndChild();
        // user2 is the child's admin, not the parent's
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user2));
        vm.prank(user2);
        registry.setParentApproval(childId, true);
    }

    function testSetParentApprovalRequiresAParentAndAnExistingCommunity() public {
        vm.prank(user1);
        uint256 rootId = registry.registerCommunity("Root", "Desc", "ipfs://root", 0);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community has no parent"));
        vm.prank(user1);
        registry.setParentApproval(rootId, true);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community does not exist"));
        registry.setParentApproval(999, true);
    }

    function testParentTimelockApprovesAfterGovernanceHandoff() public {
        (uint256 parentId, uint256 childId) = _parentAndChild();
        address timelock = address(0xBEEF);
        vm.startPrank(user1);
        registry.setModuleAddress(parentId, keccak256("timelock"), timelock);
        registry.transferCommunityAdmin(parentId, timelock);
        vm.stopPrank();

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user1));
        vm.prank(user1);
        registry.setParentApproval(childId, true);

        vm.prank(timelock);
        registry.setParentApproval(childId, true);
        assertTrue(registry.parentApproved(childId));
    }

    function testChangingParentClearsApproval() public {
        (uint256 parentId, uint256 childId) = _parentAndChild();
        vm.prank(user1);
        uint256 otherId = registry.registerCommunity("Other", "Desc", "ipfs://other", 0);
        address timelock = address(0xBEEF);
        vm.prank(user2);
        registry.setModuleAddress(childId, keccak256("timelock"), timelock);
        vm.prank(user1);
        registry.setParentApproval(childId, true);

        // re-setting the same parent is not a change
        vm.prank(timelock);
        registry.updateParentCommunity(childId, parentId);
        assertTrue(registry.parentApproved(childId));

        vm.expectEmit(true, true, false, true, address(registry));
        emit CommunityParentApprovalSet(parentId, childId, false);
        vm.prank(timelock);
        registry.updateParentCommunity(childId, otherId);
        assertFalse(registry.parentApproved(childId));

        // returning to the previous parent does not restore it
        vm.prank(timelock);
        registry.updateParentCommunity(childId, parentId);
        assertFalse(registry.parentApproved(childId));
    }
    
    /*//////////////////////////////////////////////////////////////
                             VIEW FUNCTION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testGetGovernanceParameters() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        // Set parameters first via ParamController
        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("timelock"), admin);
        vm.prank(admin);
        paramController.setGovernanceParams(communityId, 7 days, 3 days, 2 days);
        
        (uint256 debateWindow, uint256 voteWindow, uint256 executionDelay) = registry.getGovernanceParameters(communityId);
        
        assertEq(debateWindow, 7 days);
        assertEq(voteWindow, 3 days);
        assertEq(executionDelay, 2 days);
    }
    
    function testEligibilityAbiRemoved() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);

        (bool okRegistry,) = address(registry).staticcall(abi.encodeWithSignature("getEligibilityRules(uint256)", communityId));
        assertFalse(okRegistry, "registry eligibility view must not exist");

        (bool okSetter,) = address(paramController).call(
            abi.encodeWithSignature("setEligibilityParams(uint256,uint256,uint256,uint256)", communityId, 0, 0, 1e18)
        );
        assertFalse(okSetter, "eligibility setter must not exist");
    }

    function testGetEconomicParameters() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        // Set parameters first via ParamController
        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("timelock"), admin);
        vm.startPrank(admin, admin);
        paramController.setRevenuePolicy(communityId, 7000, 2000, 1, 0); // 70% treasury, 20% positions, spillover to treasury
        
        address[] memory assets = new address[](0);
        paramController.setAddressArray(communityId, paramController.BACKING_ASSETS(), assets);
        vm.stopPrank();
        
        (uint256 minTreasuryBps, uint256 minPositionsBps, uint8 spilloverTarget, uint256 splitBps, uint256 feeOnWithdraw, address[] memory backingAssets) = registry.getEconomicParameters(communityId);
        
        assertEq(minTreasuryBps, 7000); // 70% min treasury
        assertEq(minPositionsBps, 2000); // 20% min positions
        assertEq(spilloverTarget, 1); // spillover to treasury
        assertEq(splitBps, 0);
        assertEq(feeOnWithdraw, 0);
        assertEq(backingAssets.length, 0);
    }
    
    function testGetActiveCommunities() public {
        // Create multiple communities
        vm.prank(user1);
        uint256 id1 = registry.registerCommunity("Community 1", "Desc 1", "ipfs://1", 0);
        
        vm.prank(user2);
        uint256 id2 = registry.registerCommunity("Community 2", "Desc 2", "ipfs://2", 0);
        
        vm.prank(user1);
        uint256 id3 = registry.registerCommunity("Community 3", "Desc 3", "ipfs://3", 0);
        
        // Deactivate one community
        vm.prank(user2);
        registry.setCommunityStatus(id2, false);
        
        uint256[] memory activeCommunities = registry.getActiveCommunities();
        
        assertEq(activeCommunities.length, 2);
        assertEq(activeCommunities[0], id1);
        assertEq(activeCommunities[1], id3);
    }
    
    /*//////////////////////////////////////////////////////////////
                            VALIDATION TESTS
    //////////////////////////////////////////////////////////////*/
    
    function testValidateCommunityExists() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community does not exist"));
        registry.getCommunity(999);
        
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community does not exist"));
        registry.getCommunity(0);
    }
    
    function testAccessControlIntegration() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Description", "ipfs://metadata", 0);
        
        // Community creator (user1) should be able to set module addresses
        address governorAddress = address(0x1234);
        vm.prank(user1);
        registry.setModuleAddress(communityId, keccak256("governor"), governorAddress);
        
        assertEq(registry.getCommunityModules(communityId).governor, governorAddress);
    }

    function testExtensionModuleIsRegisteredAndAnnouncedForIndexers() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Ext", "d", "ipfs://x", 0);
        address invites = address(0xABCD);
        bytes32 key = keccak256("membershipInvites");

        vm.expectEmit(true, true, false, true);
        emit ModuleAddressUpdated(communityId, key, address(0), invites);
        vm.prank(user1);
        registry.setExtensionModule(communityId, key, invites);

        assertEq(registry.extensionModules(communityId, key), invites);
    }

    function testExtensionModuleRequiresCommunityAdmin() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Ext", "d", "ipfs://x", 0);

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, user2));
        vm.prank(user2);
        registry.setExtensionModule(communityId, keccak256("membershipInvites"), address(0xABCD));
    }
}
