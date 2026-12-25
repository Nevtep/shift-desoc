// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {PositionManager} from "contracts/modules/PositionManager.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Failure paths of PositionManager before its RevenueRouter is wired. This contract is the
///         AccessManager admin
contract PositionManagerGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;
    bytes32 internal constant ROLE = bytes32("role:ops");
    address internal constant TOKEN = address(0x70); // never called: no type here grants membership

    AccessManager internal am;
    ValuableActionRegistry internal registry;
    ValuableActionSBT internal sbt;
    PositionManager internal manager;
    address internal alice = makeAddr("alice");

    function setUp() public {
        am = new AccessManager(address(this));
        registry = new ValuableActionRegistry(address(am), address(0xC0), address(this), COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        manager = new PositionManager(address(am), address(registry), address(sbt), TOKEN, COMMUNITY_ID);
        registry.setValuableActionSBT(address(sbt));
        am.grantRole(am.ADMIN_ROLE(), address(registry), 0);
        am.grantRole(am.ADMIN_ROLE(), address(manager), 0);
    }

    function testConstructorNeedsItsModulesAndCommunity() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new PositionManager(address(am), address(0), address(sbt), TOKEN, COMMUNITY_ID);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new PositionManager(address(am), address(registry), address(0), TOKEN, COMMUNITY_ID);
        vm.expectRevert(Errors.ZeroAddress.selector);
        new PositionManager(address(am), address(registry), address(sbt), address(0), COMMUNITY_ID);
        _expectInvalid("Invalid communityId");
        new PositionManager(address(am), address(registry), address(sbt), TOKEN, 0);
    }

    function testRouterCannotBeZero() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        manager.setRevenueRouter(address(0));
    }

    function testPositionTypeNeedsAnIdAndPoints() public {
        _expectInvalid("Missing roleTypeId");
        manager.definePositionType(bytes32(0), 1, true, 0);
        _expectInvalid("Points cannot be zero");
        manager.definePositionType(ROLE, 0, true, 0);
    }

    function testUnknownPositionTypeTakesNobody() public {
        _expectInvalid("Unknown roleTypeId");
        manager.applyForPosition(ROLE, "");
        _expectInvalid("Unknown roleTypeId");
        manager.appoint(alice, ROLE, "");
    }

    function testInactivePositionTypeTakesNobody() public {
        manager.definePositionType(ROLE, 1, false, 0);
        _expectInvalid("Position type inactive");
        manager.applyForPosition(ROLE, "");
        _expectInvalid("Position type inactive");
        manager.appoint(alice, ROLE, "");
    }

    function testNoPositionIsAssignedWithoutARouter() public {
        manager.definePositionType(ROLE, 1, true, 0);
        _expectInvalid("RevenueRouter not set");
        manager.appoint(alice, ROLE, "");
        assertEq(sbt.balanceOf(alice), 0);
    }

    function testNoPositionIsClosedWithoutARouter() public {
        uint256 position = registry.issuePosition(alice, ROLE, 1, "");
        _expectInvalid("RevenueRouter not set");
        manager.closePosition(position, PositionManager.CloseOutcome.NEUTRAL, "");
        assertEq(sbt.getTokenData(position).endedAt, 0);
    }

    function testOnlyPositionTokensCanBeClosed() public {
        uint256 work = registry.issueEngagement(alice, Types.EngagementSubtype.WORK, ROLE, "");
        _expectInvalid("Not a position token");
        manager.closePosition(work, PositionManager.CloseOutcome.NEUTRAL, "");
    }

    function _expectInvalid(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, reason));
    }
}
