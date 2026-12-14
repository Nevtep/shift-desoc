// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {IGovernor} from "@openzeppelin/contracts/governance/IGovernor.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {MembershipTokenERC20Votes} from "contracts/tokens/MembershipTokenERC20Votes.sol";
import {ShiftGovernor} from "contracts/core/ShiftGovernor.sol";
import {ShiftTimelockController} from "contracts/core/ShiftTimelockController.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {SafeHandoffHelper} from "contracts/modules/SafeHandoffHelper.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {GuardBase, GToken} from "./GuardBase.sol";
import {MockCommunityToken} from "./TreasuryGuardLimits.t.sol";

/// @notice SHI-244 T7: the real Safe v1.5.0 owned by the real community Timelock, driven by the real Governor.
///         Provisioning follows SHI-245: admin owner installs the guard, then the helper hands the Safe to the Timelock.
contract TreasuryGovernanceFlowTest is GuardBase {
    uint256 internal constant MIN_DELAY = 2 days;

    ShiftTimelockController internal tl;
    ShiftGovernor internal governor;
    MembershipTokenERC20Votes internal membership;
    address internal voter = makeAddr("voter");
    address internal canceller = makeAddr("canceller");

    struct Call {
        address[] targets;
        uint256[] values;
        bytes[] datas;
        bytes32 descriptionHash;
    }

    function _owners() internal view override returns (address[] memory o) {
        o = new address[](1);
        o[0] = address(this); // deployer is the temporary admin owner (phase 1)
    }

    function setUp() public {
        tl = new ShiftTimelockController(MIN_DELAY, new address[](0), new address[](0), address(this));
        timelock = address(tl);
        _deployFixture();

        membership = new MembershipTokenERC20Votes("Membership", "MEM", 1, address(manager), address(pc));
        governor = new ShiftGovernor(address(membership), tl);
        tl.grantRole(tl.PROPOSER_ROLE(), address(governor));
        tl.grantRole(tl.EXECUTOR_ROLE(), address(governor));
        tl.grantRole(tl.CANCELLER_ROLE(), address(governor));
        manager.grantRole(manager.ADMIN_ROLE(), address(tl), 0);

        membership.mint(voter, 100 ether, "bootstrap");
        vm.prank(voter);
        membership.delegate(voter);
        vm.roll(block.number + 1);

        // phase 1: admin owner installs the guard and configures the static policy
        _installGuard(address(this));
        guard.bindTimelock(address(tl));
        // phase 2: staged handoff in one guarded delegatecall
        assertTrue(
            _execRaw(address(this), helper, abi.encodeCall(SafeHandoffHelper.completeHandoff, (address(tl))), SafeOperation.DelegateCall)
        );
        assertTrue(guard.isGovernanceState());

        // finalize: bootstrap privileges revoked
        tl.revokeRole(tl.DEFAULT_ADMIN_ROLE(), address(this));
        manager.revokeRole(manager.ADMIN_ROLE(), address(this));
    }

    /*//////////////////////////// helpers ////////////////////////////*/

    function _call(address target, bytes memory data) internal pure returns (Call memory c) {
        c.targets = new address[](1);
        c.values = new uint256[](1);
        c.datas = new bytes[](1);
        c.targets[0] = target;
        c.datas[0] = data;
    }

    function _two(address t1, bytes memory d1, address t2, bytes memory d2) internal pure returns (Call memory c) {
        c.targets = new address[](2);
        c.values = new uint256[](2);
        c.datas = new bytes[](2);
        (c.targets[0], c.datas[0]) = (t1, d1);
        (c.targets[1], c.datas[1]) = (t2, d2);
    }

    function _propose(Call memory c, string memory description) internal returns (uint256 id) {
        c.descriptionHash = keccak256(bytes(description));
        vm.prank(voter);
        id = governor.propose(c.targets, c.values, c.datas, description);
        vm.roll(governor.proposalSnapshot(id) + 1);
        vm.prank(voter);
        governor.castVote(id, 1);
        vm.roll(governor.proposalDeadline(id) + 1);
        governor.queue(c.targets, c.values, c.datas, c.descriptionHash);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Queued));
    }

    function _execute(Call memory c) internal {
        vm.warp(block.timestamp + MIN_DELAY);
        governor.execute(c.targets, c.values, c.datas, c.descriptionHash);
    }

    function _opId(Call memory c) internal view returns (bytes32) {
        return tl.hashOperationBatch(c.targets, c.values, c.datas, 0, bytes20(address(governor)) ^ c.descriptionHash);
    }

    function _safeCall(address to, bytes memory inner) internal view returns (bytes memory) {
        return harness.execData(address(tl), to, 0, inner, SafeOperation.Call);
    }

    /// @dev governance registers token/destination/calls through proposals (the deployer no longer has any power)
    function _allowViaGovernance() internal {
        Call memory c = _two(
            address(adapter), abi.encodeCall(TreasuryAdapter.setTokenAllowed, (address(token), true)),
            address(adapter), abi.encodeCall(TreasuryAdapter.setDestinationAllowed, (dest, true))
        );
        _propose(c, "allow token and destination");
        _execute(c);
    }

    /*//////////////////////////// tests ////////////////////////////*/

    function testDeployerHasNoPowerAfterHandoff() public {
        vm.expectPartialRevert(IAccessManaged.AccessManagedUnauthorized.selector);
        adapter.setDestinationAllowed(dest, true);
        vm.expectRevert(bytes("GS026"));
        _exec(address(this), address(token), _transferData(dest, 1));
        address[] memory owners = ISafe(safe).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], address(tl));
    }

    function testSpendProposalThroughGovernorTimelockAndSafeWithoutSignatureRound() public {
        _allowViaGovernance();
        (address target, uint256 value, bytes memory data) = adapter.buildSafeExecTx(address(token), 0, _transferData(dest, 10 ether));
        assertEq(target, safe);
        Call memory c = _call(target, data);
        assertEq(value, 0);
        _propose(c, "pay 10");
        _execute(c);
        assertEq(token.balanceOf(dest), 10 ether);
    }

    /// @dev The real veto: only the Governor holds CANCELLER_ROLE (deployment grants nothing else), so the proposer
    ///      cancels while the proposal is Pending and a queued operation cannot be cancelled by anyone else.
    function testProposerCancelWhilePendingIsTheVeto() public {
        _allowViaGovernance();
        (address target,, bytes memory data) = adapter.buildSafeExecTx(address(token), 0, _transferData(dest, 10 ether));
        Call memory c = _call(target, data);
        c.descriptionHash = keccak256(bytes("pay 10 (to be vetoed)"));
        vm.prank(voter);
        uint256 id = governor.propose(c.targets, c.values, c.datas, "pay 10 (to be vetoed)");
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Pending));
        vm.prank(voter);
        governor.cancel(c.targets, c.values, c.datas, c.descriptionHash);
        assertEq(uint8(governor.state(id)), uint8(IGovernor.ProposalState.Canceled));
        vm.roll(governor.proposalDeadline(id) + 1);
        vm.warp(block.timestamp + MIN_DELAY);
        vm.expectPartialRevert(IGovernor.GovernorUnexpectedProposalState.selector);
        governor.execute(c.targets, c.values, c.datas, c.descriptionHash);
        assertEq(token.balanceOf(dest), 0);
    }

    function testQueuedOperationCannotBeCancelledByAnEoa() public {
        _allowViaGovernance();
        (address target,, bytes memory data) = adapter.buildSafeExecTx(address(token), 0, _transferData(dest, 10 ether));
        Call memory c = _call(target, data);
        _propose(c, "pay 10 (queued)");
        bytes32 opId = _opId(c);
        assertFalse(tl.hasRole(tl.CANCELLER_ROLE(), canceller));
        vm.prank(canceller);
        vm.expectPartialRevert(bytes4(keccak256("AccessControlUnauthorizedAccount(address,bytes32)")));
        tl.cancel(opId);
        assertTrue(tl.isOperationPending(opId));
    }

    function testAllowDestinationAndPayInOneProposal() public {
        _allowViaGovernance();
        address fresh = makeAddr("freshDestination");
        // the payload cannot be built by the adapter yet (fresh is not allowed); the guard reads the allowlist at execution time
        Call memory c = _two(
            address(adapter), abi.encodeCall(TreasuryAdapter.setDestinationAllowed, (fresh, true)),
            safe, _safeCall(address(token), _transferData(fresh, 7 ether))
        );
        _propose(c, "allow fresh destination and pay");
        _execute(c);
        assertEq(token.balanceOf(fresh), 7 ether);
        // the same payment to a destination that was never allowed fails closed
        address never = makeAddr("never");
        Call memory bad = _call(safe, _safeCall(address(token), _transferData(never, 1 ether)));
        _propose(bad, "pay a never-allowed destination");
        vm.warp(block.timestamp + MIN_DELAY);
        vm.expectPartialRevert(TreasuryPolicyGuard.PolicyRejected.selector);
        governor.execute(bad.targets, bad.values, bad.datas, bad.descriptionHash);
    }

    function testOptionalLimitsTurnedOnByGovernanceParameter() public {
        _allowViaGovernance();
        // limits are OFF by default: a large spend works
        Call memory big = _call(safe, _safeCall(address(token), _transferData(dest, 400 ether)));
        _propose(big, "big spend");
        _execute(big);
        // the community turns the window limit on (10% of the window-start balance)
        Call memory on = _call(address(pc), abi.encodeCall(ParamController.setUint256, (communityId, guard.KEY_WINDOW_BPS(), 1_000)));
        _propose(on, "enable window limit");
        _execute(on);
        Call memory over = _call(safe, _safeCall(address(token), _transferData(dest, 100 ether))); // 10% of 600 = 60
        _propose(over, "spend above the window cap");
        vm.warp(block.timestamp + MIN_DELAY);
        vm.expectPartialRevert(TreasuryPolicyGuard.WindowCapExceeded.selector);
        governor.execute(over.targets, over.values, over.datas, over.descriptionHash);
        Call memory ok = _call(safe, _safeCall(address(token), _transferData(dest, 60 ether)));
        _propose(ok, "spend within the window cap");
        _execute(ok);
        assertEq(token.balanceOf(dest), 460 ether);
    }

    function testRedeemCommunityTokensThroughGovernance() public {
        _allowViaGovernance();
        GToken usdc = new GToken();
        MockCommunityToken ct = new MockCommunityToken(IERC20(address(usdc)), safe);
        usdc.mint(address(ct), 10_000 ether);
        ct.mint(safe, 500 ether); // the RevenueRouter treasury share arrives as community tokens

        Call memory reg = _two(
            address(adapter), abi.encodeCall(TreasuryAdapter.setTokenAllowed, (address(ct), true)),
            address(adapter), abi.encodeCall(TreasuryAdapter.setCallAllowed, (address(ct), MockCommunityToken.redeem.selector, true))
        );
        _propose(reg, "register community token and redeem");
        _execute(reg);

        (address target,, bytes memory data) =
            adapter.buildSafeExecTx(address(ct), 0, abi.encodeCall(MockCommunityToken.redeem, (200 ether)));
        Call memory c = _call(target, data);
        _propose(c, "redeem community tokens for USDC");
        _execute(c);
        assertEq(ct.balanceOf(safe), 300 ether);
        assertEq(usdc.balanceOf(safe), 200 ether); // amount - fee + fee (fee returns to treasury == Safe)
    }

    function testAdminOpsFromGovernanceAreAnnounceThenExecute() public {
        // recovery: replace the guard through governance. Announce first (ADMIN = Timelock), then execute.
        TreasuryPolicyGuard guard2 =
            new TreasuryPolicyGuard(safe, communityId, address(manager), address(adapter), address(pc), helper, helper.codehash);
        bytes memory inner = abi.encodeCall(ISafe.setGuard, (address(guard2)));
        Call memory announce = _call(address(guard), abi.encodeCall(TreasuryPolicyGuard.announceAdminOp, (guard.adminOpHash(safe, 0, inner, SafeOperation.Call))));
        _propose(announce, "announce guard replacement");
        _execute(announce);

        Call memory run = _call(safe, _safeCall(safe, inner));
        _propose(run, "execute guard replacement");
        // the announcement delay (2 days) elapsed while the proposal waited, so ETA is reached
        _execute(run);
        assertEq(address(uint160(uint256(bytes32(ISafe(safe).getStorageAt(uint256(bytes32(0x4a204f620c8c5ccdca3fd54d003badd85ba500436a431f0cbda4f558c93c34c8)), 1))))), address(guard2));
    }
}
