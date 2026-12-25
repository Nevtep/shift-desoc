// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {GuardBase} from "test/safe/GuardBase.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TreasuryAdapter, IRouterWithdrawLike} from "contracts/modules/TreasuryAdapter.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract TreasuryAdapterGuardsTest is GuardBase {
    address internal router = makeAddr("router");
    address internal vault = makeAddr("vault");

    function setUp() public {
        _deployFixture();
    }

    function _assertRejected(address to, bytes memory data, bytes32 expected) internal view {
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(to, 0, data, SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, expected);
    }

    function _assertAllowed(address to, bytes memory data) internal view {
        (bool ok,) = adapter.isSafeTxAllowed(to, 0, data, SafeOperation.Call);
        assertTrue(ok);
    }

    function testConstructorRejectsMissingArguments() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new TreasuryAdapter(address(0), address(registry), communityId);

        vm.expectRevert(Errors.ZeroAddress.selector);
        new TreasuryAdapter(address(manager), address(0), communityId);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community ID cannot be zero"));
        new TreasuryAdapter(address(manager), address(registry), 0);
    }

    function testPolicyCannotNameTheZeroAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        adapter.setTokenAllowed(address(0), true);

        vm.expectRevert(Errors.ZeroAddress.selector);
        adapter.setDestinationAllowed(address(0), true);

        vm.expectRevert(Errors.ZeroAddress.selector);
        adapter.setVaultAdapterAllowed(address(0), true);

        vm.expectRevert(Errors.ZeroAddress.selector);
        adapter.setCapBps(address(0), 1);
    }

    function testSpendCapCannotExceedTheWholeBalance() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "cap too high"));
        adapter.setCapBps(address(token), 10_001);
    }

    function testRouterWithdrawalMustHaveItsExactLength() public {
        bytes memory data = abi.encodeCall(IRouterWithdrawLike.withdrawTreasury, (address(token), 1 ether, safe));
        adapter.setCallAllowed(router, IRouterWithdrawLike.withdrawTreasury.selector, true);
        _assertAllowed(router, data);

        _assertRejected(router, bytes.concat(data, hex"00"), adapter.REASON_BAD_CALLDATA());
    }

    function testVaultTransactionsNeedAnAllowedDestination() public {
        adapter.setVaultAdapterAllowed(vault, true);

        // the vault adapter is not an allowed destination
        bytes memory refused =
            abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_DEST_NOT_ALLOWED());
        vm.expectRevert(refused);
        adapter.buildVaultDepositTx(vault, address(token), 1 ether, "");

        vm.expectRevert(refused);
        adapter.buildVaultWithdrawTx(vault, address(token), 1 ether, stranger, "");
    }

    function testTransferRecipientWithDirtyHighBitsIsRejected() public view {
        uint256 dirty = uint256(uint160(dest)) | (1 << 160);

        _assertAllowed(address(token), _transferData(dest, 1 ether));
        _assertRejected(
            address(token),
            abi.encodeWithSelector(IERC20.transfer.selector, dirty, 1 ether),
            adapter.REASON_BAD_CALLDATA()
        );
    }

    function testApproveMustBeWellFormed() public {
        adapter.setVaultAdapterAllowed(vault, true);
        bytes memory data = abi.encodeCall(IERC20.approve, (vault, 1 ether));
        _assertAllowed(address(token), data);

        _assertRejected(address(token), bytes.concat(data, hex"00"), adapter.REASON_BAD_CALLDATA());

        uint256 dirty = uint256(uint160(vault)) | (1 << 160);
        _assertRejected(
            address(token),
            abi.encodeWithSelector(IERC20.approve.selector, dirty, 1 ether),
            adapter.REASON_BAD_CALLDATA()
        );
    }
}
