// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CommerceLayerFactory} from "contracts/modules/factories/CommerceLayerFactory.sol";
import {CoordinationLayerFactory} from "contracts/modules/factories/CoordinationLayerFactory.sol";
import {EconomicLayerFactory} from "contracts/modules/factories/EconomicLayerFactory.sol";
import {GovernanceLayerFactory} from "contracts/modules/factories/GovernanceLayerFactory.sol";
import {VerificationLayerFactory} from "contracts/modules/factories/VerificationLayerFactory.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice Failure paths shared by the five layer factories: missing inputs and a module that fails to deploy
contract LayerFactoriesGuardsTest is Test {
    /// @dev Creation code of a module that deploys one byte of code, or whose constructor always reverts
    bytes internal constant DEPLOYS = hex"60015ff3";
    bytes internal constant FAILS = hex"60006000fd";

    address internal constant SET = address(0xD00D);

    CommerceLayerFactory internal commerce = new CommerceLayerFactory();
    CoordinationLayerFactory internal coordination = new CoordinationLayerFactory();
    EconomicLayerFactory internal economic = new EconomicLayerFactory();
    GovernanceLayerFactory internal governance = new GovernanceLayerFactory();
    VerificationLayerFactory internal verification = new VerificationLayerFactory();

    function _expectInvalid(string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, reason));
    }

    /// @dev `count` set addresses with the one at `missing` cleared
    function _addresses(uint256 count, uint256 missing) internal pure returns (address[] memory list) {
        list = new address[](count);
        for (uint256 i = 0; i < count; i++) {
            if (i != missing) list[i] = SET;
        }
    }

    function _all(uint256 count) internal pure returns (address[] memory) {
        return _addresses(count, count);
    }

    // --- commerce ---

    function _commerce(uint256 communityId, address[] memory a, bytes memory code) internal {
        commerce.deployLayer(communityId, a[0], SET, a[1], SET, SET, code, code, code, code, code, code, code);
    }

    function testCommerceLayerNeedsEveryInput() public {
        _commerce(1, _all(2), DEPLOYS); // complete, so each case below fails only for its missing input

        _expectInvalid("communityId required");
        _commerce(0, _all(2), DEPLOYS);
        for (uint256 i = 0; i < 2; i++) {
            vm.expectRevert(Errors.ZeroAddress.selector);
            _commerce(1, _addresses(2, i), DEPLOYS);
        }
        _expectInvalid("create failed");
        _commerce(1, _all(2), FAILS);
    }

    // --- coordination ---

    function _coordination(uint256 communityId, address[] memory a, bytes memory code) internal {
        coordination.deployLayer(communityId, a[0], a[1], a[2], a[3], a[4], a[5], code, code, code, code, _jury(a[6], code));
    }

    function _jury(address wrapper, bytes memory code)
        internal
        pure
        returns (CoordinationLayerFactory.JuryRandomnessInput memory)
    {
        return CoordinationLayerFactory.JuryRandomnessInput({creationCode: code, wrapper: wrapper, confirmations: 10});
    }

    function testCoordinationLayerNeedsEveryInput() public {
        _coordination(1, _all(7), DEPLOYS);

        _expectInvalid("communityId required");
        _coordination(0, _all(7), DEPLOYS);
        for (uint256 i = 0; i < 7; i++) {
            vm.expectRevert(Errors.ZeroAddress.selector);
            _coordination(1, _addresses(7, i), DEPLOYS);
        }
        _expectInvalid("create failed");
        _coordination(1, _all(7), FAILS);
    }

    // --- economic ---

    function _economic(uint256 communityId, address[] memory a, bytes memory code) internal {
        economic.deployLayer(
            communityId, a[0], a[1], a[2], a[3], a[4], a[5], a[6], code, code, code, code, code
        );
    }

    function testEconomicLayerNeedsEveryInput() public {
        _economic(1, _all(7), DEPLOYS);

        _expectInvalid("communityId required");
        _economic(0, _all(7), DEPLOYS);
        for (uint256 i = 0; i < 7; i++) {
            vm.expectRevert(Errors.ZeroAddress.selector);
            _economic(1, _addresses(7, i), DEPLOYS);
        }
        _expectInvalid("create failed");
        _economic(1, _all(7), FAILS);
    }

    // --- governance ---

    function _governance(uint256 communityId, string memory name, uint256 delay, address[] memory a, bytes memory code)
        internal
    {
        governance.deployLayer(communityId, name, a[0], a[1], delay, a[2], code, code, code);
    }

    function testGovernanceLayerNeedsEveryInput() public {
        // The longest delay the AccessManager can hold is accepted
        _governance(1, "Shift", type(uint32).max, _all(3), DEPLOYS);

        _expectInvalid("communityId required");
        _governance(0, "Shift", 1 days, _all(3), DEPLOYS);
        _expectInvalid("communityName required");
        _governance(1, "", 1 days, _all(3), DEPLOYS);
        for (uint256 i = 0; i < 3; i++) {
            vm.expectRevert(Errors.ZeroAddress.selector);
            _governance(1, "Shift", 1 days, _addresses(3, i), DEPLOYS);
        }
        _expectInvalid("executionDelay exceeds uint32");
        _governance(1, "Shift", uint256(type(uint32).max) + 1, _all(3), DEPLOYS);
        _expectInvalid("create failed");
        _governance(1, "Shift", 1 days, _all(3), FAILS);
    }

    // --- verification ---

    function _core(uint256 communityId, address[] memory a, bytes memory code) internal {
        verification.deployCore(communityId, a[0], a[1], a[2], a[3], "uri", code, code, code, code);
    }

    function testVerificationCoreNeedsEveryInput() public {
        _core(1, _all(4), DEPLOYS);

        _expectInvalid("communityId required");
        _core(0, _all(4), DEPLOYS);
        for (uint256 i = 0; i < 4; i++) {
            vm.expectRevert(Errors.ZeroAddress.selector);
            _core(1, _addresses(4, i), DEPLOYS);
        }
        _expectInvalid("create failed");
        _core(1, _all(4), FAILS);
    }

    function _operations(uint256 communityId, address[] memory a, bytes memory code) internal {
        verification.deployOperations(
            communityId,
            a[0],
            a[1],
            VerificationLayerFactory.CoreDeployment(SET, SET, a[2], a[3]),
            code,
            code,
            code,
            code
        );
    }

    function testVerificationOperationsNeedEveryInput() public {
        _operations(1, _all(4), DEPLOYS);

        _expectInvalid("communityId required");
        _operations(0, _all(4), DEPLOYS);
        for (uint256 i = 0; i < 4; i++) {
            vm.expectRevert(Errors.ZeroAddress.selector);
            _operations(1, _addresses(4, i), DEPLOYS);
        }
        _expectInvalid("create failed");
        _operations(1, _all(4), FAILS);
    }
}
