// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";

/// @notice Failure paths of ValuableActionRegistry over the real SBT. This contract is the AccessManager admin
contract ValuableActionRegistryGuardsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;
    bytes32 internal constant REF = bytes32("proposal");
    bytes32 internal constant TYPE = bytes32("type");
    Types.EngagementSubtype internal constant WORK = Types.EngagementSubtype.WORK;

    AccessManager internal am;
    MockCommunityRegistry internal communities;
    ValuableActionRegistry internal registry;
    ValuableActionSBT internal sbt;

    address internal alice = makeAddr("alice");

    function setUp() public {
        am = new AccessManager(address(this));
        communities = new MockCommunityRegistry();
        registry = new ValuableActionRegistry(address(am), address(communities), address(this), COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        am.grantRole(am.ADMIN_ROLE(), address(registry), 0);
        registry.setValuableActionSBT(address(sbt));
        _configure(address(this), address(0xBEEF), address(registry));
    }

    /*//////////////////////////////////////////////////////////////
                              CONFIGURATION
    //////////////////////////////////////////////////////////////*/

    function testZeroAddressCannotBeConfigured() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.setValuableActionSBT(address(0));
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.setIssuanceModule(address(0), true);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.setCommunityIssuanceModule(address(0), true);
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.addFounder(address(0));
    }

    function testCannotProposeUntilTheCommunityHasTimelockAndGovernor() public {
        _configure(address(0), address(0xBEEF), address(registry));
        _expectInvalid("Community not configured");
        registry.proposeValuableActionByAuthority(_action(), REF);

        _configure(address(this), address(0), address(registry));
        _expectInvalid("Community not configured");
        registry.proposeValuableActionByAuthority(_action(), REF);
    }

    function testCannotProposeOnARegistryTheCommunityDoesNotUse() public {
        _configure(address(this), address(0xBEEF), makeAddr("other registry"));
        _expectInvalid("Registry mismatch");
        registry.proposeValuableActionByAuthority(_action(), REF);
    }

    /*//////////////////////////////////////////////////////////////
                            ACTION LIFECYCLE
    //////////////////////////////////////////////////////////////*/

    function testProposingAndActivatingNeedAProposalRef() public {
        _expectInvalid("Missing proposal ref");
        registry.proposeValuableActionByAuthority(_action(), bytes32(0));

        uint256 id = registry.proposeValuableActionByAuthority(_action(), REF);
        _expectInvalid("Missing proposal ref");
        registry.activateFromGovernance(id, bytes32(0));
    }

    function testUnknownActionIsRejectedEverywhere() public {
        registry.proposeValuableActionByAuthority(_action(), REF);
        _expectUnknownAction(0);
        _expectUnknownAction(2);
    }

    function testInactiveActionCannotBeUpdatedOrDeactivated() public {
        uint256 id = registry.proposeValuableActionByAuthority(_action(), REF); // pending
        _expectInactive(id);

        registry.activateFromGovernance(id, REF);
        registry.deactivate(id);
        _expectInactive(id);
    }

    /*//////////////////////////////////////////////////////////////
                                ISSUANCE
    //////////////////////////////////////////////////////////////*/

    function testPauseStopsEveryIssuance() public {
        registry.setIssuancePaused(true);
        _expectIssuanceBlocked(abi.encodeWithSelector(Errors.InvalidInput.selector, "Issuance paused"));
    }

    function testNothingIsIssuedBeforeTheSbtIsSet() public {
        registry = new ValuableActionRegistry(address(am), address(communities), address(this), COMMUNITY_ID);
        _expectIssuanceBlocked(abi.encodeWithSelector(Errors.ZeroAddress.selector));
    }

    function testEngagementNeedsRecipientAndAction() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.issueEngagement(address(0), WORK, TYPE, "");
        _expectInvalid("Missing actionTypeId");
        registry.issueEngagement(alice, WORK, bytes32(0), "");

        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.issueVerifiedEngagement(address(0), WORK, TYPE, "");
        _expectInvalid("Missing actionTypeId");
        registry.issueVerifiedEngagement(alice, WORK, bytes32(0), "");
    }

    function testPositionNeedsRecipientTypeAndPoints() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.issuePosition(address(0), TYPE, 1, "");
        _expectInvalid("Missing positionTypeId");
        registry.issuePosition(alice, bytes32(0), 1, "");
        _expectInvalid("Points cannot be zero");
        registry.issuePosition(alice, TYPE, 0, "");
    }

    function testInvestmentNeedsRecipientCohortAndWeight() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.issueInvestment(address(0), 1, 1, "");
        _expectInvalid("Missing cohortId");
        registry.issueInvestment(alice, 0, 1, "");
        _expectInvalid("Weight cannot be zero");
        registry.issueInvestment(alice, 1, 0, "");
    }

    function testRoleRecordNeedsRecipientTypeAndAValidPeriod() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        registry.issueRoleFromPosition(address(0), TYPE, 1, 10, 20, 0, "");
        _expectInvalid("Missing roleTypeId");
        registry.issueRoleFromPosition(alice, bytes32(0), 1, 10, 20, 0, "");
        _expectInvalid("Missing issuedAt");
        registry.issueRoleFromPosition(alice, TYPE, 1, 0, 20, 0, "");
        _expectInvalid("endedAt before issuedAt");
        registry.issueRoleFromPosition(alice, TYPE, 1, 10, 9, 0, "");
    }

    /*//////////////////////////////////////////////////////////////
                             POSITION CLOSE
    //////////////////////////////////////////////////////////////*/

    function testOnlyPositionTokensCanBeClosed() public {
        uint256 workToken = registry.issueEngagement(alice, WORK, TYPE, "");
        _expectInvalid("Not a position token");
        registry.closePositionToken(workToken, 0);
    }

    function testAPositionClosesOnce() public {
        uint256 position = registry.issuePosition(alice, TYPE, 1, "");
        registry.closePositionToken(position, 0);
        _expectInvalid("Position already closed");
        registry.closePositionToken(position, 0);
    }

    function testCannotCloseAPositionOfAnotherCommunity() public {
        ValuableActionSBT foreign = new ValuableActionSBT(address(am), COMMUNITY_ID + 1);
        registry.setValuableActionSBT(address(foreign));
        uint256 position = foreign.mintPosition(alice, TYPE, 1, "");
        _expectInvalid("Community mismatch");
        registry.closePositionToken(position, 0);
    }

    /*//////////////////////////////////////////////////////////////
                                 HELPERS
    //////////////////////////////////////////////////////////////*/

    function _configure(address timelock, address governor, address actionRegistry) internal {
        ICommunityRegistry.ModuleAddresses memory modules;
        modules.timelock = timelock;
        modules.governor = governor;
        modules.valuableActionRegistry = actionRegistry;
        communities.setCommunityModules(COMMUNITY_ID, modules);
    }

    function _action() internal pure returns (Types.ValuableAction memory action) {
        action.membershipTokenReward = 100;
        action.jurorsMin = 2;
        action.panelSize = 3;
        action.verifyWindow = 1 days;
        action.cooldownPeriod = 1 hours;
        action.maxConcurrent = 1;
        action.evidenceSpecCID = "spec";
    }

    function _expectInvalid(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, reason));
    }

    function _expectInactive(uint256 id) internal {
        bytes memory invalid = abi.encodeWithSelector(Errors.InvalidValuableAction.selector, id);
        vm.expectRevert(invalid);
        registry.update(id, _action());
        vm.expectRevert(invalid);
        registry.deactivate(id);
    }

    function _expectUnknownAction(uint256 id) internal {
        _expectInactive(id);
        bytes memory invalid = abi.encodeWithSelector(Errors.InvalidValuableAction.selector, id);
        vm.expectRevert(invalid);
        registry.activateFromGovernance(id, REF);
        vm.expectRevert(invalid);
        registry.communityByActionId(id);
    }

    function _expectIssuanceBlocked(bytes memory reason) internal {
        vm.expectRevert(reason);
        registry.issueEngagement(alice, WORK, TYPE, "");
        vm.expectRevert(reason);
        registry.issueVerifiedEngagement(alice, WORK, TYPE, "");
        vm.expectRevert(reason);
        registry.issuePosition(alice, TYPE, 1, "");
        vm.expectRevert(reason);
        registry.issueInvestment(alice, 1, 1, "");
        vm.expectRevert(reason);
        registry.closePositionToken(1, 0);
        vm.expectRevert(reason);
        registry.issueRoleFromPosition(alice, TYPE, 1, 10, 20, 0, "");
    }
}
