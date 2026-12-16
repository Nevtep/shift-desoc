// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice SHI-286: per-community admin handoff, module address validation, reserved extension keys.
contract CommunityRegistryAdminTest is Test {
    CommunityRegistry registry;
    ParamController paramController;

    address deployer = address(0x1);
    address creatorA = address(0xA1);
    address creatorB = address(0xB1);
    address other = address(0xC1);
    address timelock = address(0x71);
    address module = address(0x4242);

    uint256 idA;
    uint256 idB;

    event CommunityAdminGranted(uint256 indexed communityId, address indexed account, address indexed grantedBy);
    event CommunityAdminRevoked(uint256 indexed communityId, address indexed account, address indexed revokedBy);

    function setUp() public {
        vm.startPrank(deployer, deployer);
        paramController = new ParamController(deployer);
        registry = new CommunityRegistry(address(paramController));
        paramController.setCommunityRegistry(address(registry));
        vm.stopPrank();

        vm.prank(creatorA);
        idA = registry.registerCommunity("A", "a", "ipfs://a", 0);
        vm.prank(creatorB);
        idB = registry.registerCommunity("B", "b", "ipfs://b", 0);

        vm.etch(timelock, hex"00");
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

    function testReplacementAfterHandoffRequiresTheNewAdminOnly() public {
        address newRouter = address(0x4403);
        vm.etch(newRouter, hex"00");

        vm.startPrank(creatorA);
        registry.grantCommunityAdmin(idA, timelock);
        registry.revokeCommunityAdmin(idA, creatorA);
        vm.stopPrank();

        vm.prank(creatorA);
        vm.expectRevert();
        registry.setModuleAddress(idA, keccak256("revenueRouter"), newRouter);

        vm.prank(timelock);
        registry.setModuleAddress(idA, keccak256("revenueRouter"), newRouter);
        assertEq(registry.getCommunityModules(idA).revenueRouter, newRouter);
    }

    /// @dev Documented risk: while the creator is still admin the timelock admin can be revoked again,
    ///      so the permanent-admin removal only holds once the creator revokes itself (transferCommunityAdmin does both).
    function testCreatorCanRevokeTimelockAdminUntilItHandsOff() public {
        vm.startPrank(creatorA);
        registry.grantCommunityAdmin(idA, timelock);
        registry.revokeCommunityAdmin(idA, timelock);
        assertEq(registry.communityAdminCount(idA), 1);
        registry.transferCommunityAdmin(idA, timelock);
        vm.stopPrank();
        assertFalse(registry.communityAdmins(idA, creatorA));
        vm.prank(creatorA);
        vm.expectRevert();
        registry.grantCommunityAdmin(idA, creatorA);
    }

    /*---------------------------- admin management ----------------------------*/

    function testCreatorIsOnlyAdminAtRegistration() public {
        assertTrue(registry.communityAdmins(idA, creatorA));
        assertEq(registry.communityAdminCount(idA), 1);
        assertEq(registry.communityAdminCount(idB), 1);
    }

    function testAdminCanGrantAndRevokeWithEvents() public {
        vm.expectEmit(true, true, true, true);
        emit CommunityAdminGranted(idA, other, creatorA);
        vm.prank(creatorA);
        registry.grantCommunityAdmin(idA, other);
        assertTrue(registry.communityAdmins(idA, other));
        assertEq(registry.communityAdminCount(idA), 2);

        vm.expectEmit(true, true, true, true);
        emit CommunityAdminRevoked(idA, creatorA, other);
        vm.prank(other);
        registry.revokeCommunityAdmin(idA, creatorA);
        assertFalse(registry.communityAdmins(idA, creatorA));
        assertEq(registry.communityAdminCount(idA), 1);
    }

    function testGrantRevertsForZeroAndDuplicate() public {
        vm.startPrank(creatorA);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.grantCommunityAdmin(idA, address(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already admin"));
        registry.grantCommunityAdmin(idA, creatorA);
        vm.stopPrank();
    }

    function testCannotRevokeLastAdminNorSelfWhenAlone() public {
        vm.startPrank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Last admin"));
        registry.revokeCommunityAdmin(idA, creatorA);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not admin"));
        registry.revokeCommunityAdmin(idA, other);
        vm.stopPrank();
    }

    function testAdminCanRevokeItselfWhenAnotherExists() public {
        vm.prank(creatorA);
        registry.grantCommunityAdmin(idA, other);
        vm.prank(creatorA);
        registry.revokeCommunityAdmin(idA, creatorA);
        assertFalse(registry.communityAdmins(idA, creatorA));
        assertEq(registry.communityAdminCount(idA), 1);
    }

    function testTransferCommunityAdminIsAtomicHandoff() public {
        vm.prank(creatorA);
        registry.setModuleAddress(idA, keccak256("timelock"), timelock);

        vm.prank(creatorA);
        registry.transferCommunityAdmin(idA, timelock);

        assertTrue(registry.communityAdmins(idA, timelock));
        assertFalse(registry.communityAdmins(idA, creatorA));
        assertEq(registry.communityAdminCount(idA), 1);

        // creator lost all rights; timelock can wire modules
        vm.prank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, creatorA));
        registry.setModuleAddress(idA, keccak256("marketplace"), module);
        vm.prank(timelock);
        registry.setModuleAddress(idA, keccak256("marketplace"), module);
        assertEq(registry.getCommunityModules(idA).marketplace, module);
    }

    function testTransferToSelfOrZeroReverts() public {
        vm.startPrank(creatorA);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already admin"));
        registry.transferCommunityAdmin(idA, creatorA);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.transferCommunityAdmin(idA, address(0));
        vm.stopPrank();
    }

    function testTimelockAdminMustHaveCode() public {
        address ghost = address(0x9999);
        vm.startPrank(creatorA);
        registry.setModuleAddress(idA, keccak256("timelock"), module);
        // wire a code-less timelock bypassing validation is impossible; use the registered one
        // and check that a code-less account that equals the registered timelock cannot exist.
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Module has no code"));
        registry.setModuleAddress(idA, keccak256("timelock"), ghost);
        vm.stopPrank();
    }

    /*------------------------------- isolation -------------------------------*/

    function testNoProtocolOverrideAndCrossCommunityIsolation() public {
        address[3] memory callers = [deployer, creatorB, other];
        for (uint256 i; i < callers.length; i++) {
            vm.startPrank(callers[i], callers[i]);
            bytes memory na = abi.encodeWithSelector(Errors.NotAuthorized.selector, callers[i]);
            // creatorB is admin of B, never of A
            vm.expectRevert(na);
            registry.setModuleAddress(idA, keccak256("marketplace"), module);
            vm.expectRevert(na);
            registry.setExtensionModule(idA, keccak256("custom"), module);
            vm.expectRevert(na);
            registry.grantCommunityAdmin(idA, other);
            vm.expectRevert(na);
            registry.revokeCommunityAdmin(idA, creatorA);
            vm.expectRevert(na);
            registry.transferCommunityAdmin(idA, other);
            vm.expectRevert(na);
            registry.setCommunityStatus(idA, false);
            vm.expectRevert(na);
            registry.initializeDefaultParameters(idA);
            vm.stopPrank();
        }
    }

    function testGrantingAdminOfOneCommunityDoesNotLeak() public {
        vm.prank(creatorA);
        registry.grantCommunityAdmin(idA, other);
        assertFalse(registry.communityAdmins(idB, other));
        vm.prank(other);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, other));
        registry.setModuleAddress(idB, keccak256("marketplace"), module);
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
            registry.setModuleAddress(idA, keys[i], module);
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
