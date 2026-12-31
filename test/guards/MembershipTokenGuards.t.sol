// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {MembershipTokenERC20Votes} from "contracts/tokens/MembershipTokenERC20Votes.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCapParams} from "test/mocks/MockCapParams.sol";

/// @notice Failure paths of the membership token: constructor, batch mint and emergency burn
contract MembershipTokenGuardsTest is Test {
    AccessManager internal am;
    MockCapParams internal params;
    MembershipTokenERC20Votes internal token;

    address internal alice = makeAddr("alice");
    address internal bob = makeAddr("bob");

    /// @dev This test contract is the admin of every restricted function
    function setUp() public {
        am = new AccessManager(address(this));
        params = new MockCapParams();
        token = new MembershipTokenERC20Votes("Member", "MEM", 1, address(am), address(params));
    }

    function _batchMint(address second, uint256 secondAmount) internal {
        address[] memory recipients = new address[](2);
        uint256[] memory amounts = new uint256[](2);
        recipients[0] = alice;
        recipients[1] = second;
        amounts[0] = 1;
        amounts[1] = secondAmount;
        token.batchMint(recipients, amounts, "reason");
    }

    function testConstructorRejectsAnyMissingAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MembershipTokenERC20Votes("Member", "MEM", 1, address(0), address(params));
        vm.expectRevert(Errors.ZeroAddress.selector);
        new MembershipTokenERC20Votes("Member", "MEM", 1, address(am), address(0));
    }

    function testABatchCannotMintAboveTheMaximumSupply() public {
        uint256 max = token.MAX_SUPPLY();

        // Each amount fits on its own; only their sum is one unit above the maximum
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Batch would exceed max supply"));
        _batchMint(bob, max);

        _batchMint(bob, max - 1);
        assertEq(token.totalSupply(), max);
    }

    function testOneInvalidEntryRevertsTheWholeBatch() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        _batchMint(address(0), 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Amount cannot be zero"));
        _batchMint(bob, 0);

        assertEq(token.balanceOf(alice), 0);
    }

    function testEmergencyBurnRejectsInvalidInput() public {
        token.mint(alice, 5, "reason");

        vm.expectRevert(Errors.ZeroAddress.selector);
        token.emergencyBurn(address(0), 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Amount cannot be zero"));
        token.emergencyBurn(alice, 0);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Insufficient balance"));
        token.emergencyBurn(alice, 6);

        token.emergencyBurn(alice, 5);
        assertEq(token.totalSupply(), 0);
    }
}
