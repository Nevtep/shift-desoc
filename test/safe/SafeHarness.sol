// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {SafeL2} from "@safe-global/safe-smart-account/contracts/SafeL2.sol";
import {SafeProxyFactory} from "@safe-global/safe-smart-account/contracts/proxies/SafeProxyFactory.sol";
import {CompatibilityFallbackHandler} from
    "@safe-global/safe-smart-account/contracts/handler/CompatibilityFallbackHandler.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";

/// @notice Test harness that deploys the REAL Safe v1.5.0 (SafeL2 + proxy factory + fallback handler).
contract SafeHarness {
    SafeL2 public singleton;
    SafeProxyFactory public factory;
    CompatibilityFallbackHandler public fallbackHandler;

    constructor() {
        singleton = new SafeL2();
        factory = new SafeProxyFactory();
        fallbackHandler = new CompatibilityFallbackHandler();
    }

    function createSafe(address[] memory owners, uint256 threshold, uint256 saltNonce) public returns (address safe) {
        bytes memory setup = abi.encodeCall(
            ISafe.setup, (owners, threshold, address(0), "", address(fallbackHandler), address(0), 0, payable(address(0)))
        );
        safe = address(factory.createProxyWithNonce(address(singleton), setup, saltNonce));
    }

    function getOwnersOf(address safe) external view returns (address[] memory) {
        return ISafe(safe).getOwners();
    }

    function thresholdOf(address safe) external view returns (uint256) {
        return ISafe(safe).getThreshold();
    }

    /// @dev Pre-validated signature (v = 1): the caller of `execTransaction` must be `owner`.
    function approvedSig(address owner) public pure returns (bytes memory) {
        return abi.encodePacked(bytes32(uint256(uint160(owner))), bytes32(0), uint8(1));
    }

    /// @dev Calldata for a zero-gas-parameter `execTransaction` signed by pre-validation.
    function execData(address owner, address to, uint256 value, bytes memory data, SafeOperation op)
        public
        pure
        returns (bytes memory)
    {
        return abi.encodeCall(
            ISafe.execTransaction, (to, value, data, op, 0, 0, 0, address(0), payable(address(0)), approvedSig(owner))
        );
    }
}
