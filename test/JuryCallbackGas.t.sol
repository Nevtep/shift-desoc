// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {console} from "forge-std/Test.sol";
import {JuryRandomness} from "contracts/modules/JuryRandomness.sol";
import {VerifierManager} from "contracts/modules/VerifierManager.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {JuryStack} from "test/mocks/JuryStack.sol";

/// @dev A roster of any size without the cost of electing it
contract RosterStub {
    address[] internal _verifiers;
    uint256[] internal _powers;

    /// @dev Almost all the power is in the last ones: every weighted pass walks the whole list, the worst case
    function set(uint256 size, uint256 powerful) external {
        delete _verifiers;
        delete _powers;
        for (uint256 i; i < size; ++i) {
            _verifiers.push(address(uint160(type(uint160).max - size + i)));
            _powers.push(i + powerful < size ? 0 : type(uint256).max);
        }
    }

    function getEligibleVerifiers() external view returns (address[] memory, uint256[] memory) {
        return (_verifiers, _powers);
    }
}

/// @notice The gas asked for the callback is enough for the largest juries it accepts (SHI-348 S14)
/// @dev Isolated: every call of a test is its own transaction, so that the answer finds every slot cold
/// forge-config: default.isolate = true
contract JuryCallbackGasTest is JuryStack {
    RosterStub internal roster;

    function setUp() public {
        _deployBase();
        roster = new RosterStub();
        _deployJury(address(roster));
    }

    /// @dev Panel size and the largest roster it can be drawn from, as documented in Engagements.juryCallbackGas
    function _limits() internal pure returns (uint32[2][8] memory) {
        return [
            [uint32(1), 767],
            [uint32(5), 767],
            [uint32(7), 767],
            [uint32(9), 664],
            [uint32(15), 319],
            [uint32(20), 164],
            [uint32(25), 63], // the largest panel that still leaves enough verifiers for an appeal
            [uint32(27), 31] // the largest panel
        ];
    }

    function testTheLargestJuriesFitWeighted() public withOptimizer {
        uint32[2][8] memory limits = _limits();
        for (uint256 i; i < limits.length; ++i) _assertFits(limits[i][1], limits[i][0], true);
    }

    function testTheLargestJuriesFitUniform() public withOptimizer {
        uint32[2][8] memory limits = _limits();
        for (uint256 i; i < limits.length; ++i) _assertFits(limits[i][1], limits[i][0], false);
    }

    function testSmallJuriesFit() public withOptimizer {
        _assertFits(1, 1, true);
        _assertFits(2, 1, true);
        _assertFits(3, 3, true);
        _assertFits(10, 3, true);
        _assertFits(10, 3, false);
        _assertFits(257, 5, true);
    }

    function testALargerRosterIsRefusedBeforePaying() public {
        uint32[2][8] memory limits = _limits();
        vm.deal(worker, 1 ether);
        for (uint256 i; i < limits.length; ++i) {
            (uint32 panelSize, uint256 size) = (limits[i][0], uint256(limits[i][1]) + 1);
            roster.set(size, 0);
            actionId = _action(1, panelSize);
            vm.expectRevert(
                size > 767
                    ? abi.encodeWithSelector(VerifierManager.TooManyCandidates.selector, size, 767)
                    : abi.encodeWithSelector(
                        JuryRandomness.CallbackGasTooHigh.selector,
                        engagements.juryCallbackGas(size, panelSize),
                        2_400_000
                    )
            );
            _submitPaying(1 ether);
        }
        roster.set(28, 0);
        actionId = _action(1, 28);
        vm.expectRevert(); // no roster is small enough for this panel
        _submitPaying(1 ether);
        assertEq(worker.balance, 1 ether);
    }

    /// @dev The coordinator counts the overhead of the Wrapper too: 50,000 on the network where it is highest
    function testTheMostGasWeAcceptIsWithinTheCoordinatorsLimit() public {
        vrf.setWrapperGasOverhead(50_000);
        am.grantRole(Roles.JURY_RANDOMNESS_CALLER_ROLE, address(this), 0);
        uint256 max = randomness.MAX_CALLBACK_GAS();
        randomness.request(1, max);
        vm.expectRevert(abi.encodeWithSelector(JuryRandomness.CallbackGasTooHigh.selector, max + 1, max));
        randomness.request(2, max + 1);
        vm.expectRevert(abi.encodeWithSelector(JuryRandomness.CallbackGasTooHigh.selector, max + 1, max));
        randomness.price(max + 1);
        vm.expectRevert(abi.encodeWithSelector(JuryRandomness.CallbackGasTooHigh.selector, max + 1, max));
        randomness.quote(max + 1, 1);
    }

    /// @dev Only the first request after a change of the roster pays to store it
    function testOnlyTheFirstRequestPaysForTheList() public withOptimizer {
        roster.set(100, 0);
        actionId = _action(2, 3);
        _submit();
        uint256 first = vm.lastCallGas().gasTotalUsed;
        _submit();
        uint256 second = vm.lastCallGas().gasTotalUsed;
        console.log("submit, 100 verifiers: list new, list stored", first, second);
        assertGt(first, second + 100 * 32 * 200, "the list is the code of a contract");
    }

    /// @dev Draws a jury and, with enough verifiers, the jury of its appeal, each with exactly the gas requested
    function _assertFits(uint256 size, uint32 panelSize, bool weighted) internal {
        params.setBool(COMMUNITY_ID, verifierManager.USE_VPT_WEIGHTING(), weighted);
        params.setUint256(COMMUNITY_ID, verifierManager.MAX_WEIGHT_PER_VERIFIER(), 1 << 94);
        roster.set(size, 2 * uint256(panelSize));
        actionId = _action(panelSize, panelSize);
        uint256 asked = engagements.juryCallbackGas(size, panelSize);

        uint256 id = _submit();
        _answerJury(id);
        assertEq(_jurors(id).length, panelSize, "the first jury fits");
        assertLe(vrf.callbackGasUsed() * 110 / 100, asked, "with its margin");

        if (size < 2 * uint256(panelSize)) return;
        _reject(id);
        uint256 appealId = _appeal(id);
        _answerAppealJury(appealId);
        uint256 used = vrf.callbackGasUsed();
        address[] memory second = _appealJurors(appealId);
        assertEq(second.length, panelSize, "the appeal jury fits");
        address[] memory first = _jurors(id);
        for (uint256 i; i < panelSize; ++i) {
            for (uint256 j; j < panelSize; ++j) assertTrue(second[i] != first[j], "wherever they are in the list");
        }
        assertLe(used * 110 / 100, asked, "with its margin");
    }
}
