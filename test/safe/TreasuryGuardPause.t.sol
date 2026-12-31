// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardBase, GModule, GToken} from "./GuardBase.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";

/// @notice SHI-244 T4: guardian pause, auto-expiry, cooldown, ADMIN override, exact timestamp boundaries.
contract TreasuryGuardPauseTest is GuardBase {
    GModule internal module;

    event TreasuryPaused(uint256 indexed communityId, address indexed by, uint256 until);
    event TreasuryUnpaused(uint256 indexed communityId, address indexed by);

    function setUp() public {
        _deployFixture();
        module = new GModule();
        _selfCall(timelock, abi.encodeWithSignature("enableModule(address)", address(module)));
        _installGuard(timelock);
        guard.setAllowedModule(address(module), true); // modules must be allow-listed (post-invariant)
    }

    function _pay() internal returns (bool) {
        return _exec(timelock, address(token), _transferData(dest, 1 ether));
    }

    function testGuardianPauseBlocksSpendsAndEmits() public {
        uint256 until = block.timestamp + 7 days;
        vm.expectEmit(true, true, false, true);
        emit TreasuryPaused(communityId, guardian, until);
        vm.prank(guardian);
        guard.pause();
        assertTrue(guard.isPaused());
        assertEq(guard.pausedUntil(), until);
        assertEq(guard.repauseAvailableAt(), until + 3 days);

        vm.expectRevert(TreasuryPolicyGuard.Paused.selector);
        _pay();
        vm.expectRevert(TreasuryPolicyGuard.Paused.selector);
        module.exec(safe, address(token), _transferData(dest, 1 ether), SafeOperation.Call);
    }

    function testPauseDoesNotBlockInflows() public {
        vm.prank(guardian);
        guard.pause();
        token.mint(stranger, 5 ether);
        vm.prank(stranger);
        token.transfer(safe, 5 ether); // plain ERC-20 inflow is not a Safe transaction
        assertEq(token.balanceOf(safe), 1_005 ether);
    }

    function testAutoExpiryExactBoundary() public {
        vm.prank(guardian);
        guard.pause();
        uint256 until = guard.pausedUntil();
        vm.warp(until - 1);
        assertTrue(guard.isPaused());
        vm.expectRevert(TreasuryPolicyGuard.Paused.selector);
        _pay();
        vm.warp(until);
        assertFalse(guard.isPaused());
        assertTrue(_pay());
    }

    function testGuardianCooldownExactBoundary() public {
        vm.prank(guardian);
        guard.pause();
        uint256 availableAt = guard.repauseAvailableAt();

        vm.warp(guard.pausedUntil() + 1); // pause ended, cooldown still running
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.RepauseCooldown.selector, availableAt));
        guard.pause();

        vm.warp(availableAt - 1);
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(TreasuryPolicyGuard.RepauseCooldown.selector, availableAt));
        guard.pause();

        vm.warp(availableAt);
        vm.prank(guardian);
        guard.pause();
        assertTrue(guard.isPaused());
    }

    function testGuardianCannotExtendActivePause() public {
        vm.prank(guardian);
        guard.pause();
        vm.warp(block.timestamp + 1 days);
        vm.prank(guardian);
        vm.expectPartialRevert(TreasuryPolicyGuard.RepauseCooldown.selector);
        guard.pause();
    }

    function testAdminPauseIgnoresCooldown() public {
        vm.prank(guardian);
        guard.pause();
        // guardian is in cooldown; ADMIN (this test is the AccessManager admin) pauses any time
        vm.warp(block.timestamp + 1 days);
        vm.expectEmit(true, true, false, true);
        emit TreasuryPaused(communityId, address(this), block.timestamp + 7 days);
        guard.pause();
        assertEq(guard.pausedUntil(), block.timestamp + 7 days);
        // and a guardian is still locked out afterwards
        vm.warp(guard.pausedUntil() + 1 days);
        vm.prank(guardian);
        vm.expectPartialRevert(TreasuryPolicyGuard.RepauseCooldown.selector);
        guard.pause();
    }

    function testStrangerCannotPause() public {
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        guard.pause();
    }

    function testGuardianCannotUnpauseAdminCan() public {
        vm.prank(guardian);
        guard.pause();
        vm.prank(guardian);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        guard.unpause();

        vm.expectEmit(true, true, false, true);
        emit TreasuryUnpaused(communityId, address(this));
        guard.unpause();
        assertFalse(guard.isPaused());
        assertTrue(_pay());
        // cooldown restarts from the unpause instant
        assertEq(guard.repauseAvailableAt(), block.timestamp + 3 days);
    }

    function testUnpauseWhenNotPausedReverts() public {
        vm.expectRevert(TreasuryPolicyGuard.NotPaused.selector);
        guard.unpause();
    }

    function testGuardianHasNoOtherPowers() public {
        vm.startPrank(guardian);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        guard.bindTimelock(guardian);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        adapter.setCallAllowed(address(token), bytes4(0x12345678), true);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, guardian));
        adapter.setDestinationAllowed(guardian, true);
        vm.stopPrank();
    }

    function testParameterOverridesAndDefaults() public {
        _setParam(guard.KEY_PAUSE_SECONDS(), 1 days);
        _setParam(guard.KEY_REPAUSE_COOLDOWN(), 2 days);
        vm.prank(guardian);
        guard.pause();
        assertEq(guard.pausedUntil(), block.timestamp + 1 days);
        assertEq(guard.repauseAvailableAt(), block.timestamp + 3 days);
    }

    function testParamControllerRevertFallsBackToDefaults() public {
        vm.mockCallRevert(address(pc), abi.encodeWithSelector(pc.getUint256.selector), "boom");
        vm.prank(guardian);
        guard.pause(); // recovery-adjacent path never bricks on an external revert
        assertEq(guard.pausedUntil(), block.timestamp + 7 days);
        assertEq(guard.repauseAvailableAt(), block.timestamp + 10 days);
    }
}
