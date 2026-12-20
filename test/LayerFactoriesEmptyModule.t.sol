// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {CommerceLayerFactory} from "contracts/modules/factories/CommerceLayerFactory.sol";
import {CoordinationLayerFactory} from "contracts/modules/factories/CoordinationLayerFactory.sol";
import {EconomicLayerFactory} from "contracts/modules/factories/EconomicLayerFactory.sol";
import {GovernanceLayerFactory} from "contracts/modules/factories/GovernanceLayerFactory.sol";
import {VerificationLayerFactory} from "contracts/modules/factories/VerificationLayerFactory.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice A layer factory must refuse a module whose creation code leaves no contract behind (SHI-345)
contract LayerFactoriesEmptyModuleTest is Test {
    /// @dev Creation code that stops without returning runtime code
    bytes internal constant EMPTY = hex"00";
    /// @dev Creation code that returns one byte of runtime code
    bytes internal constant ONE_BYTE = hex"60015ff3";

    address internal constant SET = address(0xD00D);

    /// @dev Creation codes for `count` modules, with the one at `empty` leaving no code
    function _codes(uint256 count, uint256 empty) internal pure returns (bytes[] memory codes) {
        codes = new bytes[](count);
        for (uint256 i = 0; i < count; i++) {
            codes[i] = i == empty ? EMPTY : ONE_BYTE;
        }
    }

    function _expectNoCode() internal {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "no code deployed"));
    }

    function _commerce(CommerceLayerFactory factory, bytes[] memory c) internal {
        factory.deployLayer(1, SET, SET, SET, SET, SET, c[0], c[1], c[2], c[3], c[4], c[5], c[6]);
    }

    function testCommerceLayerRefusesAnyModuleWithoutCode() public {
        CommerceLayerFactory factory = new CommerceLayerFactory();
        for (uint256 i = 0; i < 7; i++) {
            _expectNoCode();
            _commerce(factory, _codes(7, i));
        }
        _commerce(factory, _codes(7, 7));
    }

    function _coordination(CoordinationLayerFactory factory, bytes[] memory c) internal {
        factory.deployLayer(1, SET, SET, SET, SET, SET, SET, c[0], c[1], c[2], c[3], _jury(c[4]));
    }

    function _jury(bytes memory code) internal pure returns (CoordinationLayerFactory.JuryRandomnessInput memory) {
        return CoordinationLayerFactory.JuryRandomnessInput({creationCode: code, wrapper: SET, confirmations: 10});
    }

    function testCoordinationLayerRefusesAnyModuleWithoutCode() public {
        CoordinationLayerFactory factory = new CoordinationLayerFactory();
        for (uint256 i = 0; i < 5; i++) {
            _expectNoCode();
            _coordination(factory, _codes(5, i));
        }
        _coordination(factory, _codes(5, 5));
    }

    function _economic(EconomicLayerFactory factory, bytes[] memory c) internal {
        factory.deployLayer(1, SET, SET, SET, SET, SET, SET, SET, c[0], c[1], c[2], c[3], c[4]);
    }

    function testEconomicLayerRefusesAnyModuleWithoutCode() public {
        EconomicLayerFactory factory = new EconomicLayerFactory();
        for (uint256 i = 0; i < 5; i++) {
            _expectNoCode();
            _economic(factory, _codes(5, i));
        }
        _economic(factory, _codes(5, 5));
    }

    function _governance(GovernanceLayerFactory factory, bytes[] memory c) internal {
        factory.deployLayer(1, "Shift", SET, SET, 1 days, SET, c[0], c[1], c[2]);
    }

    function testGovernanceLayerRefusesAnyModuleWithoutCode() public {
        GovernanceLayerFactory factory = new GovernanceLayerFactory();
        for (uint256 i = 0; i < 3; i++) {
            _expectNoCode();
            _governance(factory, _codes(3, i));
        }
        _governance(factory, _codes(3, 3));
    }

    function _core(VerificationLayerFactory factory, bytes[] memory c) internal {
        factory.deployCore(1, SET, SET, SET, SET, "uri", c[0], c[1], c[2], c[3]);
    }

    function _operations(VerificationLayerFactory factory, bytes[] memory c) internal {
        factory.deployOperations(
            1, SET, SET, VerificationLayerFactory.CoreDeployment(SET, SET, SET, SET), c[0], c[1], c[2], c[3]
        );
    }

    function testVerificationLayerRefusesAnyModuleWithoutCode() public {
        VerificationLayerFactory factory = new VerificationLayerFactory();
        for (uint256 i = 0; i < 4; i++) {
            _expectNoCode();
            _core(factory, _codes(4, i));
            _expectNoCode();
            _operations(factory, _codes(4, i));
        }
        _core(factory, _codes(4, 4));
        _operations(factory, _codes(4, 4));
    }
}
