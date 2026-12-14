// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

/// @notice Opt-in: compares the on-chain codehashes of the canonical Safe v1.5.0 contracts with
///         `config/safe-deployments.json`. Runs only with FORK_BASE_SEPOLIA_RPC set; otherwise it is skipped.
contract SafeCanonicalForkTest is Test {
    function _check(string memory cfg, string memory chainKey, string memory name) internal view {
        string memory base = string.concat(".chains.", chainKey, ".", name);
        address a = vm.parseJsonAddress(cfg, string.concat(base, ".address"));
        bytes32 expected = vm.parseJsonBytes32(cfg, string.concat(base, ".codeHash"));
        assertEq(a.codehash, expected, string.concat(name, " codehash on chain"));
    }

    function testCanonicalSafeCodehashesOnBaseSepolia() public {
        string memory rpc = vm.envOr("FORK_BASE_SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 84532);
        string memory cfg = vm.readFile("config/safe-deployments.json");
        _check(cfg, "84532", "safeL2");
        _check(cfg, "84532", "safeProxyFactory");
        _check(cfg, "84532", "compatibilityFallbackHandler");
    }
}
