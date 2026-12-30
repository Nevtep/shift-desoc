// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Module replacement and validation, reserved extension keys. Authority is in CommunityAuthority.t.sol.
contract CommunityRegistryModulesTest is Test {
    CommunityRegistry registry;
    ParamController paramController;

    address deployer = address(0x1);
    address creatorA = address(0xA1);
    address module = address(0x4242);

    uint256 idA;

    function setUp() public {
        vm.startPrank(deployer, deployer);
        paramController = new ParamController(deployer);
        registry = new CommunityRegistry(address(paramController));
        paramController.setCommunityRegistry(address(registry));
        vm.stopPrank();

        address manager = address(new ShiftAccessManager(creatorA));
        vm.prank(creatorA);
        idA = registry.registerCommunity("A", "a", "ipfs://a", 0, manager);

        vm.etch(module, hex"00");
    }

    function _keys() internal pure returns (bytes32[26] memory k) {
        k = [
            keccak256("accessManager"), keccak256("membershipToken"), keccak256("governor"), keccak256("timelock"),
            keccak256("countingMultiChoice"), keccak256("requestHub"), keccak256("draftsManager"),
            keccak256("engagementsManager"), keccak256("valuableActionRegistry"), keccak256("verifierPowerToken"),
            keccak256("verifierElection"), keccak256("verifierManager"), keccak256("valuableActionSBT"),
            keccak256("positionManager"), keccak256("credentialManager"), keccak256("cohortRegistry"),
            keccak256("investmentCohortManager"), keccak256("revenueRouter"), keccak256("treasuryVault"),
            keccak256("treasuryAdapter"), keccak256("paramController"),
            keccak256("commerceDisputes"), keccak256("marketplace"), keccak256("housingManager"),
            keccak256("projectFactory"), keccak256("storeCatalog")
        ];
    }

    /*---------------------------- module replacement (SHI-284 S8) ----------------------------*/

    function testFundModulesAreReplacedByRepointingTheKey() public {
        address oldMarketplace = address(0x4301);
        address newMarketplace = address(0x4302);
        address oldRouter = address(0x4401);
        address newRouter = address(0x4402);
        vm.etch(oldMarketplace, hex"00");
        vm.etch(newMarketplace, hex"00");
        vm.etch(oldRouter, hex"00");
        vm.etch(newRouter, hex"00");

        vm.startPrank(creatorA);
        registry.setModuleAddress(idA, keccak256("marketplace"), oldMarketplace);
        registry.setModuleAddress(idA, keccak256("revenueRouter"), oldRouter);

        registry.setModuleAddress(idA, keccak256("marketplace"), newMarketplace);
        registry.setModuleAddress(idA, keccak256("revenueRouter"), newRouter);
        vm.stopPrank();

        CommunityRegistry.ModuleAddresses memory m = registry.getCommunityModules(idA);
        assertEq(m.marketplace, newMarketplace);
        assertEq(m.revenueRouter, newRouter);
    }

    /*---------------------------- one AccessManager per community (SHI-441 S11) ----------------------------*/

    function testAnAccessManagerBelongsToOneCommunity() public {
        address managerA = registry.getCommunityModules(idA).accessManager;
        bytes memory taken = abi.encodeWithSelector(Errors.InvalidInput.selector, "AccessManager of another community");
        CommunityRegistry.ModuleAddresses memory batch;
        batch.accessManager = managerA;

        // creatorA is admin in both, so only the uniqueness rule can stop it
        vm.startPrank(creatorA);
        vm.expectRevert(taken);
        registry.registerCommunity("B", "b", "ipfs://b", 0, managerA);

        uint256 idB = registry.registerCommunity("B", "b", "ipfs://b", 0, address(new ShiftAccessManager(creatorA)));
        vm.expectRevert(taken);
        registry.setModuleAddress(idB, keccak256("accessManager"), managerA);
        vm.expectRevert(taken);
        registry.setModuleAddresses(idB, batch);
        vm.stopPrank();
    }

    function testNobodyCanTakeAnAccessManagerBeforeItsCommunityIsRegistered() public {
        address manager = address(new ShiftAccessManager(creatorA));

        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(0xBAD)));
        registry.registerCommunity("B", "b", "ipfs://b", 0, manager);

        vm.prank(creatorA);
        uint256 idB = registry.registerCommunity("B", "b", "ipfs://b", 0, manager);
        assertEq(registry.getCommunityModules(idB).accessManager, manager);
    }

    function testAReplacedAccessManagerIsFreeAgain() public {
        address first = registry.getCommunityModules(idA).accessManager;
        address second = address(new ShiftAccessManager(creatorA));
        CommunityRegistry.ModuleAddresses memory batch;
        batch.accessManager = address(new ShiftAccessManager(creatorA));

        vm.startPrank(creatorA);
        registry.setModuleAddress(idA, keccak256("accessManager"), first); // its own one again is not a conflict
        registry.setModuleAddress(idA, keccak256("accessManager"), second);
        uint256 idB = registry.registerCommunity("B", "b", "ipfs://b", 0, first);
        registry.setModuleAddresses(idA, batch);
        registry.setModuleAddress(idB, keccak256("accessManager"), second);
        vm.stopPrank();

        assertEq(registry.getCommunityModules(idA).accessManager, batch.accessManager);
        assertEq(registry.getCommunityModules(idB).accessManager, second);
    }

    /*---------------------------- module validation ---------------------------*/

    function testSetModuleAddressRejectsZeroAndNoCode() public {
        vm.startPrank(creatorA);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.setModuleAddress(idA, keccak256("marketplace"), address(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Module has no code"));
        registry.setModuleAddress(idA, keccak256("marketplace"), address(0xBEEF));
        vm.stopPrank();
    }

    function testTreasuryVaultMayBeEoaButNotZero() public {
        vm.startPrank(creatorA);
        registry.setModuleAddress(idA, keccak256("treasuryVault"), address(0xBEEF));
        assertEq(registry.getCommunityModules(idA).treasuryVault, address(0xBEEF));
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.setModuleAddress(idA, keccak256("treasuryVault"), address(0));
        vm.stopPrank();
    }

    function testBatchRejectsNoCodeButKeepsZeroMeansUnchanged() public {
        CommunityRegistry.ModuleAddresses memory m;
        m.marketplace = address(0xBEEF);
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Module has no code"));
        registry.setModuleAddresses(idA, m);

        m.marketplace = module;
        vm.prank(creatorA);
        registry.setModuleAddresses(idA, m);
        assertEq(registry.getCommunityModules(idA).marketplace, module);

        CommunityRegistry.ModuleAddresses memory last;
        last.projectFactory = address(0xBEEF);
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Module has no code"));
        registry.setModuleAddresses(idA, last);

        CommunityRegistry.ModuleAddresses memory empty;
        vm.prank(creatorA);
        registry.setModuleAddresses(idA, empty);
        assertEq(registry.getCommunityModules(idA).marketplace, module);
    }

    function testExtensionModuleRejectsZeroNoCodeAndEveryFixedKey() public {
        bytes32[26] memory keys = _keys();
        vm.startPrank(creatorA);
        for (uint256 i; i < keys.length; i++) {
            // accepted by setModuleAddress (treasuryVault is code-exempt, all fit with code)
            if (keys[i] != keccak256("accessManager")) registry.setModuleAddress(idA, keys[i], module);
            vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Reserved module key"));
            registry.setExtensionModule(idA, keys[i], module);
        }
        bytes32 custom = keccak256("membershipInvites");
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown module key"));
        registry.setModuleAddress(idA, custom, module);
        registry.setExtensionModule(idA, custom, module);
        assertEq(registry.extensionModules(idA, custom), module);

        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.setExtensionModule(idA, custom, address(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Module has no code"));
        registry.setExtensionModule(idA, custom, address(0xBEEF));
        vm.stopPrank();
    }

    /*------------------------------ module upgrade ------------------------------*/

    function testRepointModuleAsAdminKeepsOldState() public {
        address v2 = address(0x4343);
        vm.etch(v2, hex"00");
        vm.startPrank(creatorA);
        registry.setModuleAddress(idA, keccak256("marketplace"), module);
        registry.setModuleAddress(idA, keccak256("marketplace"), v2);
        vm.stopPrank();
        assertEq(registry.getCommunityModules(idA).marketplace, v2);
    }
}
