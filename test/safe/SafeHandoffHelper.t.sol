// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Vm.sol";
import {GuardBase, GToken} from "./GuardBase.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {SafeHandoffHelper} from "contracts/modules/SafeHandoffHelper.sol";
import {ISafe, SafeSlots} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";

/// @notice SHI-244 T6: stateless handoff of the Safe from the admin owners to the Timelock.
contract SafeHandoffHelperTest is GuardBase {
    address internal admin3 = makeAddr("admin3");
    SafeHandoffHelper internal h;

    function _owners() internal view override returns (address[] memory o) {
        o = new address[](3);
        o[0] = admin1;
        o[1] = admin2;
        o[2] = admin3;
    }

    function setUp() public {
        _deployFixture();
        h = SafeHandoffHelper(helper);
        _installGuard(admin1);
        guard.bindTimelock(timelock);
    }

    function _handoff(address[] memory signers) internal returns (bool) {
        return _execMulti(signers, helper, abi.encodeCall(SafeHandoffHelper.completeHandoff, (timelock)), SafeOperation.DelegateCall);
    }

    function _two() internal view returns (address[] memory s) {
        s = new address[](2);
        s[0] = admin1;
        s[1] = admin2;
    }

    function _assertGoverned() internal view {
        address[] memory o = ISafe(safe).getOwners();
        assertEq(o.length, 1);
        assertEq(o[0], timelock);
        assertEq(ISafe(safe).getThreshold(), 1);
        assertTrue(guard.isGovernanceState());
    }

    function testThreeAdminsEndAsTimelockOnly() public {
        // 3 owners, threshold 1 here; the 2-of-3 case is below
        assertTrue(_handoff(_one(admin1)));
        _assertGoverned();
        // guard and module guard survive the handoff, and the Timelock can spend through the guard
        assertEq(address(uint160(uint256(bytes32(ISafe(safe).getStorageAt(uint256(SafeSlots.GUARD), 1))))), address(guard));
        assertTrue(_exec(timelock, address(token), _transferData(dest, 1 ether)));
        // admins are out
        vm.expectRevert(bytes("GS026"));
        _exec(admin1, address(token), _transferData(dest, 1 ether));
    }

    function _one(address a) internal pure returns (address[] memory s) {
        s = new address[](1);
        s[0] = a;
    }

    function testTimelockIsAddedBeforeAnyAdminIsRemoved() public {
        vm.recordLogs();
        assertTrue(_handoff(_one(admin1)));
        Vm.Log[] memory logs = vm.getRecordedLogs();
        bytes32 added = keccak256("AddedOwner(address)");
        bytes32 removed = keccak256("RemovedOwner(address)");
        int256 addedAt = -1;
        int256 firstRemovedAt = -1;
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].emitter != safe) continue;
            if (logs[i].topics[0] == added && address(uint160(uint256(logs[i].topics[1]))) == timelock) {
                addedAt = int256(i);
            }
            if (logs[i].topics[0] == removed && firstRemovedAt < 0) firstRemovedAt = int256(i);
        }
        assertGe(addedAt, 0);
        assertGt(firstRemovedAt, addedAt, "timelock added before the first removal");
    }

    function testHelperIsStateless() public {
        for (uint256 i; i < 6; ++i) {
            assertEq(vm.load(helper, bytes32(i)), bytes32(0));
        }
        assertTrue(_handoff(_one(admin1)));
        for (uint256 i; i < 6; ++i) {
            assertEq(vm.load(helper, bytes32(i)), bytes32(0), "helper storage untouched");
        }
        assertEq(helper.code.length > 0, true);
    }

    function testDirectCallOnHelperReverts() public {
        vm.expectRevert(SafeHandoffHelper.NotInSafeContext.selector);
        h.completeHandoff(timelock);
    }

    function testZeroTimelockReverts() public {
        // the guard blocks anything but the bound timelock; the helper itself also rejects zero
        vm.prank(address(this));
        vm.expectRevert(SafeHandoffHelper.ZeroTimelock.selector);
        h.completeHandoff(address(0));
    }

    /*////////////////////// guard-side validation of the delegatecall //////////////////////*/

    function testGuardRejectsWrongTargetArgument() public {
        vm.expectRevert(TreasuryPolicyGuard.HandoffInvalid.selector);
        _execRaw(admin1, helper, abi.encodeCall(SafeHandoffHelper.completeHandoff, (stranger)), SafeOperation.DelegateCall);
    }

    function testGuardRejectsOtherSelectorsAndExtraData() public {
        vm.expectRevert(TreasuryPolicyGuard.HandoffInvalid.selector);
        _execRaw(admin1, helper, abi.encodeWithSignature("other(address)", timelock), SafeOperation.DelegateCall);
        vm.expectRevert(TreasuryPolicyGuard.HandoffInvalid.selector);
        _execRaw(
            admin1,
            helper,
            abi.encodePacked(abi.encodeCall(SafeHandoffHelper.completeHandoff, (timelock)), hex"00"),
            SafeOperation.DelegateCall
        );
    }

    function testGuardRejectsHandoffWhenTimelockNotBound() public {
        // a second community fixture is overkill: use a fresh guard that is not bound
        TreasuryPolicyGuard unbound =
            new TreasuryPolicyGuard(safe, communityId, address(manager), address(adapter), address(pc), helper, helper.codehash);
        vm.prank(safe);
        vm.expectRevert(TreasuryPolicyGuard.HandoffInvalid.selector);
        unbound.checkTransaction(
            helper, 0, abi.encodeCall(SafeHandoffHelper.completeHandoff, (timelock)), SafeOperation.DelegateCall, 0, 0, 0, address(0), payable(address(0)), "", admin1
        );
    }

    function testTwoOfThreeHandoffConverges() public {
        // rebuild the fixture with a 2-of-3 Safe
        address[] memory o = _owners();
        safe = harness.createSafe(o, 2, 21);
        registry.setModuleAddress(communityId, keccak256("treasuryVault"), safe);
        guard = new TreasuryPolicyGuard(safe, communityId, address(manager), address(adapter), address(pc), helper, helper.codehash);
        _installGuard2of3();
        guard.bindTimelock(timelock);
        assertTrue(_handoff(_two()));
        _assertGoverned();
    }

    function _installGuard2of3() internal {
        _execMulti(_two(), safe, abi.encodeCall(ISafe.setModuleGuard, (address(guard))), SafeOperation.Call);
        _execMulti(_two(), safe, abi.encodeCall(ISafe.setGuard, (address(guard))), SafeOperation.Call);
    }

    /*////////////////////// interruption / resume: converge from any partial state //////////////////////*/

    function _resume(address[] memory owners, uint256 threshold, address[] memory signers, uint256 salt) internal {
        safe = harness.createSafe(owners, threshold, salt);
        // no guard on this Safe: this isolates the helper's own convergence from the guard
        bytes memory data = abi.encodeCall(SafeHandoffHelper.completeHandoff, (timelock));
        assertTrue(_execMulti(signers, helper, data, SafeOperation.DelegateCall));
        address[] memory o = ISafe(safe).getOwners();
        assertEq(o.length, 1);
        assertEq(o[0], timelock);
        assertEq(ISafe(safe).getThreshold(), 1);
    }

    function testResumeAfterTimelockAddedOnly() public {
        address[] memory o = new address[](4);
        (o[0], o[1], o[2], o[3]) = (admin1, admin2, admin3, timelock);
        _resume(o, 2, _two(), 31);
    }

    function testResumeAfterSomeAdminsRemoved() public {
        address[] memory o = new address[](2);
        (o[0], o[1]) = (timelock, admin3);
        _resume(o, 1, _one(admin3), 32);
        address[] memory o2 = new address[](3);
        (o2[0], o2[1], o2[2]) = (admin1, timelock, admin2);
        _resume(o2, 2, _two(), 33);
    }

    function testAlreadyHandedOffIsNoOp() public {
        address[] memory o = new address[](1);
        o[0] = timelock;
        _resume(o, 1, _one(timelock), 34);
    }

    function testThresholdLoweredToOneEvenWhenAllOwnersRemain() public {
        // 2-of-2 where the Timelock is already one of the owners
        address[] memory o = new address[](2);
        (o[0], o[1]) = (admin1, timelock);
        address[] memory s = new address[](2);
        (s[0], s[1]) = (admin1, timelock);
        _resume(o, 2, s, 35);
    }
}
