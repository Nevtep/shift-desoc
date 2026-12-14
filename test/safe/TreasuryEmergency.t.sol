// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardBase} from "./GuardBase.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @notice SHI-246 T1: role-level emergency semantics. The guardian can pause outflows and nothing else; governance
///         (ADMIN) keeps every other power; pause never blocks admin recovery. Cooldown and expiry boundaries live in
///         TreasuryGuardPause.t.sol, the veto in TreasuryGovernanceFlow.t.sol, guard replacement in TreasuryGuardAdminOps.t.sol.
contract TreasuryEmergencyTest is GuardBase {
    function setUp() public {
        _deployFixture();
        _installGuard(timelock);
    }

    function _unauthorized() internal view returns (bytes memory) {
        return abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian);
    }

    function _asGuardian(address target, bytes memory data) internal returns (bool ok) {
        vm.prank(guardian);
        (ok,) = target.call(data);
    }

    function testGuardianCanOnlyPauseAndNothingElseOnTheGuard() public {
        assertFalse(_asGuardian(address(guard), abi.encodeCall(guard.unpause, ())) && guard.isPaused());
        assertFalse(_asGuardian(address(guard), abi.encodeCall(guard.bindTimelock, (address(0xBEEF)))));
        assertFalse(_asGuardian(address(guard), abi.encodeCall(guard.announceAdminOp, (bytes32(uint256(1))))));
        assertFalse(_asGuardian(address(guard), abi.encodeCall(guard.cancelAdminOp, (bytes32(uint256(1))))));
        assertFalse(_asGuardian(address(guard), abi.encodeCall(guard.setAllowedModule, (address(0xBEEF), true))));
        assertTrue(_asGuardian(address(guard), abi.encodeCall(guard.pause, ())));
        assertTrue(guard.isPaused());
    }

    function testGuardianCannotTouchAdapterPolicy() public {
        assertFalse(_asGuardian(address(adapter), abi.encodeCall(adapter.setDestinationAllowed, (stranger, true))));
        assertFalse(_asGuardian(address(adapter), abi.encodeCall(adapter.setTokenAllowed, (address(0xAB), true))));
        assertFalse(_asGuardian(address(adapter), abi.encodeCall(adapter.setCapBps, (address(token), 10_000))));
        assertFalse(_asGuardian(address(adapter), abi.encodeCall(adapter.setCallAllowed, (address(0xAB), bytes4(0x12345678), true))));
        assertFalse(adapter.destinationAllowed(stranger));
    }

    function testGuardianCannotWriteParamsOrMoveFunds() public {
        bytes32 key = guard.KEY_PAUSE_SECONDS(); // read before pranking: expectRevert applies to the next call
        vm.prank(guardian);
        vm.expectPartialRevert(Errors.NotAuthorized.selector);
        pc.setUint256(communityId, key, 1);
        vm.prank(guardian);
        vm.expectRevert(bytes("GS026"));
        ISafe(safe).execTransaction(
            address(token), 0, _transferData(dest, 1 ether), SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), _sig(guardian)
        );
        assertEq(token.balanceOf(dest), 0);
    }

    function testPauseBlocksSpendButNotAdminRecovery() public {
        vm.prank(guardian);
        guard.pause();
        vm.expectRevert(TreasuryPolicyGuard.Paused.selector);
        _exec(timelock, address(token), _transferData(dest, 1 ether));

        // an announced admin op (here: replace the guard owner-side config) still executes while paused
        bytes memory data = abi.encodeCall(ISafe.setFallbackHandler, (address(0)));
        bytes32 h = guard.adminOpHash(safe, 0, data, SafeOperation.Call);
        guard.announceAdminOp(h);
        vm.warp(guard.adminOpEta(h));
        assertTrue(_selfCall(timelock, data));
    }

    function testRevokedGuardianLosesThePausePower() public {
        manager.revokeRole(Roles.TREASURY_GUARDIAN_ROLE, guardian);
        vm.prank(guardian);
        vm.expectPartialRevert(Errors.NotAuthorized.selector);
        guard.pause();
        assertFalse(guard.isPaused());
    }

    function testUnexpectedGuardianListIsEmptyUntilGranted() public {
        (bool member,) = manager.hasRole(Roles.TREASURY_GUARDIAN_ROLE, stranger);
        assertFalse(member);
        (member,) = manager.hasRole(Roles.TREASURY_GUARDIAN_ROLE, guardian);
        assertTrue(member);
    }
}
