// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {RequestHub} from "contracts/modules/RequestHub.sol";
import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @notice SHI-441: whoever holds ADMIN_ROLE in the AccessManager of a community administers it, and nobody else.
///         The test contract deploys the shared contracts, like the infrastructure deployer.
contract CommunityAuthorityTest is Test {
    CommunityRegistry internal registry;
    ParamController internal params;
    ShiftAccessManager internal managerA;
    ShiftAccessManager internal managerB;

    address internal founderA = makeAddr("founderA");
    address internal founderB = makeAddr("founderB");
    address internal stranger = makeAddr("stranger");
    address internal timelock = makeAddr("timelock");
    address internal module = makeAddr("module");

    uint256 internal idA;
    uint256 internal idB;

    event ModuleAddressUpdated(
        uint256 indexed communityId, bytes32 indexed moduleKey, address oldAddress, address newAddress
    );

    function setUp() public {
        params = new ParamController(address(this));
        registry = new CommunityRegistry(address(params));
        params.setCommunityRegistry(address(registry));
        managerA = new ShiftAccessManager(founderA);
        managerB = new ShiftAccessManager(founderB);
        vm.etch(timelock, hex"00");
        vm.etch(module, hex"00");

        vm.prank(founderA);
        idA = registry.registerCommunity("A", "a", "ipfs://a", 0, address(managerA));
        vm.prank(founderB);
        idB = registry.registerCommunity("B", "b", "ipfs://b", 0, address(managerB));
    }

    /// @dev Every function that administers community `id`, with valid values. `child` is a child of `id`
    function _writes(uint256 id, uint256 child) internal view returns (address[] memory targets, bytes[] memory calls) {
        calls = new bytes[](18);
        calls[0] = abi.encodeCall(params.scheduleFeeChange, (id, ParamController.FeePeriod(1_000, 2_000, 250)));
        calls[1] = abi.encodeCall(params.setUint256, (id, "key", 1));
        calls[2] = abi.encodeCall(params.setBool, (id, "key", true));
        calls[3] = abi.encodeCall(params.setAddressArray, (id, "key", new address[](0)));
        calls[4] = abi.encodeCall(params.setVerifierParams, (id, 5, 3, 1, true, 1, 1));
        calls[5] = abi.encodeCall(params.setGovernanceParams, (id, 1, 1, 1));
        calls[6] = abi.encodeCall(params.setHoldingCapParams, (id, 3_333, 4));
        calls[7] = abi.encodeCall(params.setRevenuePolicy, (id, 5_000, 5_000));
        calls[8] = abi.encodeCall(params.setCohortParams, (id, 1));
        calls[9] = abi.encodeCall(params.setCurrencyObjectionWindow, (id, 7 days));
        calls[10] = abi.encodeCall(registry.updateCommunityMetadataURI, (id, "ipfs://new"));
        calls[11] = abi.encodeCall(registry.updateParentCommunity, (id, 0));
        calls[12] = abi.encodeCall(registry.setModuleAddress, (id, keccak256("marketplace"), module));
        CommunityRegistry.ModuleAddresses memory batch;
        batch.marketplace = module;
        calls[13] = abi.encodeCall(registry.setModuleAddresses, (id, batch));
        calls[14] = abi.encodeCall(registry.setExtensionModule, (id, "custom", module));
        calls[15] = abi.encodeCall(registry.setCommunityStatus, (id, true));
        calls[16] = abi.encodeCall(registry.setParentApproval, (child, true));
        calls[17] = abi.encodeCall(registry.initializeDefaultParameters, (id));
        targets = new address[](calls.length);
        for (uint256 i; i < calls.length; ++i) targets[i] = i < 10 ? address(params) : address(registry);
    }

    function _childOf(uint256 parent) internal returns (uint256) {
        address manager = address(new ShiftAccessManager(stranger));
        vm.prank(stranger);
        return registry.registerCommunity("Child", "c", "ipfs://c", parent, manager);
    }

    function _assertCanWrite(address caller, uint256 id, uint256 child, bool allowed) internal {
        (address[] memory targets, bytes[] memory calls) = _writes(id, child);
        for (uint256 i; i < calls.length; ++i) {
            vm.prank(caller);
            (bool ok, bytes memory returned) = targets[i].call(calls[i]);
            assertEq(ok, allowed, vm.toString(i));
            if (!allowed) assertEq(returned, abi.encodeWithSelector(Errors.NotAuthorized.selector, caller));
        }
    }

    function testTheAdminWalletWritesEverythingWithOrWithoutARegisteredTimelock() public {
        uint256 child = _childOf(idA);
        _assertCanWrite(founderA, idA, child, true);

        vm.prank(founderA);
        registry.setModuleAddress(idA, keccak256("timelock"), timelock);
        _assertCanWrite(founderA, idA, child, true);
        // being the registered timelock gives nothing without the role
        _assertCanWrite(timelock, idA, child, false);
        assertEq(params.getUint256(idA, "key"), 1);
        assertEq(registry.getCommunity(idA).metadataURI, "ipfs://new");
    }

    function testAfterTheHandoffOnlyTheNewHolderWrites() public {
        uint256 child = _childOf(idA);
        vm.startPrank(founderA);
        managerA.grantRole(Roles.ADMIN_ROLE, timelock, 0);
        managerA.revokeRole(Roles.ADMIN_ROLE, founderA);
        vm.stopPrank();

        _assertCanWrite(timelock, idA, child, true);
        _assertCanWrite(founderA, idA, child, false);
    }

    function testNobodyElseWrites() public {
        uint256 child = _childOf(idA);
        _assertCanWrite(address(this), idA, child, false); // deployed the shared contracts
        _assertCanWrite(founderB, idA, child, false); // admin of another community
        _assertCanWrite(stranger, idA, child, false); // admin of the child
        _assertCanWrite(address(managerB), idA, child, false); // relayed by the AccessManager of another community
    }

    function testAnAdminWithAnExecutionDelayCannotWriteDirectly() public {
        address delayed = makeAddr("delayed");
        vm.prank(founderA);
        managerA.grantRole(Roles.ADMIN_ROLE, delayed, 1 days);
        assertFalse(registry.hasCommunityRole(idA, Roles.ADMIN_ROLE, delayed));
        _assertCanWrite(delayed, idA, _childOf(idA), false);
    }

    function testRolesAreReadPerCommunity() public view {
        assertTrue(registry.hasCommunityRole(idA, Roles.ADMIN_ROLE, founderA));
        assertFalse(registry.hasCommunityRole(idB, Roles.ADMIN_ROLE, founderA));
        assertFalse(registry.hasCommunityRole(idA, Roles.COMMUNITY_MODERATOR_ROLE, founderA));
    }

    function testRolesOfAnUnknownCommunityCannotBeRead() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community does not exist"));
        registry.hasCommunityRole(99, Roles.ADMIN_ROLE, founderA);
    }

    // ---------------------------------------------------------------- the AccessManager of a community

    function testRegisteringRecordsTheAccessManager() public {
        ShiftAccessManager managerC = new ShiftAccessManager(founderA);
        vm.expectEmit(address(registry));
        emit ModuleAddressUpdated(3, keccak256("accessManager"), address(0), address(managerC));
        vm.prank(founderA);
        uint256 id = registry.registerCommunity("C", "c", "ipfs://c", 0, address(managerC));
        assertEq(registry.getCommunityModules(id).accessManager, address(managerC));
    }

    function testRegisteringNeedsAnAccessManagerTheCallerAdministers() public {
        vm.startPrank(founderA);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.registerCommunity("C", "c", "ipfs://c", 0, address(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Module has no code"));
        registry.registerCommunity("C", "c", "ipfs://c", 0, stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, founderA));
        registry.registerCommunity("C", "c", "ipfs://c", 0, address(managerB));

        CommunityRegistry.BootstrapParams memory p;
        CommunityRegistry.ModuleAddresses memory m;
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.bootstrapCommunity("C", "c", "ipfs://c", 0, p, m);
        m.accessManager = address(managerB);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, founderA));
        registry.bootstrapCommunity("C", "c", "ipfs://c", 0, p, m);
        vm.stopPrank();
    }

    function testReplacingTheAccessManagerNeedsTheRoleInBoth() public {
        CommunityRegistry.ModuleAddresses memory m;
        m.accessManager = address(managerB);
        bytes memory refused = abi.encodeWithSelector(Errors.NotAuthorized.selector, founderA);
        vm.startPrank(founderA);
        vm.expectRevert(refused);
        registry.setModuleAddress(idA, keccak256("accessManager"), address(managerB));
        vm.expectRevert(refused);
        registry.setModuleAddresses(idA, m);

        ShiftAccessManager next = new ShiftAccessManager(founderA);
        registry.setModuleAddress(idA, keccak256("accessManager"), address(next));
        m.accessManager = address(managerA);
        registry.setModuleAddresses(idA, m);
        vm.stopPrank();
        assertEq(registry.getCommunityModules(idA).accessManager, address(managerA));
    }

    // ---------------------------------------------------------------- moderation

    function testModeratorsAreARoleOfTheCommunity() public {
        address moderator = makeAddr("moderator");
        RequestHub hub = new RequestHub(address(registry), idA);
        vm.startPrank(founderA);
        registry.setModuleAddress(idA, keccak256("requestHub"), address(hub));
        managerA.grantRole(Roles.COMMUNITY_MODERATOR_ROLE, moderator, 0);
        vm.stopPrank();
        vm.prank(founderB);
        managerB.grantRole(Roles.COMMUNITY_MODERATOR_ROLE, stranger, 0);
        uint256 requestId = hub.createRequest(idA, "title", "cid", new string[](0));

        vm.prank(moderator);
        hub.setRequestStatus(requestId, RequestHub.Status.FROZEN);
        vm.prank(founderA);
        hub.setRequestStatus(requestId, RequestHub.Status.OPEN_DEBATE);

        address[2] memory refused = [stranger, founderB]; // moderator and admin of the other community
        for (uint256 i; i < 2; ++i) {
            vm.prank(refused[i]);
            vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, refused[i]));
            hub.setRequestStatus(requestId, RequestHub.Status.FROZEN);
        }

        // a moderator does not administer the community
        vm.prank(moderator);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, moderator));
        params.setUint256(idA, "key", 2);

        vm.prank(founderA);
        managerA.revokeRole(Roles.COMMUNITY_MODERATOR_ROLE, moderator);
        vm.prank(moderator);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, moderator));
        hub.setRequestStatus(requestId, RequestHub.Status.FROZEN);
    }
}
