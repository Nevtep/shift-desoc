// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {VerifierManager} from "contracts/modules/VerifierManager.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {Types} from "contracts/libs/Types.sol";
import {JuryDraws} from "test/mocks/JuryDraws.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";

/// @dev Engagements, VerifierManager and JuryRandomness joined by the real AccessManager with the real roles. This
///      contract is the community authority; the election is chosen by each suite
abstract contract JuryStack is JuryDraws {
    uint256 internal constant COMMUNITY_ID = 1;
    uint32 internal constant WINDOW = 2 days;

    AccessManager internal am;
    MockCommunityRegistry internal registry;
    ParamController internal params;
    ValuableActionRegistry internal actions;
    VerifierManager internal verifierManager;
    Engagements internal engagements;
    uint256 internal actionId;
    uint256 private actionCount;

    address internal worker = makeAddr("worker");

    function _deployBase() internal {
        am = new AccessManager(address(this));
        registry = new MockCommunityRegistry();
        registry.setAdmin(COMMUNITY_ID, address(this), true);
        params = new ParamController(address(this));
        params.setCommunityRegistry(address(registry));
        actions = new ValuableActionRegistry(address(am), address(registry), address(this), COMMUNITY_ID);
        ICommunityRegistry.ModuleAddresses memory m;
        m.timelock = address(this);
        m.governor = address(this);
        m.valuableActionRegistry = address(actions);
        registry.setCommunityModules(COMMUNITY_ID, m);
    }

    /// @dev No approval happens in these suites, so the SBT and the membership token are never called
    function _deployJury(address election) internal {
        verifierManager = new VerifierManager(address(am), election, address(params), COMMUNITY_ID);
        engagements = new Engagements(
            address(am), address(actions), address(verifierManager), address(am), address(am), COMMUNITY_ID
        );
        _wireVerifierManager(am, address(verifierManager), address(engagements));
        _wireJuryRandomness(am, engagements);
    }

    function _action(uint32 jurorsMin, uint32 panelSize) internal returns (uint256 id) {
        Types.ValuableAction memory a;
        a.membershipTokenReward = 1;
        a.category = Types.ActionCategory.ENGAGEMENT_ONE_SHOT;
        a.verifierPolicy = Types.VerifierPolicy.JURY;
        a.jurorsMin = jurorsMin;
        a.panelSize = panelSize;
        a.verifyWindow = WINDOW;
        a.cooldownPeriod = 1;
        a.maxConcurrent = 1000;
        a.evidenceSpecCID = "spec";
        bytes32 ref = keccak256(abi.encode(jurorsMin, panelSize, ++actionCount));
        id = actions.proposeValuableActionByAuthority(a, ref);
        actions.activateFromGovernance(id, ref);
    }

    function _updateAction(uint32 jurorsMin, uint32 panelSize, uint32 window) internal {
        Types.ValuableAction memory a = actions.getValuableAction(actionId);
        a.jurorsMin = jurorsMin;
        a.panelSize = panelSize;
        a.verifyWindow = window;
        actions.update(actionId, a);
    }

    function _submit() internal returns (uint256) {
        return _submitPaying(0);
    }

    function _submitPaying(uint256 value) internal returns (uint256) {
        vm.prank(worker);
        return engagements.submit{value: value}(actionId, "ipfs://work");
    }

    function _appeal(uint256 engagementId) internal returns (uint256) {
        vm.prank(worker);
        return engagements.submitAppeal(engagementId, "ipfs://appeal");
    }

    /// @dev The whole jury rejects until the engagement closes
    function _reject(uint256 engagementId) internal {
        address[] memory jurors = _jurors(engagementId);
        for (uint256 i; i < jurors.length && !_resolved(engagementId); ++i) {
            vm.prank(jurors[i]);
            engagements.verify(engagementId, false);
        }
        assertTrue(_resolved(engagementId));
    }

    function _jurors(uint256 engagementId) internal view returns (address[] memory) {
        return engagements.getEngagementJurors(engagementId);
    }

    function _appealJurors(uint256 appealId) internal view returns (address[] memory jurors) {
        (,,,,,, jurors,,,) = engagements.getAppeal(appealId);
    }

    function _resolved(uint256 engagementId) internal view returns (bool resolved) {
        (,,,,,,,,, resolved) = engagements.getEngagement(engagementId);
    }

    function _deadline(uint256 engagementId) internal view returns (uint256 deadline) {
        (,,,,, deadline,,,,) = engagements.getEngagement(engagementId);
    }

    function _later(uint256 time) internal {
        vm.warp(vm.getBlockTimestamp() + time);
    }
}
