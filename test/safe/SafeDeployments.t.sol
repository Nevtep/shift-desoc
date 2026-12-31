// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {Test} from "forge-std/Test.sol";
import {ITransactionGuard} from "@safe-global/safe-smart-account/contracts/base/GuardManager.sol";
import {IModuleGuard} from "@safe-global/safe-smart-account/contracts/base/ModuleManager.sol";
import {ISafeTransactionGuard, ISafeModuleGuard} from "contracts/interfaces/ISafeGuards.sol";
import {SafeSlots} from "contracts/interfaces/ISafe.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {SafeHarness} from "./SafeHarness.sol";

/// @notice T0 verify-first items (SHI-244 D8): canonical v1.5.0 constants, guard interface ids, registry timelock.
contract SafeDeploymentsTest is Test {
    string internal constant CONFIG = "config/safe-deployments.json";
    string internal constant PKG = "node_modules/@safe-global/safe-deployments/dist/assets/v1.5.0/";

    function _check(string memory chainKey, string memory ours, string memory file) internal view {
        string memory cfg = vm.readFile(CONFIG);
        string memory pkg = vm.readFile(string.concat(PKG, file));
        string memory base = string.concat(".chains.", chainKey, ".", ours);
        address cfgAddr = vm.parseJsonAddress(cfg, string.concat(base, ".address"));
        bytes32 cfgHash = vm.parseJsonBytes32(cfg, string.concat(base, ".codeHash"));
        assertEq(
            vm.parseJsonString(pkg, string.concat(".networkAddresses.", chainKey)),
            "canonical",
            "chain not canonical in safe-deployments"
        );
        address pkgAddr = vm.parseJsonAddress(pkg, ".deployments.canonical.address");
        bytes32 pkgHash = vm.parseJsonBytes32(pkg, ".deployments.canonical.codeHash");
        assertEq(cfgAddr, pkgAddr, "address mismatch vs safe-deployments");
        assertEq(cfgHash, pkgHash, "codehash mismatch vs safe-deployments");
    }

    function testConstantsMatchSafeDeploymentsOnBothChains() public view {
        string[2] memory chains = ["8453", "84532"];
        for (uint256 i; i < chains.length; ++i) {
            _check(chains[i], "safeL2", "safe_l2.json");
            _check(chains[i], "safeProxyFactory", "safe_proxy_factory.json");
            _check(chains[i], "compatibilityFallbackHandler", "compatibility_fallback_handler.json");
        }
    }

    function testConstantsAreTheDocumentedV150Values() public view {
        string memory cfg = vm.readFile(CONFIG);
        assertEq(vm.parseJsonString(cfg, ".version"), "1.5.0");
        assertEq(
            vm.parseJsonAddress(cfg, ".chains.84532.safeProxyFactory.address"),
            0x14F2982D601c9458F93bd70B218933A6f8165e7b
        );
        // The v1.4.1 factory must never be used.
        assertTrue(
            vm.parseJsonAddress(cfg, ".chains.84532.safeProxyFactory.address")
                != 0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67
        );
    }

    function testGuardInterfaceIdsMatchV150Source() public pure {
        assertEq(type(ISafeTransactionGuard).interfaceId, type(ITransactionGuard).interfaceId);
        assertEq(type(ISafeTransactionGuard).interfaceId, bytes4(0xe6d7a83a));
        assertEq(type(ISafeModuleGuard).interfaceId, type(IModuleGuard).interfaceId);
        assertEq(type(ISafeModuleGuard).interfaceId, bytes4(0x58401ed8));
    }

    function testStorageSlotsMatchV150() public pure {
        assertEq(SafeSlots.GUARD, keccak256("guard_manager.guard.address"));
        assertEq(SafeSlots.FALLBACK_HANDLER, keccak256("fallback_manager.handler.address"));
        assertEq(SafeSlots.MODULE_GUARD, keccak256("module_manager.module_guard.address"));
    }

    function testRegistryExposesTimelockWithoutNewField() public {
        ParamController pc = new ParamController(address(this));
        CommunityRegistry registry = new CommunityRegistry(address(pc));
        uint256 id = registry.registerCommunity("c", "d", "ipfs://x", 0, address(new ShiftAccessManager(address(this))));
        vm.etch(address(0xBEEF), hex"00");
        registry.setModuleAddress(id, keccak256("timelock"), address(0xBEEF));
        assertEq(registry.getCommunityModules(id).timelock, address(0xBEEF));
    }

    function testHarnessCreatesRealSafe() public {
        SafeHarness h = new SafeHarness();
        address owner = address(0xA11CE);
        address[] memory owners = new address[](1);
        owners[0] = owner;
        address safe = h.createSafe(owners, 1, 1);
        assertEq(h.getOwnersOf(safe)[0], owner);
        assertEq(h.thresholdOf(safe), 1);
    }
}
