// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract ParameterIntegrationTest is Test {
    CommunityRegistry public registry;
    ParamController public paramController;
    
    address public admin = address(0xAD01);
    address public user1 = address(0x101);

    /// @dev AccessManager administered by each user
    mapping(address => address) internal manager;
    
    function setUp() public {
        // SHI-286: module addresses must be contracts; give the placeholders code
        vm.etch(admin, hex"00");
        for (uint160 a = 0x1000; a <= 0x1021; a++) vm.etch(address(a), hex"00");
        vm.etch(address(0xBEEF), hex"00");
        vm.etch(address(0x1234), hex"00");
        vm.etch(address(0x5678), hex"00");
        vm.etch(address(0xABCD), hex"00");
        vm.startPrank(admin);
        paramController = new ParamController(admin);
        registry = new CommunityRegistry(address(paramController));
        paramController.setCommunityRegistry(address(registry));
        vm.stopPrank();
        manager[user1] = address(new ShiftAccessManager(user1));
    }

    /// @dev What the governance handoff does: the role moves, nothing changes in the registry
    function _handOff(address from, address to) internal {
        ShiftAccessManager am = ShiftAccessManager(manager[from]);
        vm.startPrank(from);
        am.grantRole(am.ADMIN_ROLE(), to, 0);
        am.revokeRole(am.ADMIN_ROLE(), from);
        vm.stopPrank();
    }
    
    function testUnifiedParameterManagement() public {
        // Register a community
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity(
            "Test Community", 
            "Description", 
            "ipfs://metadata", 
            0, manager[user1]
        );

        // the role moves to `admin`, which now governs
        _handOff(user1, admin);
        
        // Set governance parameters via ParamController
        vm.prank(admin);
        paramController.setGovernanceParams(communityId, 10 days, 5 days, 3 days);
        
        // Verify they're accessible through CommunityRegistry
        (uint256 debateWindow, uint256 voteWindow, uint256 executionDelay) = 
            registry.getGovernanceParameters(communityId);
            
        assertEq(debateWindow, 10 days);
        assertEq(voteWindow, 5 days);
        assertEq(executionDelay, 3 days);
        
        // Set revenue policy and backing assets
        address[] memory assets = new address[](2);
        assets[0] = address(0x1234);
        assets[1] = address(0x5678);
        
        vm.startPrank(admin);
        paramController.setRevenuePolicy(communityId, 6000, 2500); // investors up to 60%, 25% of the rest to work
        
        paramController.setUint256(communityId, paramController.FEE_ON_WITHDRAW(), 100);
        
        paramController.setAddressArray(communityId, paramController.BACKING_ASSETS(), assets);
        vm.stopPrank();
        
        (uint256 investorShareCapBps, uint256 workShareBps, uint256 feeOnWithdraw, address[] memory backingAssets) =
            registry.getEconomicParameters(communityId);

        assertEq(investorShareCapBps, 6000);
        assertEq(workShareBps, 2500);
        assertEq(feeOnWithdraw, 100);
        assertEq(backingAssets.length, 2);
        assertEq(backingAssets[0], address(0x1234));
        assertEq(backingAssets[1], address(0x5678));
    }
    
    function testParameterValidation() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity(
            "Test Community", 
            "Description", 
            "ipfs://metadata", 
            0, manager[user1]
        );

        _handOff(user1, admin);
        
        // The investor cap cannot exceed 100%
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Bps > 100%"));
        vm.prank(admin);
        paramController.setRevenuePolicy(communityId, 10_001, 5000);

        // Neither can the work share
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Bps > 100%"));
        vm.prank(admin);
        paramController.setRevenuePolicy(communityId, 5000, 10_001);

        // Both bounds are inclusive
        vm.prank(admin);
        paramController.setRevenuePolicy(communityId, 10_000, 10_000);
        (uint16 cap, uint16 work) = paramController.getRevenuePolicy(communityId);
        assertEq(cap, 10_000);
        assertEq(work, 10_000);

        // Currency objection window: 1 to 30 days
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Window out of range"));
        paramController.setCurrencyObjectionWindow(communityId, 1 days - 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Window out of range"));
        paramController.setCurrencyObjectionWindow(communityId, 30 days + 1);
        paramController.setCurrencyObjectionWindow(communityId, 30 days);
        vm.stopPrank();
        assertEq(paramController.getUint256(communityId, paramController.CURRENCY_OBJECTION_WINDOW()), 30 days);
    }
    
    function testCrossParameterConsistency() public {
        // Register multiple communities and verify parameter isolation
        vm.prank(user1);
        uint256 communityId1 = registry.registerCommunity("Community 1", "Desc1", "ipfs://1", 0, manager[user1]);
        
        address manager2 = address(new ShiftAccessManager(admin));
        vm.prank(admin);
        uint256 communityId2 = registry.registerCommunity("Community 2", "Desc2", "ipfs://2", 0, manager2);

        _handOff(user1, admin); // admin administers both, each through its own AccessManager
        
        // Set different parameters for each community
        vm.startPrank(admin);
        paramController.setGovernanceParams(communityId1, 7 days, 3 days, 2 days);
        paramController.setGovernanceParams(communityId2, 14 days, 7 days, 5 days);
        
        vm.stopPrank();
        
        // Verify isolation
        (uint256 debate1, uint256 vote1, uint256 exec1) = registry.getGovernanceParameters(communityId1);
        (uint256 debate2, uint256 vote2, uint256 exec2) = registry.getGovernanceParameters(communityId2);
        
        assertEq(debate1, 7 days);
        assertEq(vote1, 3 days);
        assertEq(exec1, 2 days);
        
        assertEq(debate2, 14 days);
        assertEq(vote2, 7 days);
        assertEq(exec2, 5 days);
        
    }
    
    function testParameterManagementViaParamController() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Test Community", "Desc", "ipfs://metadata", 0, manager[user1]);

        _handOff(user1, admin);
        
        // Verify that parameter management now happens through ParamController
        vm.prank(admin);
        paramController.setGovernanceParams(communityId, 10 days, 5 days, 2 days);
        
        // Verify parameters are accessible through CommunityRegistry
        (uint256 debateWindow, uint256 voteWindow, uint256 executionDelay) = registry.getGovernanceParameters(communityId);
        assertEq(debateWindow, 10 days);
        assertEq(voteWindow, 5 days);
        assertEq(executionDelay, 2 days);
    }

    /// @dev `admin` deployed the shared contracts: that gives it nothing in the community of user1
    function testTheInfrastructureDeployerHasNoAuthorityOverACommunity() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Community", "Desc", "ipfs://metadata", 0, manager[user1]);

        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, admin));
        vm.prank(admin);
        paramController.setGovernanceParams(communityId, 1 days, 1 days, 1 days);

        vm.prank(user1);
        paramController.setGovernanceParams(communityId, 1 days, 1 days, 1 days);
        (uint256 debateWindow, uint256 voteWindow, uint256 executionDelay) = registry.getGovernanceParameters(communityId);
        assertEq(debateWindow, 1 days);
        assertEq(voteWindow, 1 days);
        assertEq(executionDelay, 1 days);
    }

    /*//////////////////////////////////////////////////////////////
                  SHI-285: holding cap parameters
    //////////////////////////////////////////////////////////////*/

    function _governedCommunity() internal returns (uint256 communityId) {
        vm.prank(user1);
        communityId = registry.registerCommunity("Cap Community", "Desc", "ipfs://cap", 0, manager[user1]);
        _handOff(user1, admin);
    }

    function testHoldingCapDefaultsAfterInitialize() public {
        vm.prank(user1);
        uint256 communityId = registry.registerCommunity("Cap Community", "Desc", "ipfs://cap", 0, manager[user1]);
        vm.prank(user1);
        registry.initializeDefaultParameters(communityId);
        (uint16 maxShareBps, uint32 minMembers) = paramController.getHoldingCapParams(communityId);
        assertEq(maxShareBps, 3333);
        assertEq(minMembers, 4);
    }

    function testSetHoldingCapParamsValidatesRange() public {
        uint256 communityId = _governedCommunity();
        vm.startPrank(admin);
        paramController.setHoldingCapParams(communityId, 2500, 4);
        paramController.setHoldingCapParams(communityId, 4999, 10);
        (uint16 share, uint32 members) = paramController.getHoldingCapParams(communityId);
        assertEq(share, 4999);
        assertEq(members, 10);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap share out of range"));
        paramController.setHoldingCapParams(communityId, 2499, 4);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap share out of range"));
        paramController.setHoldingCapParams(communityId, 5000, 4);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap min members is zero"));
        paramController.setHoldingCapParams(communityId, 3333, 0);
        // unsatisfiable: minMembers * maxShareBps < 10000 would brick every mint and transfer
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap unsatisfiable"));
        paramController.setHoldingCapParams(communityId, 4999, 2);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap unsatisfiable"));
        paramController.setHoldingCapParams(communityId, 2500, 3);
        vm.stopPrank();
    }

    function testGenericSetUint256KeepsTheHoldingCapBounds() public {
        uint256 communityId = _governedCommunity();
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap share out of range"));
        paramController.setUint256(communityId, keccak256("MAX_VOTING_SHARE_BPS"), 10_000);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap share out of range"));
        paramController.setUint256(communityId, keccak256("MAX_VOTING_SHARE_BPS"), 2499);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap min members out of range"));
        paramController.setUint256(communityId, keccak256("CAP_MIN_MEMBERS"), uint256(type(uint32).max) + 1);
        // default share 3333 needs at least 4 members
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap unsatisfiable"));
        paramController.setUint256(communityId, keccak256("CAP_MIN_MEMBERS"), 3);
        paramController.setUint256(communityId, keccak256("CAP_MIN_MEMBERS"), 5);
        paramController.setUint256(communityId, keccak256("MAX_VOTING_SHARE_BPS"), 4000);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cap unsatisfiable"));
        paramController.setUint256(communityId, keccak256("CAP_MIN_MEMBERS"), 2);
        // zero resets to the fail-safe default
        paramController.setUint256(communityId, keccak256("CAP_MIN_MEMBERS"), 0);
        vm.stopPrank();
    }

    function testSetHoldingCapParamsUnauthorizedReverts() public {
        uint256 communityId = _governedCommunity();
        vm.prank(address(0xBAD));
        vm.expectRevert();
        paramController.setHoldingCapParams(communityId, 3333, 4);
    }
}
