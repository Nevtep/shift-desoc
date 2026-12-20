// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {JuryRandomness} from "contracts/modules/JuryRandomness.sol";
import {IVerifierManager} from "contracts/core/interfaces/IVerifierManager.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {MockVRFWrapper} from "test/mocks/MockVRFWrapper.sol";

/// @dev Random numbers for the juries of any suite: deploys and wires JuryRandomness over the mock Wrapper and plays
///      the oracle. With a gas price of zero, Foundry's default, a request costs nothing
abstract contract JuryDraws is Test {
    uint256 internal constant APPEAL_SELECTION_BASE = 1 << 128;

    MockVRFWrapper internal vrf;
    JuryRandomness internal randomness;

    /// @dev For the tests that measure gas: the coverage report compiles without the optimizer
    modifier withOptimizer() {
        if (_isCoverage()) vm.skip(true);
        _;
    }

    /// @dev The caller must be acting as the admin of the AccessManager
    function _wireJuryRandomness(AccessManager manager, Engagements engagements_) internal {
        vrf = new MockVRFWrapper();
        vrf.setUnmetered(_isCoverage());
        randomness = _newRandomness(manager, engagements_);
        manager.setTargetFunctionRole(
            address(engagements_), _selector(Engagements.assignJury.selector), Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE
        );
        engagements_.setJuryRandomness(address(randomness));
    }

    /// @dev Another provider over the same Wrapper, with its roles but not yet in use
    function _newRandomness(AccessManager manager, Engagements engagements_) internal returns (JuryRandomness r) {
        r = new JuryRandomness(address(manager), address(vrf), 0);
        manager.setTargetFunctionRole(
            address(r), _selector(JuryRandomness.request.selector), Roles.JURY_RANDOMNESS_CALLER_ROLE
        );
        manager.grantRole(Roles.JURY_RANDOMNESS_CALLER_ROLE, address(engagements_), 0);
        manager.grantRole(Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, address(r), 0);
    }

    function _wireVerifierManager(AccessManager manager, address verifierManager_, address caller) internal {
        bytes4[] memory selectors = new bytes4[](3);
        selectors[0] = IVerifierManager.freezeJury.selector;
        selectors[1] = IVerifierManager.drawJury.selector;
        selectors[2] = IVerifierManager.reportFraud.selector;
        manager.setTargetFunctionRole(verifierManager_, selectors, Roles.VERIFIER_MANAGER_CALLER_ROLE);
        manager.grantRole(Roles.VERIFIER_MANAGER_CALLER_ROLE, caller, 0);
    }

    /// @dev The oracle answers the request of an engagement
    function _answerJury(uint256 engagementId) internal {
        _answerJury(engagementId, uint256(keccak256(abi.encode("number", _requestOf(engagementId)))));
    }

    function _answerJury(uint256 selectionId, uint256 number) internal {
        vrf.fulfill(_requestOf(selectionId), number);
    }

    function _answerAppealJury(uint256 appealId) internal {
        _answerJury(APPEAL_SELECTION_BASE + appealId);
    }

    function _requestOf(uint256 selectionId) internal view returns (uint256 requestId) {
        for (requestId = vrf.lastRequestId(); requestId != 0; --requestId) {
            (,, uint256 selection,) = randomness.requests(requestId);
            if (selection == selectionId) return requestId;
        }
        revert("no request for this jury");
    }

    function _isCoverage() internal view returns (bool) {
        return vm.isContext(VmSafe.ForgeContext.Coverage);
    }

    function _selector(bytes4 selector) internal pure returns (bytes4[] memory list) {
        list = new bytes4[](1);
        list[0] = selector;
    }
}
