// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {BootstrapCoordinator, IVerifierElectionBootstrap} from "contracts/core/BootstrapCoordinator.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Types} from "contracts/libs/Types.sol";

/// @dev Stands in for any module: accepts every call and answers "already configured" (1 or true), so in the
///      guard tests nothing but the coordinator can revert
contract AcceptingModule {
    fallback() external {
        assembly {
            mstore(0x00, 1)
            mstore(0x20, 1)
            mstore(0x40, 1)
            return(0x00, 0x60)
        }
    }
}

/// @notice Failure paths of the deployment coordinator, and the runtime defaults it writes on real modules
contract BootstrapCoordinatorGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;

    ShiftAccessManager internal am;
    BootstrapCoordinator internal coordinator;
    address internal module;
    address internal founder = makeAddr("founder");
    address internal vault = makeAddr("vault");
    address internal usdc = makeAddr("usdc");

    function setUp() public {
        am = new ShiftAccessManager(address(this));
        coordinator = new BootstrapCoordinator();
        am.grantRole(am.ADMIN_ROLE(), address(coordinator), 0);
        module = address(new AcceptingModule());
    }

    // --- access manager configuration ---

    function _selectorConfig(address target, uint256 selectors)
        internal
        pure
        returns (BootstrapCoordinator.TargetRoleConfig[] memory configs)
    {
        configs = new BootstrapCoordinator.TargetRoleConfig[](1);
        configs[0].target = target;
        configs[0].selectors = new bytes4[](selectors);
    }

    function testConfigurationNeedsAnAccessManager() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        coordinator.configureAccessManager(
            address(0), _selectorConfig(module, 1), new BootstrapCoordinator.RoleGrant[](0)
        );
    }

    function testConfigurationRejectsIncompleteEntries() public {
        BootstrapCoordinator.RoleGrant[] memory grants = new BootstrapCoordinator.RoleGrant[](0);

        vm.expectRevert(Errors.ZeroAddress.selector);
        coordinator.configureAccessManager(address(am), _selectorConfig(address(0), 1), grants);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Empty selector config"));
        coordinator.configureAccessManager(address(am), _selectorConfig(module, 0), grants);

        // A grant without an account
        grants = new BootstrapCoordinator.RoleGrant[](1);
        grants[0].role = 42;
        vm.expectRevert(Errors.ZeroAddress.selector);
        coordinator.configureAccessManager(address(am), _selectorConfig(module, 1), grants);
    }

    // --- membership ---

    function testMembershipBootstrapNeedsEveryAddress() public {
        address[3] memory fields;
        for (uint256 missing = 0; missing < 3; missing++) {
            fields = [module, module, founder];
            fields[missing] = address(0);
            vm.expectRevert(Errors.ZeroAddress.selector);
            coordinator.bootstrapMembership(
                address(am), BootstrapCoordinator.MembershipBootstrapConfig(fields[0], fields[1], fields[2], 42)
            );
        }
    }

    // --- initialization ---

    function testInitializationNeedsACommunity() public {
        BootstrapCoordinator.InitializationConfig memory cfg;
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
        coordinator.bootstrapInitialization(address(am), cfg);
    }

    function testEachInitializationSectionNeedsItsModule() public {
        BootstrapCoordinator.InitializationConfig memory members;
        members.communityId = COMMUNITY_ID;
        members.members = new address[](1);
        members.memberAmounts = new uint256[](1);
        vm.expectRevert(Errors.ZeroAddress.selector);
        coordinator.bootstrapInitialization(address(am), members);

        BootstrapCoordinator.InitializationConfig memory verifiers;
        verifiers.communityId = COMMUNITY_ID;
        verifiers.verifiers = new address[](1);
        verifiers.verifierWeights = new uint256[](1);
        vm.expectRevert(Errors.ZeroAddress.selector);
        coordinator.bootstrapInitialization(address(am), verifiers);

        BootstrapCoordinator.InitializationConfig memory actions;
        actions.communityId = COMMUNITY_ID;
        actions.actions = new Types.ValuableAction[](1);
        vm.expectRevert(Errors.ZeroAddress.selector);
        coordinator.bootstrapInitialization(address(am), actions);
    }

    function testEveryInitialVerifierNeedsAWeight() public {
        BootstrapCoordinator.InitializationConfig memory cfg;
        cfg.communityId = COMMUNITY_ID;
        cfg.verifierElection = makeAddr("election");
        cfg.verifiers = new address[](2);
        cfg.verifierWeights = new uint256[](1);

        // The real election rejects the mismatch with the same message: this one has no roster and accepts anything
        vm.mockCall(
            cfg.verifierElection,
            abi.encodeWithSelector(IVerifierElectionBootstrap.getVerifierSet.selector),
            abi.encode(new address[](0), new uint256[](0), uint256(0), uint64(0), "")
        );
        vm.mockCall(
            cfg.verifierElection, abi.encodeWithSelector(IVerifierElectionBootstrap.setVerifierSet.selector), ""
        );

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Array length mismatch"));
        coordinator.bootstrapInitialization(address(am), cfg);
    }

    // --- runtime defaults ---

    function _runtimeConfig() internal view returns (BootstrapCoordinator.RuntimeBootstrapConfig memory cfg) {
        cfg.communityId = COMMUNITY_ID;
        cfg.valuableActionRegistry = module;
        cfg.verifierPowerToken = module;
        cfg.founder = founder;
        cfg.valuableActionSBT = module;
        cfg.revenueRouter = module;
        cfg.treasuryAdapter = module;
        cfg.storeCatalog = module;
        cfg.treasuryVault = vault;
        cfg.supportedTokens = new address[](1);
        cfg.supportedTokens[0] = usdc;
        cfg.tokenCapBps = 10_000;
        cfg.verifierMetadataURI = "metadata";
    }

    function _bootstrapRuntime(BootstrapCoordinator.RuntimeBootstrapConfig memory cfg) internal {
        coordinator.bootstrapAccessAndRuntime(
            address(am),
            new BootstrapCoordinator.TargetRoleConfig[](0),
            new BootstrapCoordinator.RoleGrant[](0),
            cfg
        );
    }

    function _expectMissingAddress(BootstrapCoordinator.RuntimeBootstrapConfig memory cfg) internal {
        vm.expectRevert(Errors.ZeroAddress.selector);
        _bootstrapRuntime(cfg);
    }

    function testRuntimeBootstrapNeedsEveryAddress() public {
        _bootstrapRuntime(_runtimeConfig()); // complete, so each case below fails only for its missing field

        BootstrapCoordinator.RuntimeBootstrapConfig memory cfg = _runtimeConfig();
        cfg.valuableActionRegistry = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.verifierPowerToken = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.founder = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.valuableActionSBT = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.revenueRouter = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.treasuryAdapter = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.storeCatalog = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.treasuryVault = address(0);
        _expectMissingAddress(cfg);

        cfg = _runtimeConfig();
        cfg.supportedTokens[0] = address(0);
        _expectMissingAddress(cfg);
    }

    function testRuntimeBootstrapRejectsInvalidNumbers() public {
        BootstrapCoordinator.RuntimeBootstrapConfig memory cfg = _runtimeConfig();
        cfg.communityId = 0;
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
        _bootstrapRuntime(cfg);

        cfg = _runtimeConfig();
        cfg.tokenCapBps = 10_001;
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid token cap bps"));
        _bootstrapRuntime(cfg);
    }

    function testRuntimeBootstrapConfiguresFreshModulesOnce() public {
        BootstrapCoordinator.RuntimeBootstrapConfig memory cfg = _runtimeConfig();
        cfg.tokenCapBps = 2_500;
        cfg.valuableActionRegistry =
            address(new ValuableActionRegistry(address(am), module, address(this), COMMUNITY_ID));
        cfg.verifierPowerToken = address(new VerifierPowerToken1155(address(am), "uri", COMMUNITY_ID));
        cfg.revenueRouter = address(new RevenueRouter(address(am), module, module, module, COMMUNITY_ID, usdc));
        cfg.treasuryAdapter = address(new TreasuryAdapter(address(am), module, COMMUNITY_ID));
        cfg.storeCatalog = address(
            new StoreCatalog(address(am), COMMUNITY_ID, address(new SBTPermissions(address(am), COMMUNITY_ID, module)))
        );

        _bootstrapRuntime(cfg);

        assertEq(ValuableActionRegistry(cfg.valuableActionRegistry).valuableActionSBT(), module);
        assertTrue(ValuableActionRegistry(cfg.valuableActionRegistry).founderWhitelist(founder));
        assertTrue(VerifierPowerToken1155(cfg.verifierPowerToken).communityInitialized());
        assertEq(RevenueRouter(cfg.revenueRouter).communityTreasuries(), vault);
        assertTrue(RevenueRouter(cfg.revenueRouter).supportedTokens(usdc));
        assertTrue(TreasuryAdapter(cfg.treasuryAdapter).tokenAllowed(usdc));
        assertEq(TreasuryAdapter(cfg.treasuryAdapter).capBps(usdc), 2_500);
        assertTrue(StoreCatalog(cfg.storeCatalog).communityActive());

        // Running it again writes nothing: only the coordinator's own two events are emitted
        vm.recordLogs();
        _bootstrapRuntime(cfg);
        Vm.Log[] memory logs = vm.getRecordedLogs();
        assertEq(logs.length, 2);
        assertEq(logs[0].emitter, address(coordinator));
        assertEq(logs[1].emitter, address(coordinator));
    }
}
