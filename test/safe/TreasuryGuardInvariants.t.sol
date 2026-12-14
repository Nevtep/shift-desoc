// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardBase, GToken, RevertingBalanceToken} from "./GuardBase.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {CommonBase} from "forge-std/Base.sol";
import {StdCheats} from "forge-std/StdCheats.sol";
import {StdUtils} from "forge-std/StdUtils.sol";

/// @notice Random spends, window changes and time travel against the real Safe + guard.
contract SpendHandler is CommonBase, StdCheats, StdUtils {
    ISafe public safe;
    TreasuryPolicyGuard public guard;
    GToken public token;
    RevertingBalanceToken public badToken;
    address public timelock;
    address public dest;
    address public pcAddr;
    uint256 public communityId;
    bool public windowsEnabled;
    bytes32 internal keyWindowBps;

    uint256 public okSpends;
    uint256 public badTokenFailures;
    uint256 public windowViolations;
    uint256 public limitedSpends;

    // independent ghost ledger: real Safe balances, never the guard's own accounting
    uint256 internal ghostStart;
    uint256 internal ghostStartBalance;
    uint256 internal ghostBps;
    uint256 internal ghostOut;

    constructor(
        ISafe _safe,
        TreasuryPolicyGuard _guard,
        GToken _token,
        RevertingBalanceToken _bad,
        address _timelock,
        address _dest,
        address _pc,
        uint256 _communityId,
        bool _windowsEnabled
    ) {
        windowsEnabled = _windowsEnabled;
        keyWindowBps = _guard.KEY_WINDOW_BPS();
        safe = _safe;
        guard = _guard;
        token = _token;
        badToken = _bad;
        timelock = _timelock;
        dest = _dest;
        pcAddr = _pc;
        communityId = _communityId;
    }

    function _sig() internal view returns (bytes memory) {
        return abi.encodePacked(bytes32(uint256(uint160(timelock))), bytes32(0), uint8(1));
    }

    function spend(uint256 amount) external {
        amount = bound(amount, 1, 400 ether);
        uint256 pre = token.balanceOf(address(safe));
        uint256 bpsNow = _bps();
        vm.prank(timelock);
        try safe.execTransaction(
            address(token),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", dest, amount),
            SafeOperation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            _sig()
        ) {
            ++okSpends;
            if (bpsNow > 0) {
                ++limitedSpends;
                if (ghostStart == 0 || block.timestamp >= ghostStart + 30 days) {
                    ghostStart = block.timestamp;
                    ghostStartBalance = pre;
                    ghostBps = bpsNow;
                    ghostOut = 0;
                }
                ghostOut += pre - token.balanceOf(address(safe));
                // the real outflow inside one window may never exceed the cap fixed at the window start
                if (ghostOut > (ghostStartBalance * ghostBps) / 10_000) ++windowViolations;
            }
        } catch {}
    }

    /// @dev the reverting-balance token must always be spendable: the guard never reads it (limits off)
    function spendBadToken(uint256 amount) external {
        if (windowsEnabled) return; // with a window limit on, the guard legitimately reads balances
        amount = bound(amount, 1, 1 ether);
        vm.prank(timelock);
        try safe.execTransaction(
            address(badToken),
            0,
            abi.encodeWithSignature("transfer(address,uint256)", dest, amount),
            SafeOperation.Call,
            0,
            0,
            0,
            address(0),
            payable(address(0)),
            _sig()
        ) {} catch {
            ++badTokenFailures;
        }
    }

    function _bps() internal view returns (uint256) {
        (bool ok, bytes memory ret) =
            pcAddr.staticcall(abi.encodeWithSignature("getUint256(uint256,bytes32)", communityId, keyWindowBps));
        require(ok, "param read failed");
        return abi.decode(ret, (uint256));
    }

    function setWindowBps(uint256 bps) external {
        if (!windowsEnabled) return;
        vm.prank(timelock);
        (bool ok,) = pcAddr.call(
            abi.encodeWithSignature("setUint256(uint256,bytes32,uint256)", communityId, keyWindowBps, bound(bps, 0, 10_000))
        );
        require(ok, "setWindowBps must succeed (a swallowed failure would make the invariant vacuous)");
    }

    function warp(uint256 secs) external {
        vm.warp(block.timestamp + bound(secs, 0, 45 days));
    }
}

abstract contract InvariantsBase is GuardBase {
    function _windowsEnabled() internal pure virtual returns (bool);

    SpendHandler internal handler;
    RevertingBalanceToken internal bad;

    function setUp() public {
        _deployFixture();
        _installGuard(timelock);
        bad = new RevertingBalanceToken();
        bad.mint(safe, 1_000_000 ether);
        // with a window limit on the guard snapshots EVERY allowed token, so a token whose balanceOf reverts
        // (fail closed) can only coexist with limits that are off: it joins the limits-off campaign only
        if (!_windowsEnabled()) adapter.setTokenAllowed(address(bad), true);
        token.mint(safe, 1_000_000 ether);
        handler = new SpendHandler(ISafe(safe), guard, token, bad, timelock, dest, address(pc), communityId, _windowsEnabled());
        targetContract(address(handler));
    }
}

/// @dev random window limits on and off: real Safe outflow never exceeds the cap fixed at the window start
contract TreasuryGuardWindowInvariantsTest is InvariantsBase {
    function _windowsEnabled() internal pure override returns (bool) {
        return true;
    }

    /// @dev "Safe outflow per window <= cap when the window is active"
    function invariant_windowSpentNeverExceedsCap() public view {
        assertEq(handler.windowViolations(), 0);
    }

    /// @dev guards against a vacuous campaign: spends under an active window limit really happened
    function afterInvariant() public view {
        assertGt(handler.limitedSpends(), 0, "no spend ever ran under an active window limit");
    }
}

/// @dev limits never configured: a token whose balanceOf reverts is never blocked
contract TreasuryGuardLimitsOffInvariantsTest is InvariantsBase {
    function _windowsEnabled() internal pure override returns (bool) {
        return false;
    }

    /// @dev "limits off => no token reads": a token whose balanceOf reverts is never blocked
    function invariant_limitsOffNeverReadsBalances() public view {
        assertEq(handler.badTokenFailures(), 0);
    }
}

contract TreasuryGuardHandlerSanityTest is InvariantsBase {
    function _windowsEnabled() internal pure override returns (bool) {
        return true;
    }

    function testHandlerReallyTurnsLimitsOnAndSpendsUnderThem() public {
        handler.setWindowBps(5_000);
        handler.spend(10 ether);
        assertEq(handler.okSpends(), 1, "spend executed");
        assertEq(handler.limitedSpends(), 1);
        (bool active,,,) = guard.windowStatus(address(token));
        assertTrue(active, "limit is really on in the guard");
    }
}
