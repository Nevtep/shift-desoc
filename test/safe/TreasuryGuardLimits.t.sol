// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {GuardBase, GModule, GToken, RevertingBalanceToken} from "./GuardBase.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";

/// @notice A redeemable token: burns the holder's tokens, pays USDC 1:1 minus a fee that goes to treasury.
contract MockCommunityToken is ERC20 {
    IERC20 public immutable usdc;
    address public treasury;
    uint256 public constant FEE_BPS = 500;

    constructor(IERC20 _usdc, address _treasury) ERC20("CT", "CT") {
        usdc = _usdc;
        treasury = _treasury;
    }

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function redeemFor(address holder, uint256 amount) external returns (uint256 net) {
        _burn(holder, amount);
        uint256 fee = (amount * FEE_BPS) / 10_000;
        net = amount - fee;
        usdc.transfer(holder, net);
        usdc.transfer(treasury, fee);
    }
}

/// @notice Registered call target that redeems the caller's tokens. A call on the token itself is refused while the token
///         is allowed (SHI-352).
contract Redeemer {
    MockCommunityToken public immutable ct;

    constructor(MockCommunityToken _ct) {
        ct = _ct;
    }

    function redeem(uint256 amount) external {
        ct.redeemFor(msg.sender, amount);
    }
}

/// @notice Registered call target that moves tokens out and back inside one transaction.
contract Bouncer {
    function bounce(GToken t, address safe, uint256 amount) external {
        t.forceTransfer(safe, address(this), amount);
        t.forceTransfer(address(this), safe, amount);
    }

    function drain(GToken t, address safe, uint256 amount) external {
        t.forceTransfer(safe, address(this), amount);
    }
}

/// @notice SHI-244 T3: optional limits (OFF by default), accounting by balance delta, approve, redeem.
contract TreasuryGuardLimitsTest is GuardBase {
    GModule internal module;
    uint256 internal constant WINDOW = 30 days;

    event SpendExecuted(
        uint256 indexed communityId, address indexed token, uint256 amount, uint256 windowSpent, uint256 windowCap
    );

    function setUp() public {
        _deployFixture();
        module = new GModule();
        _selfCall(timelock, abi.encodeCall(ISafeEnable.enableModule, (address(module))));
        _installGuard(timelock);
        guard.setAllowedModule(address(module), true); // modules must be allow-listed (post-invariant)
    }

    function _pay(uint256 amount) internal returns (bool) {
        return _exec(timelock, address(token), _transferData(dest, amount));
    }

    function _absKey(address t) internal view returns (bytes32) {
        return guard.windowAbsKey(t);
    }

    /*////////////////////////// limits OFF by default (D4) //////////////////////////*/

    function testLimitsOffByDefaultSpendEverything() public {
        assertTrue(_pay(1_000 ether));
        assertEq(token.balanceOf(safe), 0);
        (bool active,,,) = guard.windowStatus(address(token));
        assertFalse(active);
    }

    function testLimitsOffReadNoBalances() public {
        vm.expectCall(address(token), abi.encodeWithSelector(IERC20.balanceOf.selector), 0);
        assertTrue(_pay(10 ether));
    }

    function testRevertingTokenWithLimitsOffCannotBlockOtherSpends() public {
        RevertingBalanceToken bad = new RevertingBalanceToken();
        bad.mint(safe, 5 ether);
        adapter.setTokenAllowed(address(bad), true);
        // limits off for `bad` and for `token`: both spends work, no balance read at all
        assertTrue(_exec(timelock, address(bad), _transferData(dest, 1 ether)));
        assertTrue(_pay(1 ether));
        // a limit on `token` still never touches `bad`
        adapter.setCapBps(address(token), 5_000);
        assertTrue(_exec(timelock, address(bad), _transferData(dest, 1 ether)));
        assertTrue(_pay(100 ether));
    }

    /*////////////////////////// per-tx cap (capBps) //////////////////////////*/

    function testPerTxCapEnforcedByDeltaOnRegisteredCall() public {
        Bouncer b = new Bouncer();
        adapter.setCallAllowed(address(b), Bouncer.drain.selector, true);
        adapter.setCapBps(address(token), 1_000); // 10% of 1000
        bytes memory d100 = abi.encodeCall(Bouncer.drain, (token, safe, 100 ether));
        assertTrue(_exec(timelock, address(b), d100));
        // 10% of the remaining 900 is 90: draining 91 now exceeds the cap measured by delta
        bytes memory d91 = abi.encodeCall(Bouncer.drain, (token, safe, 91 ether));
        vm.expectRevert(
            abi.encodeWithSelector(TreasuryPolicyGuard.CapExceeded.selector, address(token), 91 ether, 90 ether)
        );
        _exec(timelock, address(b), d91);
    }

    function testPerTxCapOffMeansNoSnapshotForThatDimension() public {
        Bouncer b = new Bouncer();
        adapter.setCallAllowed(address(b), Bouncer.drain.selector, true);
        vm.expectCall(address(token), abi.encodeWithSelector(IERC20.balanceOf.selector), 0);
        assertTrue(_exec(timelock, address(b), abi.encodeCall(Bouncer.drain, (token, safe, 999 ether))));
    }

    /*////////////////////////// window cap //////////////////////////*/

    function testWindowCapByBps() public {
        _setParam(guard.KEY_WINDOW_BPS(), 2_000); // 20%
        (bool active,,,) = guard.windowStatus(address(token));
        assertTrue(active);
        vm.expectEmit(true, true, false, true);
        emit SpendExecuted(communityId, address(token), 100 ether, 100 ether, 200 ether);
        assertTrue(_pay(100 ether));
        assertTrue(_pay(100 ether));
        (, uint256 start, uint256 cap, uint256 spent) = guard.windowStatus(address(token));
        assertEq(start, block.timestamp);
        assertEq(cap, 200 ether);
        assertEq(spent, 200 ether);
        vm.expectRevert(
            abi.encodeWithSelector(TreasuryPolicyGuard.WindowCapExceeded.selector, address(token), 200 ether + 1, 200 ether)
        );
        _pay(1);
    }

    function testWindowCapAbsoluteOverridesBps() public {
        _setParam(guard.KEY_WINDOW_BPS(), 2_000);
        _setParam(_absKey(address(token)), 50 ether);
        assertTrue(_pay(50 ether));
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        _pay(1);
    }

    function testWindowActiveWithAbsoluteOnly() public {
        _setParam(_absKey(address(token)), 30 ether); // bps stays 0
        (bool active,,,) = guard.windowStatus(address(token));
        assertTrue(active);
        assertTrue(_pay(30 ether));
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        _pay(1);
    }

    function testWindowBoundaryExactAndRollover() public {
        _setParam(guard.KEY_WINDOW_BPS(), 2_000);
        assertTrue(_pay(100 ether)); // window starts, cap 200 of 1000
        // Not `block.timestamp`: the IR compiler may read it again after a warp.
        uint256 start = vm.getBlockTimestamp();
        vm.warp(start + WINDOW - 1);
        assertTrue(_pay(100 ether)); // same window
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        _pay(1);
        vm.warp(start + WINDOW); // exact boundary: new window, cap = 20% of 800
        assertTrue(_pay(160 ether));
        (, uint256 s2, uint256 cap2, uint256 spent2) = guard.windowStatus(address(token));
        assertEq(s2, start + WINDOW);
        assertEq(cap2, 160 ether);
        assertEq(spent2, 160 ether);
    }

    function testTwoTimesAtBoundaryIsAcceptedBehavior() public {
        _setParam(_absKey(address(token)), 100 ether);
        uint256 t0 = block.timestamp;
        assertTrue(_pay(100 ether));
        vm.warp(t0 + WINDOW); // first instant of the next window
        assertTrue(_pay(100 ether)); // 200 in two consecutive instants: documented accepted limit
    }

    function testWindowParamsChangeOnlyAffectNextWindow() public {
        _setParam(guard.KEY_WINDOW_BPS(), 1_000);
        assertTrue(_pay(50 ether)); // cap 100
        _setParam(guard.KEY_WINDOW_BPS(), 9_000);
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        _pay(51 ether); // cap fixed at window start
    }

    function testCustomWindowSeconds() public {
        _setParam(guard.KEY_WINDOW_BPS(), 1_000);
        _setParam(guard.KEY_WINDOW_SECONDS(), 1 days);
        assertTrue(_pay(100 ether));
        vm.warp(block.timestamp + 1 days);
        assertTrue(_pay(90 ether)); // new window, 10% of 900
    }

    function testApproveCountedAtApprovalTime() public {
        _setParam(_absKey(address(token)), 200 ether);
        address spender = makeAddr("vaultAdapter");
        adapter.setVaultAdapterAllowed(spender, true);
        assertTrue(_exec(timelock, address(token), abi.encodeCall(IERC20.approve, (spender, 150 ether))));
        (,, uint256 cap, uint256 spent) = guard.windowStatus(address(token));
        assertEq(cap, 200 ether);
        assertEq(spent, 150 ether);
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        _pay(51 ether);
        assertTrue(_pay(50 ether));
    }

    function testApproveNotCountedWhenWindowOff() public {
        address spender = makeAddr("vaultAdapter");
        adapter.setVaultAdapterAllowed(spender, true);
        vm.expectCall(address(token), abi.encodeWithSelector(IERC20.balanceOf.selector), 0);
        assertTrue(_exec(timelock, address(token), abi.encodeCall(IERC20.approve, (spender, 999 ether))));
    }

    function testModuleTransactionAboveWindowCapReverts() public {
        _setParam(_absKey(address(token)), 10 ether);
        assertTrue(module.exec(safe, address(token), _transferData(dest, 10 ether), SafeOperation.Call));
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        module.exec(safe, address(token), _transferData(dest, 1 ether), SafeOperation.Call);
    }

    /*////////////////////////// redeem (D3) //////////////////////////*/

    function _redeemFixture() internal returns (MockCommunityToken ct, GToken usdc, address redeemer) {
        usdc = new GToken();
        ct = new MockCommunityToken(IERC20(address(usdc)), safe);
        usdc.mint(address(ct), 10_000 ether);
        ct.mint(safe, 1_000 ether);
        redeemer = address(new Redeemer(ct));
        adapter.setCallAllowed(redeemer, Redeemer.redeem.selector, true);
        adapter.setTokenAllowed(address(ct), true);
        adapter.setTokenAllowed(address(usdc), true);
    }

    function testRedeemWorksWithLimitsOffAndTakesNoSnapshot() public {
        (MockCommunityToken ct, GToken usdc, address redeemer) = _redeemFixture();
        vm.expectCall(address(ct), abi.encodeWithSelector(IERC20.balanceOf.selector), 0);
        vm.expectCall(address(usdc), abi.encodeWithSelector(IERC20.balanceOf.selector), 0);
        assertTrue(_exec(timelock, redeemer, abi.encodeCall(Redeemer.redeem, (200 ether))));
    }

    function testRedeemNetUsdcEqualsAmountBecauseFeeReturnsToSafe() public {
        (MockCommunityToken ct, GToken usdc, address redeemer) = _redeemFixture();
        assertTrue(_exec(timelock, redeemer, abi.encodeCall(Redeemer.redeem, (200 ether))));
        assertEq(ct.balanceOf(safe), 800 ether);
        // net USDC for the Safe: amount - fee + fee = amount (fee returns to treasury == Safe)
        assertEq(usdc.balanceOf(safe), 200 ether);
    }

    function testRedeemBurnCountsAsOutflowUsdcArrivalDoesNot() public {
        (MockCommunityToken ct, GToken usdc, address redeemer) = _redeemFixture();
        _setParam(_absKey(address(ct)), 300 ether); // limit only the community token
        assertTrue(_exec(timelock, redeemer, abi.encodeCall(Redeemer.redeem, (200 ether))));
        (bool activeCt,, uint256 cap, uint256 spent) = guard.windowStatus(address(ct));
        assertTrue(activeCt);
        assertEq(cap, 300 ether);
        assertEq(spent, 200 ether); // burned tokens are the outflow
        (bool activeUsdc,,,) = guard.windowStatus(address(usdc));
        assertFalse(activeUsdc); // the USDC inflow was never a negative outflow
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        _exec(timelock, redeemer, abi.encodeCall(Redeemer.redeem, (101 ether)));
    }

    function testRedeemUsdcInflowNeverNetsAgainstOutflow() public {
        (MockCommunityToken ct, GToken usdc, address redeemer) = _redeemFixture();
        _setParam(_absKey(address(ct)), 100 ether);
        _setParam(_absKey(address(usdc)), 100 ether);
        // outflow of ct = 150 > cap 100 even though usdc inflow (150) is larger: never netted across tokens
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        _exec(timelock, redeemer, abi.encodeCall(Redeemer.redeem, (150 ether)));
    }

    /*////////////////////////// documented blind spots (accepted) //////////////////////////*/

    function testSameTxRoundTripIsNotCounted() public {
        Bouncer b = new Bouncer();
        adapter.setCallAllowed(address(b), Bouncer.bounce.selector, true);
        _setParam(_absKey(address(token)), 1 ether);
        assertTrue(_exec(timelock, address(b), abi.encodeCall(Bouncer.bounce, (token, safe, 900 ether))));
        (,,, uint256 spent) = guard.windowStatus(address(token));
        assertEq(spent, 0); // pinned: a transaction that returns the funds in the same tx nets to zero
    }

    /*////////////////////////// fuzz //////////////////////////*/

    function testFuzzWindowSpentNeverExceedsCap(uint96 bps, uint96[6] memory amounts, uint32 warpBy) public {
        bps = uint96(bound(bps, 1, 10_000));
        _setParam(guard.KEY_WINDOW_BPS(), bps);
        for (uint256 i; i < amounts.length; ++i) {
            uint256 bal = token.balanceOf(safe);
            uint256 amt = bound(amounts[i], 0, bal);
            if (amt == 0) continue;
            if (i == 3) vm.warp(block.timestamp + bound(warpBy, 0, 40 days));
            (,, uint256 capBefore, uint256 spentBefore) = guard.windowStatus(address(token));
            vm.prank(timelock);
            try ISafeExec(safe).execTransaction(
                address(token), 0, _transferData(dest, amt), SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), _sig(timelock)
            ) {
                (,, uint256 cap, uint256 spent) = guard.windowStatus(address(token));
                assertLe(spent, cap, "windowSpent <= windowCap");
                capBefore;
                spentBefore;
            } catch {}
        }
    }
}

interface ISafeEnable {
    function enableModule(address module) external;
}

interface ISafeExec {
    function execTransaction(
        address to,
        uint256 value,
        bytes calldata data,
        SafeOperation operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes memory signatures
    ) external payable returns (bool success);
}
