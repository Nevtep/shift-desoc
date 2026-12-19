// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardBase, GToken} from "test/safe/GuardBase.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {SafeHandoffHelper} from "contracts/modules/SafeHandoffHelper.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract Counter {
    uint256 public count;

    function bump() external {
        ++count;
    }
}

contract NoApproveToken is GToken {
    function approve(address, uint256) public pure override returns (bool) {
        revert("approve refused");
    }
}

/// @dev The Safe is in its admin state: owned by admin1, not yet by the Timelock
contract TreasuryPolicyGuardGuardsTest is GuardBase {
    function _owners() internal view override returns (address[] memory o) {
        o = new address[](1);
        o[0] = admin1;
    }

    function setUp() public {
        _deployFixture();
        _installGuard(admin1);
    }

    function _new(address safe_, uint256 community, address authority, address adapter_, address params, address helper_)
        internal
    {
        new TreasuryPolicyGuard(safe_, community, authority, adapter_, params, helper_, helper_.codehash);
    }

    function testConstructorRejectsMissingArguments() public {
        address am = address(manager);
        address ad = address(adapter);
        address params = address(pc);

        vm.expectRevert(Errors.ZeroAddress.selector);
        _new(address(0), communityId, am, ad, params, helper);
        vm.expectRevert(Errors.ZeroAddress.selector);
        _new(safe, communityId, address(0), ad, params, helper);
        vm.expectRevert(Errors.ZeroAddress.selector);
        _new(safe, communityId, am, address(0), params, helper);
        vm.expectRevert(Errors.ZeroAddress.selector);
        _new(safe, communityId, am, ad, address(0), helper);
        vm.expectRevert(Errors.ZeroAddress.selector);
        _new(safe, communityId, am, ad, params, address(0));

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community ID cannot be zero"));
        _new(safe, 0, am, ad, params, helper);
    }

    function testHandoffIsRefusedWhenTheHelpersCodeChanged() public {
        guard.bindTimelock(timelock);
        vm.etch(helper, hex"00");

        vm.expectRevert(TreasuryPolicyGuard.HandoffInvalid.selector);
        _execRaw(
            admin1, helper, abi.encodeCall(SafeHandoffHelper.completeHandoff, (timelock)), SafeOperation.DelegateCall
        );
    }

    function testAnAnnouncedOperationWithoutItsArgumentIsRefused() public {
        bytes memory data = abi.encodePacked(ISafe.setGuard.selector);
        guard.announceAdminOp(guard.adminOpHash(safe, 0, data, SafeOperation.Call));
        vm.warp(block.timestamp + guard.DEFAULT_ADMIN_DELAY());

        vm.expectRevert(TreasuryPolicyGuard.SelfCallForbidden.selector);
        _selfCall(admin1, data);
    }

    function testSpendsStopWhenTheTokenListCannotBeRead() public {
        vm.mockCallRevert(address(adapter), abi.encodeCall(TreasuryAdapter.allowedTokens, ()), "down");

        vm.expectRevert(TreasuryPolicyGuard.PolicyUnavailable.selector);
        _exec(admin1, address(token), _transferData(dest, 1 ether));
    }

    function testARegisteredCallNeedsNoLimitsWhenNoTokenIsAllowed() public {
        Counter target = new Counter();
        adapter.setTokenAllowed(address(token), false);
        adapter.setCallAllowed(address(target), Counter.bump.selector, true);

        vm.expectCall(address(pc), abi.encodeCall(pc.getUint256, (communityId, guard.KEY_WINDOW_BPS())), 0);
        assertTrue(_exec(admin1, address(target), abi.encodeCall(Counter.bump, ())));
        assertEq(target.count(), 1);
    }

    function testAFailedApprovalDoesNotUseTheWindow() public {
        address refusing = address(new NoApproveToken());
        adapter.setTokenAllowed(refusing, true);
        adapter.setVaultAdapterAllowed(dest, true);
        _setParam(guard.windowAbsKey(refusing), 100 ether);

        // a non-zero safeTxGas makes the Safe report the inner failure instead of reverting
        vm.prank(admin1);
        bool ok = ISafe(safe).execTransaction(
            refusing,
            0,
            abi.encodeCall(IERC20.approve, (dest, 500 ether)),
            SafeOperation.Call,
            100_000,
            0,
            0,
            address(0),
            payable(address(0)),
            _sig(admin1)
        );

        assertFalse(ok);
        (bool active,,, uint256 spent) = guard.windowStatus(refusing);
        assertTrue(active);
        assertEq(spent, 0);
    }

    function testAWindowAbove100PercentIsCappedAtTheBalance() public {
        _setParam(guard.KEY_WINDOW_BPS(), 20_000);

        assertTrue(_exec(admin1, address(token), _transferData(dest, 1 ether)));

        (,, uint256 cap,) = guard.windowStatus(address(token));
        assertEq(cap, 1_000 ether);
    }
}
