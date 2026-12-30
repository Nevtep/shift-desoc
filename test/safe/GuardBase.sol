// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {SafeHarness} from "./SafeHarness.sol";
import {SafeHandoffHelper} from "contracts/modules/SafeHandoffHelper.sol";

contract GToken is ERC20 {
    constructor() ERC20("Mock", "MCK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    /// @dev test-only: moves tokens without allowance (stands in for a registered, trusted call target)
    function forceTransfer(address from, address to, uint256 amount) external {
        _transfer(from, to, amount);
    }
}

/// @notice token whose balanceOf always reverts (proves that limits OFF never reads balances)
contract RevertingBalanceToken is ERC20 {
    constructor() ERC20("Rev", "REV") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function balanceOf(address) public pure override returns (uint256) {
        revert("balanceOf disabled");
    }
}

interface IModuleExec {
    function execTransactionFromModule(address to, uint256 value, bytes memory data, SafeOperation operation)
        external
        returns (bool success);
}

/// @notice A tiny Safe module used to drive the module-guard path.
contract GModule {
    function exec(address safe, address to, bytes memory data, SafeOperation op) external returns (bool) {
        return IModuleExec(safe).execTransactionFromModule(to, 0, data, op);
    }
}

/// @notice Shared fixture: real Safe v1.5.0, real registry/ParamController/AccessManager/TreasuryAdapter and the guard.
abstract contract GuardBase is Test {
    SafeHarness internal harness;
    AccessManager internal manager;
    ParamController internal pc;
    CommunityRegistry internal registry;
    TreasuryAdapter internal adapter;
    TreasuryPolicyGuard internal guard;
    GToken internal token;
    uint256 internal communityId;
    address internal safe;

    address internal timelock = makeAddr("timelock");
    address internal admin1 = makeAddr("admin1");
    address internal admin2 = makeAddr("admin2");
    address internal dest = makeAddr("dest");
    address internal helper;
    address internal guardian = makeAddr("guardian");
    address internal stranger = makeAddr("stranger");

    function _owners() internal view virtual returns (address[] memory o) {
        o = new address[](1);
        o[0] = timelock;
    }

    /// @dev Builds the whole fixture; the Safe starts with `_owners()` and threshold 1 and the guard installed.
    function _deployFixture() internal {
        harness = new SafeHarness();
        helper = address(new SafeHandoffHelper());
        manager = new AccessManager(address(this));
        pc = new ParamController(address(this));
        registry = new CommunityRegistry(address(pc));
        pc.setCommunityRegistry(address(registry));
        communityId = registry.registerCommunity("c", "d", "ipfs://x", 0, address(manager));

        if (timelock.code.length == 0) vm.etch(timelock, hex"00"); // the registry only accepts deployed modules; the Timelock is a contract in production
        address[] memory owners = _owners();
        safe = harness.createSafe(owners, 1, 7);
        registry.setModuleAddress(communityId, keccak256("treasuryVault"), safe);
        registry.setModuleAddress(communityId, keccak256("timelock"), timelock);
        registry.setModuleAddress(communityId, keccak256("paramController"), address(pc));

        adapter = new TreasuryAdapter(address(manager), address(registry), communityId);
        guard = new TreasuryPolicyGuard(safe, communityId, address(manager), address(adapter), address(pc), helper, helper.codehash);
        adapter.setGuard(address(guard));

        token = new GToken();
        token.mint(safe, 1_000 ether);
        adapter.setTokenAllowed(address(token), true);
        adapter.setDestinationAllowed(dest, true);

        manager.grantRole(manager.ADMIN_ROLE(), timelock, 0); // it writes the parameters of the community
        // role wiring (what the deploy flow does): guardian role may call pause only
        manager.grantRole(Roles.TREASURY_GUARDIAN_ROLE, guardian, 0);
    }

    /// @dev First install is unguarded by construction: module guard first, then the transaction guard.
    function _installGuard(address signer) internal {
        _execRaw(signer, safe, abi.encodeCall(ISafe.setModuleGuard, (address(guard))), SafeOperation.Call);
        _execRaw(signer, safe, abi.encodeCall(ISafe.setGuard, (address(guard))), SafeOperation.Call);
    }

    function _sig(address owner) internal pure returns (bytes memory) {
        return abi.encodePacked(bytes32(uint256(uint160(owner))), bytes32(0), uint8(1));
    }

    function _execRaw(address signer, address to, bytes memory data, SafeOperation op) internal returns (bool ok) {
        vm.prank(signer);
        ok = ISafe(safe).execTransaction(to, 0, data, op, 0, 0, 0, address(0), payable(address(0)), _sig(signer));
    }

    function _exec(address signer, address to, bytes memory data) internal returns (bool) {
        return _execRaw(signer, to, data, SafeOperation.Call);
    }

    /// @dev Multi-owner execution with pre-validated signatures: all but the sender call approveHash first.
    function _execMulti(address[] memory signers, address to, bytes memory data, SafeOperation op)
        internal
        returns (bool)
    {
        bytes32 h = ISafe(safe).getTransactionHash(to, 0, data, op, 0, 0, 0, address(0), address(0), ISafe(safe).nonce());
        // signatures must be ordered by owner address (ascending)
        for (uint256 i; i < signers.length; ++i) {
            for (uint256 j = i + 1; j < signers.length; ++j) {
                if (uint160(signers[j]) < uint160(signers[i])) (signers[i], signers[j]) = (signers[j], signers[i]);
            }
        }
        bytes memory sigs;
        for (uint256 i = 1; i < signers.length; ++i) {
            vm.prank(signers[i]);
            ISafe(safe).approveHash(h);
        }
        for (uint256 i; i < signers.length; ++i) {
            sigs = bytes.concat(sigs, _sig(signers[i]));
        }
        vm.prank(signers[0]);
        return ISafe(safe).execTransaction(to, 0, data, op, 0, 0, 0, address(0), payable(address(0)), sigs);
    }

    function _transferData(address to, uint256 amount) internal pure returns (bytes memory) {
        return abi.encodeCall(IERC20.transfer, (to, amount));
    }

    function _selfCall(address signer, bytes memory data) internal returns (bool) {
        return _execRaw(signer, safe, data, SafeOperation.Call);
    }

    function _setParam(bytes32 key, uint256 value) internal {
        vm.prank(timelock); // governance writes parameters through the community Timelock
        pc.setUint256(communityId, key, value);
    }
}
