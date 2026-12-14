// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";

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
    uint256 id;
    address vault = address(0x5AFE);
    address communityToken = address(0xC0113);
    address router = address(0xA0075);

    function setUp() public {
        AccessManager manager = new AccessManager(address(this));
        ParamController pc = new ParamController(address(this));
        registry = new CommunityRegistry(address(pc));
        id = registry.registerCommunity("c", "d", "ipfs://x", 0);
        registry.setModuleAddress(id, keccak256("treasuryVault"), vault);
        registry.setModuleAddress(id, keccak256("communityToken"), communityToken);
        adapter = new TreasuryAdapter(address(manager), address(registry), id);
        adapter.setTokenAllowed(communityToken, true);
        adapter.setDestinationAllowed(router, true);
    }

    function testRedeemBuilderEncodesCall() public view {
        (address target, uint256 value, bytes memory data) = adapter.buildCommunityTokenRedeemTx(25 ether);
        assertEq(target, communityToken);
        assertEq(value, 0);
        assertEq(data, abi.encodeCall(IRedeemLike.redeem, (25 ether)));
    }

    function testRedeemBuilderRevertsWhenTreasuryNotSet() public {
        registry.setModuleAddress(id, keccak256("treasuryVault"), address(0));
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_TREASURY_NOT_SET()));
        adapter.buildCommunityTokenRedeemTx(1 ether);
    }

    function testRedeemBuilderRevertsWhenTokenNotAllowed() public {
        adapter.setTokenAllowed(communityToken, false);
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_TOKEN_NOT_ALLOWED()));
        adapter.buildCommunityTokenRedeemTx(1 ether);
    }

    function testRedeemBuilderRevertsWhenNoCommunityToken() public {
        registry.setModuleAddress(id, keccak256("communityToken"), address(0));
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_TOKEN_NOT_ALLOWED()));
        adapter.buildCommunityTokenRedeemTx(1 ether);
    }

    function testRouterWithdrawBuilderFixesDestinationToVault() public view {
        (address target, uint256 value, bytes memory data) = adapter.buildRouterTreasuryWithdrawTx(router, communityToken, 7 ether);
        assertEq(target, router);
        assertEq(value, 0);
        assertEq(data, abi.encodeCall(IRouterWithdrawLike.withdrawTreasury, (communityToken, 7 ether, vault)));
    }

    function testRouterWithdrawBuilderRevertsOnUnknownRouter() public {
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_DEST_NOT_ALLOWED()));
        adapter.buildRouterTreasuryWithdrawTx(address(0xBAD), communityToken, 1 ether);
    }

    function testRouterWithdrawBuilderRevertsOnUnknownToken() public {
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_TOKEN_NOT_ALLOWED()));
        adapter.buildRouterTreasuryWithdrawTx(router, address(0xDEAD), 1 ether);
    }

    function testRouterWithdrawBuilderRevertsWhenTreasuryNotSet() public {
        registry.setModuleAddress(id, keccak256("treasuryVault"), address(0));
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_TREASURY_NOT_SET()));
        adapter.buildRouterTreasuryWithdrawTx(router, communityToken, 1 ether);
    }

    function testBuildersAreViewOnlyAndHoldNothing() public view {
        assertEq(address(adapter).balance, 0);
    }
}
