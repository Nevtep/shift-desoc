// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {GuardBase, GModule, GToken} from "./GuardBase.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {ISafe, SafeSlots} from "contracts/interfaces/ISafe.sol";
import {ISafeTransactionGuard, ISafeModuleGuard, SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice SHI-244 T2: guard skeleton against the real Safe v1.5.0 (transaction and module paths).
contract TreasuryGuardCoreTest is GuardBase {
    GModule internal module;

    event TimelockBound(uint256 indexed communityId, address indexed timelock);

    function setUp() public {
        _deployFixture();
        module = new GModule();
        // enable the module while the Safe is still unguarded (first install window), then guard it
        _selfCall(timelock, abi.encodeCall(ISafe.enableModule, (address(module))));
        _installGuard(timelock);
        guard.setAllowedModule(address(module), true); // modules must be allow-listed (post-invariant)
    }

    function _slot(bytes32 slot) internal view returns (address) {
        return address(uint160(uint256(bytes32(ISafe(safe).getStorageAt(uint256(slot), 1)))));
    }

    /*////////////////////////////// ERC-165 / install //////////////////////////////*/

    function testSupportsBothGuardInterfacesAndSafeAcceptsThem() public view {
        assertTrue(guard.supportsInterface(type(ISafeTransactionGuard).interfaceId));
        assertTrue(guard.supportsInterface(type(ISafeModuleGuard).interfaceId));
        assertTrue(guard.supportsInterface(0x01ffc9a7));
        assertFalse(guard.supportsInterface(0xffffffff));
        assertEq(_slot(SafeSlots.GUARD), address(guard));
        assertEq(_slot(SafeSlots.MODULE_GUARD), address(guard));
    }

    function testHooksOnlyCallableBySafe() public {
        vm.expectRevert(TreasuryPolicyGuard.NotSafe.selector);
        guard.checkTransaction(dest, 0, "", SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), "", admin1);
        vm.expectRevert(TreasuryPolicyGuard.NotSafe.selector);
        guard.checkAfterExecution(bytes32(0), true);
        vm.expectRevert(TreasuryPolicyGuard.NotSafe.selector);
        guard.checkModuleTransaction(dest, 0, "", SafeOperation.Call, address(module));
        vm.expectRevert(TreasuryPolicyGuard.NotSafe.selector);
        guard.checkAfterModuleExecution(bytes32(0), true);
    }

    /*////////////////////////////// timelock binding / state //////////////////////////////*/

    function testBindTimelockOnceAndRestricted() public {
        assertEq(guard.timelock(), address(0));
        assertFalse(guard.isGovernanceState(), "unbound timelock = admin state");

        vm.prank(stranger);
        vm.expectPartialRevert(IAccessManaged.AccessManagedUnauthorized.selector);
        guard.bindTimelock(timelock);

        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        guard.bindTimelock(address(0));

        vm.expectEmit(true, true, false, true);
        emit TimelockBound(communityId, timelock);
        guard.bindTimelock(timelock);
        assertEq(guard.timelock(), timelock);
        vm.expectRevert(TreasuryPolicyGuard.TimelockAlreadyBound.selector);
        guard.bindTimelock(stranger);
    }

    function testGovernanceStateIsDerivedFromSafeOwners() public {
        // owners == [timelock], threshold 1, but timelock unbound => admin state
        assertFalse(guard.isGovernanceState());
        guard.bindTimelock(timelock);
        assertTrue(guard.isGovernanceState());
    }

    /*////////////////////////////// transaction path //////////////////////////////*/

    function testAllowedTransferExecutes() public {
        assertTrue(_exec(timelock, address(token), _transferData(dest, 10 ether)));
        assertEq(token.balanceOf(dest), 10 ether);
    }

    function testDisallowedDestinationReverts() public {
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.PolicyRejected.selector, adapter.REASON_DEST_NOT_ALLOWED()));
        _exec(timelock, address(token), _transferData(stranger, 1 ether));
    }

    function testNativeValueRejected() public {
        vm.deal(safe, 1 ether);
        vm.prank(timelock);
        vm.expectRevert(TreasuryPolicyGuard.ValueForbidden.selector);
        ISafe(safe).execTransaction(dest, 1, "", SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), _sig(timelock));
    }

    function testGasRefundForbidden() public {
        vm.prank(timelock);
        vm.expectRevert(TreasuryPolicyGuard.GasRefundForbidden.selector);
        ISafe(safe).execTransaction(
            address(token), 0, _transferData(dest, 1), SafeOperation.Call, 0, 0, 1, address(0), payable(address(0)), _sig(timelock)
        );
    }

    function testDelegatecallForbiddenInGovernanceState() public {
        guard.bindTimelock(timelock);
        vm.expectRevert(TreasuryPolicyGuard.DelegateCallForbidden.selector);
        _execRaw(timelock, helper, "", SafeOperation.DelegateCall);
    }

    function testDelegatecallToNonHelperForbiddenInAdminState() public {
        // admin state (timelock unbound): delegatecall to anything but the immutable helper reverts
        vm.expectRevert(TreasuryPolicyGuard.DelegateCallForbidden.selector);
        _execRaw(timelock, address(token), "", SafeOperation.DelegateCall);
    }

    function testSelfCallsRejectedUntilAnnounced() public {
        vm.expectPartialRevert(TreasuryPolicyGuard.NotAnnounced.selector);
        _selfCall(timelock, abi.encodeCall(ISafe.changeThreshold, (1)));
    }

    function testAdapterRevertFailsClosed() public {
        // make the adapter revert on read by pointing the registry at nothing
        vm.mockCallRevert(address(adapter), abi.encodeWithSelector(adapter.isSafeTxAllowed.selector), "boom");
        vm.expectRevert(TreasuryPolicyGuard.PolicyUnavailable.selector);
        _exec(timelock, address(token), _transferData(dest, 1 ether));
    }

    function testReentrancyFlagBlocksNestedHook() public {
        // enter the transaction hook as the Safe, then call another hook before the after-hook
        vm.startPrank(safe);
        guard.checkTransaction(address(token), 0, _transferData(dest, 1), SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), "", timelock);
        vm.expectRevert(TreasuryPolicyGuard.Reentrant.selector);
        guard.checkTransaction(address(token), 0, _transferData(dest, 1), SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), "", timelock);
        vm.expectRevert(TreasuryPolicyGuard.Reentrant.selector);
        guard.checkModuleTransaction(address(token), 0, _transferData(dest, 1), SafeOperation.Call, address(module));
        guard.checkAfterExecution(bytes32(0), true);
        vm.expectRevert(TreasuryPolicyGuard.NotInFlight.selector);
        guard.checkAfterExecution(bytes32(0), true);
        vm.stopPrank();
    }

    /*////////////////////////////// module path //////////////////////////////*/

    function testModuleTransferGoesThroughSamePolicy() public {
        assertTrue(module.exec(safe, address(token), _transferData(dest, 5 ether), SafeOperation.Call));
        assertEq(token.balanceOf(dest), 5 ether);

        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.PolicyRejected.selector, adapter.REASON_DEST_NOT_ALLOWED()));
        module.exec(safe, address(token), _transferData(stranger, 5 ether), SafeOperation.Call);
    }

    function testModuleDelegatecallAndSelfCallBlocked() public {
        vm.expectRevert(TreasuryPolicyGuard.DelegateCallForbidden.selector);
        module.exec(safe, helper, "", SafeOperation.DelegateCall);
    }

    function testModuleCannotCallSafeItself() public {
        vm.expectRevert(TreasuryPolicyGuard.SelfCallForbidden.selector);
        module.exec(safe, safe, abi.encodeCall(ISafe.changeThreshold, (1)), SafeOperation.Call);
    }

    function testModuleGuardReplacementWithoutAnnounceReverts() public {
        vm.expectRevert(TreasuryPolicyGuard.SelfCallForbidden.selector);
        module.exec(safe, safe, abi.encodeCall(ISafe.setModuleGuard, (address(0))), SafeOperation.Call);
    }
}
