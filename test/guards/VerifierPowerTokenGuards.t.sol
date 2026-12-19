// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Failure paths of verifier power: mint, burn, admin transfer and roster pages
contract VerifierPowerTokenGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 7;

    AccessManager internal am;
    VerifierPowerToken1155 internal vpt;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    /// @dev This test contract is the admin of every restricted function. Alice holds 5 units
    function setUp() public {
        am = new AccessManager(address(this));
        vpt = new VerifierPowerToken1155(address(am), "uri", COMMUNITY_ID);
        vpt.initializeCommunity("metadata");
        vpt.mint(alice, 5, "cid");
    }

    function _one(address account) internal pure returns (address[] memory list) {
        list = new address[](1);
        list[0] = account;
    }

    function _one(uint256 amount) internal pure returns (uint256[] memory list) {
        list = new uint256[](1);
        list[0] = amount;
    }

    function _invalidAmount() internal pure returns (bytes memory) {
        return abi.encodeWithSelector(VerifierPowerToken1155.InvalidAmount.selector, 0);
    }

    /// @dev Alice holds 5 units and the call asks for 6
    function _aliceIsShort() internal view returns (bytes memory) {
        return abi.encodeWithSelector(
            VerifierPowerToken1155.InsufficientBalance.selector, alice, COMMUNITY_ID, 6, 5
        );
    }

    function testBurnRejectsInvalidInput() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        vpt.burn(address(0), 1, "cid");
        vm.expectRevert(_invalidAmount());
        vpt.burn(alice, 0, "cid");
    }

    function testBatchMintNeedsAnInitializedCommunity() public {
        VerifierPowerToken1155 fresh = new VerifierPowerToken1155(address(am), "uri", COMMUNITY_ID);
        vm.expectRevert(
            abi.encodeWithSelector(VerifierPowerToken1155.CommunityNotInitialized.selector, COMMUNITY_ID)
        );
        fresh.batchMint(_one(alice), _one(1), "cid");
    }

    function testBatchMintRejectsInvalidEntries() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        vpt.batchMint(_one(address(0)), _one(1), "cid");
        vm.expectRevert(_invalidAmount());
        vpt.batchMint(_one(alice), _one(0), "cid");
    }

    function testBatchBurnRejectsInvalidEntries() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Array length mismatch"));
        vpt.batchBurn(new address[](0), _one(1), "cid");
        vm.expectRevert(Errors.ZeroAddress.selector);
        vpt.batchBurn(_one(address(0)), _one(1), "cid");
        vm.expectRevert(_invalidAmount());
        vpt.batchBurn(_one(alice), _one(0), "cid");
        vm.expectRevert(_aliceIsShort());
        vpt.batchBurn(_one(alice), _one(6), "cid");

        assertEq(vpt.totalSupply(), 5);
    }

    function testAdminTransferRejectsInvalidInput() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        vpt.adminTransfer(address(0), bob, 1, "cid");
        vm.expectRevert(Errors.ZeroAddress.selector);
        vpt.adminTransfer(alice, address(0), 1, "cid");
        vm.expectRevert(_invalidAmount());
        vpt.adminTransfer(alice, bob, 0, "cid");
        vm.expectRevert(_aliceIsShort());
        vpt.adminTransfer(alice, bob, 6, "cid");
    }

    function testARosterPageOutsideTheRosterIsEmpty() public view {
        _assertEmptyPage(1, 10); // past the only verifier
        _assertEmptyPage(0, 0); // nothing asked for
    }

    function _assertEmptyPage(uint256 start, uint256 max) internal view {
        (address[] memory verifiers, uint256[] memory powers, bool hasMore) = vpt.getCommunityVerifiers(start, max);
        assertEq(verifiers.length, 0);
        assertEq(powers.length, 0);
        assertFalse(hasMore);
    }
}
