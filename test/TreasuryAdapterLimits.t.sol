// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";

contract LimitsToken is ERC20 {
    constructor() ERC20("Mock", "MCK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

/// @notice SHI-294 S2/S4: capBps is advisory and 0 means "no per-tx cap" (limits are off by default).
contract TreasuryAdapterLimitsTest is Test {
    TreasuryAdapter adapter;
    LimitsToken token;
    address vault = address(0x5AFE);
    address dest = address(0xBEEF);

    function setUp() public {
        AccessManager manager = new AccessManager(address(this));
        ParamController pc = new ParamController(address(this));
        CommunityRegistry registry = new CommunityRegistry(address(pc));
        uint256 id = registry.registerCommunity("c", "d", "ipfs://x", 0, address(manager));
        registry.setModuleAddress(id, keccak256("treasuryVault"), vault);
        adapter = new TreasuryAdapter(address(manager), address(registry), id);
        token = new LimitsToken();
        token.mint(vault, 1_000 ether);
        adapter.setTokenAllowed(address(token), true);
        adapter.setDestinationAllowed(dest, true);
    }

    function testCapZeroMeansNoPerTxCap() public view {
        (bool ok, bytes32 reason) = adapter.validateSpend(address(token), dest, 1_000 ether);
        assertTrue(ok);
        assertEq(reason, adapter.REASON_OK());
        assertEq(adapter.maxSpendPerTx(address(token)), 0); // unset cap still reads 0, but is not a cap of 0
    }

    function testBuilderWorksWithoutCap() public view {
        (address target, uint256 value, bytes memory data) = adapter.buildERC20TransferTx(address(token), dest, 500 ether);
        assertEq(target, address(token));
        assertEq(value, 0);
        assertEq(data, abi.encodeCall(IERC20.transfer, (dest, 500 ether)));
    }

    function testCapStillEnforcedWhenSet() public {
        adapter.setCapBps(address(token), 500); // 5% of 1000
        (bool ok, bytes32 reason) = adapter.validateSpend(address(token), dest, 60 ether);
        assertFalse(ok);
        assertEq(reason, adapter.REASON_AMOUNT_EXCEEDS_CAP());
        (ok,) = adapter.validateSpend(address(token), dest, 50 ether);
        assertTrue(ok);
    }

    function testAllowlistsStillApplyWithoutCap() public view {
        (bool ok, bytes32 reason) = adapter.validateSpend(address(0xDEAD), dest, 1 ether);
        assertFalse(ok);
        assertEq(reason, adapter.REASON_TOKEN_NOT_ALLOWED());
        (ok, reason) = adapter.validateSpend(address(token), address(0xBAAD), 1 ether);
        assertFalse(ok);
        assertEq(reason, adapter.REASON_DEST_NOT_ALLOWED());
    }

    function testCapNotSetConstantStaysForCompatibility() public view {
        assertEq(adapter.REASON_CAP_NOT_SET(), bytes32("CAP_NOT_SET"));
    }
}
