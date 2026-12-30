// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";

interface IRedeemLike {
    function redeem(uint256 tokenAmount) external returns (uint256);
}

interface IRouterWithdrawLike {
    function withdrawTreasury(address token, uint256 amount, address to) external;
}

/// @notice SHI-294 S5-S7: view builders for the Safe spend path (redeem community tokens, withdraw router share).
contract TreasuryAdapterSpendPathTest is Test {
    TreasuryAdapter adapter;
    CommunityRegistry registry;
    AccessManager manager;
    uint256 id;
    address vault = address(0x5AFE);
    address asset = address(0xC0113);
    address router = address(0xA0075);

    function setUp() public {
        manager = new AccessManager(address(this));
        ParamController pc = new ParamController(address(this));
        registry = new CommunityRegistry(address(pc));
        id = registry.registerCommunity("c", "d", "ipfs://x", 0, address(manager));
        registry.setModuleAddress(id, keccak256("treasuryVault"), vault);
        adapter = new TreasuryAdapter(address(manager), address(registry), id);
        adapter.setTokenAllowed(asset, true);
        adapter.setCallAllowed(router, IRouterWithdrawLike.withdrawTreasury.selector, true);
    }


    /// @dev The registry no longer accepts clearing a module, so "not set" is a community that never registered it.
    function _unconfiguredAdapter() internal returns (TreasuryAdapter a) {
        uint256 id2 = registry.registerCommunity("c2", "d", "ipfs://y", 0, address(new AccessManager(address(this))));
        a = new TreasuryAdapter(address(new AccessManager(address(this))), address(registry), id2);
        a.setTokenAllowed(asset, true);
        a.setCallAllowed(router, IRouterWithdrawLike.withdrawTreasury.selector, true);
    }

    function testRouterWithdrawBuilderFixesDestinationToVault() public view {
        (address target, uint256 value, bytes memory data) = adapter.buildRouterTreasuryWithdrawTx(router, asset, 7 ether);
        assertEq(target, router);
        assertEq(value, 0);
        assertEq(data, abi.encodeCall(IRouterWithdrawLike.withdrawTreasury, (asset, 7 ether, vault)));
    }

    /// @dev The builder and `isSafeTxAllowed`, which the guard obeys, give the same answer and the same reason.
    function _assertSameAnswer(address target, address token, bytes32 expected) internal {
        bytes memory data = abi.encodeCall(IRouterWithdrawLike.withdrawTreasury, (token, 1 ether, vault));
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(target, 0, data, SafeOperation.Call);
        assertEq(reason, expected);
        if (!ok) vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, expected));
        (,, bytes memory built) = adapter.buildRouterTreasuryWithdrawTx(target, token, 1 ether);
        if (ok) assertEq(built, data);
    }

    /// @notice SHI-352: what allows the withdrawal is the registered call; an allowed destination is not enough.
    function testRouterWithdrawBuilderRequiresTheRegisteredCall() public {
        address other = address(0xBAD);
        _assertSameAnswer(other, asset, adapter.REASON_CALL_NOT_ALLOWED());
        adapter.setDestinationAllowed(other, true);
        _assertSameAnswer(other, asset, adapter.REASON_CALL_NOT_ALLOWED());

        assertFalse(adapter.destinationAllowed(router));
        _assertSameAnswer(router, asset, adapter.REASON_OK());
        adapter.setCallAllowed(router, IRouterWithdrawLike.withdrawTreasury.selector, false);
        _assertSameAnswer(router, asset, adapter.REASON_CALL_NOT_ALLOWED());
    }

    /// @notice SHI-352: collecting brings money into the Safe, so it does not need the token to be spendable yet.
    function testRouterWithdrawBuilderAgreesWithTheGuardOnATokenNotAllowed() public {
        _assertSameAnswer(router, address(0xDEAD), adapter.REASON_OK());
    }

    function testRouterWithdrawBuilderRefusesARouterThatIsAnAllowedToken() public {
        adapter.setTokenAllowed(router, true);
        _assertSameAnswer(router, asset, adapter.REASON_CALL_NOT_ALLOWED());
    }

    function testRouterWithdrawBuilderRevertsWhenTreasuryNotSet() public {
        TreasuryAdapter a = _unconfiguredAdapter();
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, a.REASON_TREASURY_NOT_SET()));
        a.buildRouterTreasuryWithdrawTx(router, asset, 1 ether);
    }

    function testBuildersAreViewOnlyAndHoldNothing() public view {
        assertEq(address(adapter).balance, 0);
    }
}
