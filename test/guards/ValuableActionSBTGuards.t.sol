// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Failure paths of ValuableActionSBT. This contract is the AccessManager admin
contract ValuableActionSBTGuardsTest is Test {
    bytes32 internal constant TYPE = bytes32("type");
    uint256 internal constant UNKNOWN = 99;

    ValuableActionSBT internal sbt;
    address internal alice = makeAddr("alice");

    function setUp() public {
        sbt = new ValuableActionSBT(address(new AccessManager(address(this))), 1);
    }

    function testNothingIsMintedToTheZeroAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        sbt.mintEngagement(address(0), Types.EngagementSubtype.WORK, TYPE, "");
        vm.expectRevert(Errors.ZeroAddress.selector);
        sbt.mintPosition(address(0), TYPE, 1, "");
        vm.expectRevert(Errors.ZeroAddress.selector);
        sbt.mintRoleFromPosition(address(0), TYPE, 1, 10, 20, 0, "");
        vm.expectRevert(Errors.ZeroAddress.selector);
        sbt.mintInvestment(address(0), 1, 1, "");
    }

    function testRoleRecordNeedsATypeAndAValidPeriod() public {
        _expectInvalid("Invalid roleTypeId");
        sbt.mintRoleFromPosition(alice, bytes32(0), 1, 10, 20, 0, "");
        _expectInvalid("Invalid issuedAt");
        sbt.mintRoleFromPosition(alice, TYPE, 1, 0, 20, 0, "");
        _expectInvalid("Invalid endedAt");
        sbt.mintRoleFromPosition(alice, TYPE, 1, 10, 9, 0, "");
    }

    function testUnknownTokenIsRejectedEverywhere() public {
        bytes memory notExists = abi.encodeWithSelector(ValuableActionSBT.TokenNotExists.selector, UNKNOWN);
        vm.expectRevert(notExists);
        sbt.setEndedAt(UNKNOWN, 1);
        vm.expectRevert(notExists);
        sbt.closePositionToken(UNKNOWN, 0);
        vm.expectRevert(notExists);
        sbt.updateTokenURI(UNKNOWN, "uri");
        vm.expectRevert(notExists);
        sbt.getTokenData(UNKNOWN);
    }

    function testOnlyAnOpenPositionCanBeClosed() public {
        uint256 work = sbt.mintEngagement(alice, Types.EngagementSubtype.WORK, TYPE, "");
        _expectInvalid("Not a position token");
        sbt.closePositionToken(work, 0);

        uint256 position = sbt.mintPosition(alice, TYPE, 1, "");
        sbt.closePositionToken(position, 0);
        _expectInvalid("Position already closed");
        sbt.closePositionToken(position, 0);
        assertEq(sbt.activePositions(TYPE), 0);
    }

    function _expectInvalid(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, reason));
    }
}
