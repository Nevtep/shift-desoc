// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardBase, GModule, GToken} from "./GuardBase.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {ISafe, SafeSlots} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";

/// @notice SHI-244 T5: announce-then-execute admin ops (both states), module governance, post-invariants.
abstract contract AdminOpsBase is GuardBase {
    address internal constant SENTINEL = address(1);
    GModule internal module;
    GModule internal module2;
    TreasuryPolicyGuard internal guard2;
    address internal newOwner = makeAddr("newOwner");
    address internal newHandler = makeAddr("newHandler");

    event AdminOpAnnounced(uint256 indexed communityId, bytes32 indexed opHash, uint256 eta);
    event AdminOpCancelled(uint256 indexed communityId, bytes32 indexed opHash);
    event AdminOpExecuted(uint256 indexed communityId, bytes32 indexed opHash);
    event AllowedModuleSet(uint256 indexed communityId, address indexed module, bool allowed);

    function _signer() internal view virtual returns (address);
    function _afterDeploy() internal virtual {}

    function setUp() public {
        _deployFixture();
        module = new GModule();
        module2 = new GModule();
        // first-install window: enable a module before the guard exists
        _selfCall(_signer(), abi.encodeCall(ISafe.enableModule, (address(module))));
        _installGuard(_signer());
        guard2 = new TreasuryPolicyGuard(safe, communityId, address(manager), address(adapter), address(pc), helper, helper.codehash);
        _afterDeploy();
    }

    function _hash(bytes memory data) internal view returns (bytes32) {
        return guard.adminOpHash(safe, 0, data, SafeOperation.Call);
    }

    function _announce(bytes memory data) internal returns (uint256 eta) {
        guard.announceAdminOp(_hash(data));
        eta = guard.adminOpEta(_hash(data));
    }

    function _slot(bytes32 slot) internal view returns (address) {
        return address(uint160(uint256(bytes32(ISafe(safe).getStorageAt(uint256(slot), 1)))));
    }

    /// @dev full lifecycle of one admin op: rejected, too early, executes at ETA, consumed
    function _lifecycle(bytes memory data) internal returns (bytes32 h) {
        h = _hash(data);
        vm.expectRevert(TreasuryPolicyGuard.NotAnnounced.selector);
        _selfCall(_signer(), data);

        uint256 eta = _announce(data);
        assertEq(eta, block.timestamp + 2 days);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.AdminOpTooEarly.selector, eta));
        _selfCall(_signer(), data);

        vm.warp(eta - 1);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.AdminOpTooEarly.selector, eta));
        _selfCall(_signer(), data);

        vm.warp(eta);
        vm.expectEmit(true, true, false, true);
        emit AdminOpExecuted(communityId, h);
        assertTrue(_selfCall(_signer(), data));
        assertEq(guard.adminOpEta(h), 0, "consumed on use");
    }

    /*//////////////////////// announce / cancel / admin only ////////////////////////*/

    function testAnnounceEmitsAndIsAdminOnly() public {
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (1));
        bytes32 h = _hash(data);
        vm.expectEmit(true, true, false, true);
        emit AdminOpAnnounced(communityId, h, block.timestamp + 2 days);
        guard.announceAdminOp(h);

        vm.expectRevert(TreasuryPolicyGuard.AlreadyAnnounced.selector);
        guard.announceAdminOp(h);

        vm.startPrank(guardian);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        guard.announceAdminOp(bytes32(uint256(1)));
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        guard.cancelAdminOp(h);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        guard.setAllowedModule(address(module2), true);
        vm.stopPrank();
    }

    function testCancelRemovesAnnouncement() public {
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (1));
        bytes32 h = _hash(data);
        vm.expectRevert(TreasuryPolicyGuard.NotAnnounced.selector);
        guard.cancelAdminOp(h);
        uint256 eta = _announce(data);
        vm.expectEmit(true, true, false, true);
        emit AdminOpCancelled(communityId, h);
        guard.cancelAdminOp(h);
        vm.warp(eta);
        vm.expectRevert(TreasuryPolicyGuard.NotAnnounced.selector);
        _selfCall(_signer(), data);
    }

    function testExpiresAfterGraceAndCanBeReannounced() public {
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (1));
        uint256 eta = _announce(data);
        vm.warp(eta + 14 days); // last valid instant
        assertTrue(_selfCall(_signer(), data));

        eta = _announce(data);
        vm.warp(eta + 14 days + 1);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.AdminOpExpired.selector, eta));
        _selfCall(_signer(), data);
        // an expired announcement can be replaced by a new one
        eta = _announce(data);
        vm.warp(eta);
        assertTrue(_selfCall(_signer(), data));
    }

    function testAnnounceDelayParameter() public {
        _setParam(guard.KEY_ADMIN_DELAY(), 1 hours);
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (1));
        assertEq(_announce(data), block.timestamp + 1 hours);
    }

    function testAnnounceNeverBricksOnParamControllerRevert() public {
        vm.mockCallRevert(address(pc), abi.encodeWithSelector(pc.getUint256.selector), "boom");
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (1));
        assertEq(_announce(data), block.timestamp + 2 days);
    }

    /*//////////////////////// every admin selector, current state ////////////////////////*/

    function testLifecycleChangeThreshold() public {
        _lifecycle(abi.encodeCall(ISafe.changeThreshold, (1)));
    }

    function testLifecycleSetFallbackHandler() public {
        _lifecycle(abi.encodeCall(ISafe.setFallbackHandler, (newHandler)));
        assertEq(_slot(SafeSlots.FALLBACK_HANDLER), newHandler);
    }

    function testLifecycleAddOwner() public {
        _lifecycle(abi.encodeCall(ISafe.addOwnerWithThreshold, (newOwner, 1)));
        assertTrue(ISafe(safe).isOwner(newOwner));
    }

    function testLifecycleSetGuardReplacesGuard() public {
        _lifecycle(abi.encodeCall(ISafe.setGuard, (address(guard2))));
        assertEq(_slot(SafeSlots.GUARD), address(guard2));
    }

    function testLifecycleSetModuleGuardReplacesModuleGuard() public {
        _lifecycle(abi.encodeCall(ISafe.setModuleGuard, (address(guard2))));
        assertEq(_slot(SafeSlots.MODULE_GUARD), address(guard2));
    }

    function testLifecycleDisableModule() public {
        _lifecycle(abi.encodeCall(ISafe.disableModule, (SENTINEL, address(module))));
        assertFalse(ISafe(safe).isModuleEnabled(address(module)));
    }

    function testEnableModuleNeedsAllowedModuleAndAnnounce() public {
        bytes memory data = abi.encodeCall(ISafe.enableModule, (address(module2)));
        uint256 eta = _announce(data);
        vm.warp(eta);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.ModuleNotAllowed.selector, address(module2)));
        _selfCall(_signer(), data);

        vm.expectEmit(true, true, false, true);
        emit AllowedModuleSet(communityId, address(module2), true);
        guard.setAllowedModule(address(module2), true);
        assertTrue(_selfCall(_signer(), data));
        assertTrue(ISafe(safe).isModuleEnabled(address(module2)));
        // the module is now subject to the same spend policy through the module guard
        assertTrue(module2.exec(safe, address(token), _transferData(dest, 1 ether), SafeOperation.Call));
    }

    function testSetAllowedModuleRejectsZero() public {
        vm.expectPartialRevert(Errors.ZeroAddress.selector);
        guard.setAllowedModule(address(0), true);
    }

    function testSetGuardZeroRejected() public {
        bytes memory data = abi.encodeCall(ISafe.setGuard, (address(0)));
        uint256 eta = _announce(data);
        vm.warp(eta);
        vm.expectRevert(TreasuryPolicyGuard.ZeroGuard.selector);
        _selfCall(_signer(), data);
    }

    function testUnannouncedSelectorsStillBlocked() public {
        // a Safe self-call that is not an admin selector is never allowed
        vm.expectRevert(TreasuryPolicyGuard.SelfCallForbidden.selector);
        _selfCall(_signer(), abi.encodeWithSignature("approveHash(bytes32)", bytes32(uint256(1))));
        vm.expectRevert(TreasuryPolicyGuard.SelfCallForbidden.selector);
        _selfCall(_signer(), hex"");
    }

    function testAnnouncementIsBoundToExactCalldata() public {
        uint256 eta = _announce(abi.encodeCall(ISafe.changeThreshold, (1)));
        vm.warp(eta);
        vm.expectRevert(TreasuryPolicyGuard.NotAnnounced.selector);
        _selfCall(_signer(), abi.encodeCall(ISafe.addOwnerWithThreshold, (newOwner, 1)));
    }

    function testAdminOpWithValueRejected() public {
        vm.deal(safe, 1 ether);
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (1));
        _announce(data);
        vm.prank(_signer());
        vm.expectRevert(TreasuryPolicyGuard.ValueForbidden.selector);
        ISafe(safe).execTransaction(safe, 1, data, SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), _sig(_signer()));
    }

    /*//////////////////////// recovery never reads external contracts ////////////////////////*/

    function testBrokenGuardCanStillBeReplacedWhenExternalsRevert() public {
        bytes memory data = abi.encodeCall(ISafe.setGuard, (address(guard2)));
        uint256 eta = _announce(data);
        vm.warp(eta);
        // adapter, ParamController and the token all revert now: spends are dead, recovery must still work
        vm.mockCallRevert(address(adapter), abi.encodeWithSelector(adapter.isSafeTxAllowed.selector), "boom");
        vm.mockCallRevert(address(adapter), abi.encodeWithSelector(adapter.allowedTokens.selector), "boom");
        vm.mockCallRevert(address(pc), abi.encodeWithSelector(pc.getUint256.selector), "boom");
        vm.mockCallRevert(address(token), abi.encodeWithSelector(token.balanceOf.selector), "boom");
        vm.expectRevert(TreasuryPolicyGuard.PolicyUnavailable.selector);
        _exec(_signer(), address(token), _transferData(dest, 1 ether));
        assertTrue(_selfCall(_signer(), data));
        assertEq(_slot(SafeSlots.GUARD), address(guard2));
    }

    /*//////////////////////// post-invariants (direct hook drive) ////////////////////////*/

    function _spendCtx() internal {
        guard.checkTransaction(address(token), 0, _transferData(dest, 1), SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), "", _signer());
    }

    function testPostInvariantOwnersChangedWithoutAnnounce() public {
        vm.startPrank(safe);
        _spendCtx();
        ISafe(safe).addOwnerWithThreshold(newOwner, 1);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.InvariantViolated.selector, bytes32("OWNERS")));
        guard.checkAfterExecution(bytes32(0), true);
        vm.stopPrank();
    }

    function testPostInvariantThresholdChanged() public {
        vm.startPrank(safe);
        _spendCtx();
        ISafe(safe).addOwnerWithThreshold(newOwner, 2);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.InvariantViolated.selector, bytes32("OWNERS")));
        guard.checkAfterExecution(bytes32(0), true);
        vm.stopPrank();
    }

    function testPostInvariantGuardSlotChanged() public {
        vm.startPrank(safe);
        _spendCtx();
        ISafe(safe).setGuard(address(guard2));
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.InvariantViolated.selector, bytes32("GUARD")));
        guard.checkAfterExecution(bytes32(0), true);
        vm.stopPrank();
    }

    function testPostInvariantModuleGuardSlotChanged() public {
        vm.startPrank(safe);
        _spendCtx();
        ISafe(safe).setModuleGuard(address(guard2));
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.InvariantViolated.selector, bytes32("MODULE_GUARD")));
        guard.checkAfterExecution(bytes32(0), true);
        vm.stopPrank();
    }

    function testPostInvariantFallbackHandlerChanged() public {
        vm.startPrank(safe);
        _spendCtx();
        ISafe(safe).setFallbackHandler(newHandler);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.InvariantViolated.selector, bytes32("FALLBACK")));
        guard.checkAfterExecution(bytes32(0), true);
        vm.stopPrank();
    }

    function testPostInvariantEnabledModuleMustBeAllowed() public {
        vm.startPrank(safe);
        _spendCtx();
        ISafe(safe).enableModule(address(module2));
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.InvariantViolated.selector, bytes32("MODULES")));
        guard.checkAfterExecution(bytes32(0), true);
        vm.stopPrank();
    }

    /// @dev review finding 4: de-listing an enabled module would fail every spend; it is refused instead
    function testDelistingAnEnabledModuleIsRefusedAndServiceContinues() public {
        guard.setAllowedModule(address(module), true);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.ModuleEnabled.selector, address(module)));
        guard.setAllowedModule(address(module), false);
        assertTrue(guard.allowedModules(address(module)));
        assertTrue(_exec(_signer(), address(token), _transferData(dest, 1 ether)));
    }

    function testDelistingAModuleThatIsNotEnabledIsAllowed() public {
        guard.setAllowedModule(address(module2), true);
        guard.setAllowedModule(address(module2), false);
        assertFalse(guard.allowedModules(address(module2)));
    }
}

contract AdminOpsGovernanceStateTest is AdminOpsBase {
    function _signer() internal view override returns (address) {
        return timelock;
    }

    function _afterDeploy() internal override {
        guard.bindTimelock(timelock);
        guard.setAllowedModule(address(module), true);
    }

    function testGovernanceStateRequiresTimelockAsSender() public {
        assertTrue(guard.isGovernanceState());
        bytes memory data = abi.encodeCall(ISafe.changeThreshold, (1));
        uint256 eta = _announce(data);
        vm.warp(eta);
        vm.prank(safe);
        vm.expectRevert(TreasuryPolicyGuard.NotTimelockSender.selector);
        guard.checkTransaction(safe, 0, data, SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), "", stranger);
    }
}

contract AdminOpsAdminStateTest is AdminOpsBase {
    function _owners() internal view override returns (address[] memory o) {
        o = new address[](2);
        o[0] = admin1;
        o[1] = admin2;
    }

    function _signer() internal view override returns (address) {
        return admin1;
    }

    function _afterDeploy() internal override {
        guard.setAllowedModule(address(module), true);
    }

    function testAdminStateAlsoRequiresAnnounce() public {
        assertFalse(guard.isGovernanceState());
        vm.expectRevert(TreasuryPolicyGuard.NotAnnounced.selector);
        _selfCall(admin1, abi.encodeCall(ISafe.swapOwner, (SENTINEL, admin1, newOwner)));
    }

    function testLifecycleSwapOwner() public {
        _lifecycle(abi.encodeCall(ISafe.swapOwner, (SENTINEL, admin1, newOwner)));
        assertTrue(ISafe(safe).isOwner(newOwner));
        assertFalse(ISafe(safe).isOwner(admin1));
    }

    function testLifecycleRemoveOwner() public {
        _lifecycle(abi.encodeCall(ISafe.removeOwner, (admin1, admin2, 1)));
        assertFalse(ISafe(safe).isOwner(admin2));
    }
}
