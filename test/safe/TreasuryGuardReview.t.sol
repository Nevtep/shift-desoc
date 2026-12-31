// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {ISafe, SafeOperation} from "contracts/interfaces/ISafe.sol";
import {GuardBase, GToken, GModule} from "./GuardBase.sol";

/// @notice Independent-review hardening of PR #186 (findings 2, 4-9): each test fails on the pre-review code.
contract TreasuryGuardReviewTest is GuardBase {
    function setUp() public {
        _deployFixture();
        _installGuard(timelock);
    }

    // finding 2: the delegatecall target is pinned by code hash at construction
    function testGuardRejectsHelperWithUnexpectedCodehash() public {
        vm.expectRevert(TreasuryPolicyGuard.HandoffInvalid.selector);
        new TreasuryPolicyGuard(safe, communityId, address(manager), address(adapter), address(pc), helper, bytes32(uint256(1)));
    }

    function testGuardRejectsEmptyHelperAndZeroHash() public {
        vm.expectRevert(TreasuryPolicyGuard.HandoffInvalid.selector);
        new TreasuryPolicyGuard(safe, communityId, address(manager), address(adapter), address(pc), makeAddr("eoa"), bytes32(0));
    }

    function testGuardExposesPinnedHelperCodehash() public view {
        assertEq(guard.handoffHelperCodehash(), helper.codehash);
    }

    // finding 7: bindTimelock must equal the registry timelock
    function testBindTimelockMustMatchRegistry() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "timelock is not the registry timelock"));
        guard.bindTimelock(makeAddr("not-the-timelock"));
        guard.bindTimelock(timelock);
        assertEq(guard.timelock(), timelock);
    }

    // finding 6: timing parameters are clamped, a tiny or huge value cannot disable or brick the guard
    function testAdminDelayIsClamped() public {
        _setParam(guard.KEY_ADMIN_DELAY(), 1); // 1 second would make announce-then-execute meaningless
        bytes32 h = keccak256("op");
        guard.announceAdminOp(h);
        assertEq(guard.adminOpEta(h), block.timestamp + guard.MIN_TIMING());

        _setParam(guard.KEY_ADMIN_DELAY(), type(uint256).max); // would overflow `block.timestamp + delay`
        bytes32 h2 = keccak256("op2");
        guard.announceAdminOp(h2);
        assertEq(guard.adminOpEta(h2), block.timestamp + guard.MAX_ADMIN_DELAY());
    }

    function testPauseSecondsAreClamped() public {
        uint256 key = uint256(guard.KEY_PAUSE_SECONDS());
        key;
        _setParam(guard.KEY_PAUSE_SECONDS(), type(uint256).max);
        vm.prank(guardian);
        guard.pause();
        assertEq(guard.pausedUntil(), block.timestamp + guard.MAX_PAUSE());
    }

    // finding 9: an admin pause never shortens an active pause
    function testAdminPauseDoesNotShortenActivePause() public {
        vm.prank(guardian);
        guard.pause(); // 7 days
        uint256 until = guard.pausedUntil();
        _setParam(guard.KEY_PAUSE_SECONDS(), 2 hours);
        guard.pause(); // this contract is ADMIN
        assertEq(guard.pausedUntil(), until, "active pause kept");
    }

    // finding 9: a guardian freeze is recoverable by ADMIN in one step (unpause, then governance spends again)
    function testGuardianFreezeRecovery() public {
        vm.prank(guardian);
        guard.pause();
        vm.expectRevert();
        this.spendAsTimelock();
        guard.unpause();
        manager.revokeRole(18, guardian); // Roles.TREASURY_GUARDIAN_ROLE
        assertTrue(_exec(timelock, address(token), _transferData(dest, 1 ether)));
        vm.prank(guardian);
        vm.expectRevert();
        guard.pause();
    }

    function spendAsTimelock() external {
        bool ok = _exec(timelock, address(token), _transferData(dest, 1 ether));
        require(ok, "failed");
    }

    // finding 8: call allow-list cannot reach the registry, the Governor or the guard's helper, nor an allowed token
    function testSetCallAllowedForbidsRegistryAndHelper() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "forbidden target"));
        adapter.setCallAllowed(address(registry), bytes4(0x12345678), true);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "forbidden target"));
        adapter.setCallAllowed(helper, bytes4(0x12345678), true);
    }

    function testSetCallAllowedRefusesAnAllowedToken() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "token calls not allowed"));
        adapter.setCallAllowed(address(token), bytes4(keccak256("mint(address,uint256)")), true);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "token calls not allowed"));
        adapter.setCallAllowed(address(token), bytes4(keccak256("permit(address,address,uint256,uint256,bytes)")), true);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "token calls not allowed"));
        adapter.setCallAllowed(address(token), bytes4(keccak256("redeem(uint256)")), true);
    }

    // finding 5: an announced op is consumed only when the Safe call succeeded
    function testAnnouncementSurvivesAFailedInnerCall() public {
        // disableModule with a wrong `prevModule` fails inside the Safe; safeTxGas != 0 lets execTransaction return false
        bytes memory data = abi.encodeCall(ISafe.disableModule, (address(0xdead), address(0xbeef)));
        bytes32 h = guard.adminOpHash(safe, 0, data, SafeOperation.Call);
        guard.announceAdminOp(h);
        vm.warp(block.timestamp + 2 days);
        uint256 eta = guard.adminOpEta(h);

        vm.prank(timelock);
        bool ok = ISafe(safe).execTransaction(safe, 0, data, SafeOperation.Call, 100_000, 0, 0, address(0), payable(address(0)), _sig(timelock));
        assertFalse(ok, "inner call failed");
        assertEq(guard.adminOpEta(h), eta, "announcement not consumed by a failed op");
    }

    // Copilot 1a: more modules than the post-invariant scan covers must fail closed, not pass unscanned
    function testModuleScanFailsClosedBeyondTheScannedPages() public {
        // fresh fixture with the guard NOT yet installed so 513 modules can be enabled first
        _deployFixture();
        for (uint256 i; i < 513; ++i) {
            address m = address(uint160(0x10000 + i));
            _selfCall(timelock, abi.encodeCall(ISafe.enableModule, (m)));
            guard.setAllowedModule(m, true);
        }
        _installGuard(timelock);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.InvariantViolated.selector, bytes32("MODULES_UNSCANNED")));
        _exec(timelock, address(token), _transferData(dest, 1 ether));
    }

    // Copilot 1b: a module that is not allow-listed can never spend through the module path
    function testModuleTransactionRequiresAllowListedModule() public {
        _deployFixture();
        GModule m = new GModule();
        _selfCall(timelock, abi.encodeCall(ISafe.enableModule, (address(m)))); // first-install window, never allow-listed
        _installGuard(timelock);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.ModuleNotAllowed.selector, address(m)));
        m.exec(safe, address(token), _transferData(dest, 1 ether), SafeOperation.Call);
        guard.setAllowedModule(address(m), true);
        assertTrue(m.exec(safe, address(token), _transferData(dest, 1 ether), SafeOperation.Call));
    }
}
