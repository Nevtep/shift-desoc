// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";

/// @notice SHI-294 S1: the never-emitted TxBuilt event is gone from the compiled adapter ABI.
contract TreasuryAdapterAbiTest is Test {
    function _contains(string memory haystack, string memory needle) internal pure returns (bool) {
        bytes memory h = bytes(haystack);
        bytes memory n = bytes(needle);
        if (n.length == 0 || h.length < n.length) return false;
        for (uint256 i; i <= h.length - n.length; ++i) {
            bool hit = true;
            for (uint256 j; j < n.length; ++j) {
                if (h[i + j] != n[j]) {
                    hit = false;
                    break;
                }
            }
            if (hit) return true;
        }
        return false;
    }

    function testCompiledAbiHasNoTxBuiltEvent() public view {
        string memory json = vm.readFile("out/TreasuryAdapter.sol/TreasuryAdapter.json");
        assertFalse(_contains(json, '"name":"TxBuilt"'), "TxBuilt must be removed");
        // sanity: the artifact is the adapter and still exposes its policy event
        assertTrue(_contains(json, '"name":"PolicyUpdated"'));
    }
}
