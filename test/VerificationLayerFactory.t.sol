// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {VerificationLayerFactory} from "contracts/modules/factories/VerificationLayerFactory.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {VerifierManager} from "contracts/modules/VerifierManager.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {PositionManager} from "contracts/modules/PositionManager.sol";
import {CredentialManager} from "contracts/modules/CredentialManager.sol";

/// @notice Each wizard transaction must stay far below the EIP-7825 per-transaction cap (2^24).
contract VerificationLayerFactoryTest is Test {
    uint256 internal constant EIP_7825_CAP = 16_777_216;
    /// @dev Budget per transaction: leaves ~34% headroom under the cap for contract growth.
    uint256 internal constant GAS_BUDGET = 12_500_000; // SHI-225: election lifecycle grew the core deploy; SBT now deploys in the second tx so both stay near 10-11M in CI; still under the EIP-7825 cap

    VerificationLayerFactory internal factory;
    AccessManager internal accessManager;
    address internal constant REGISTRY = address(0xC0FFEE);
    address internal constant TIMELOCK = address(0xA11CE);
    address internal constant PARAMS = address(0xBEEF);
    address internal constant MEMBERSHIP = address(0xCAFE);

    function setUp() public {
        factory = new VerificationLayerFactory();
        accessManager = new AccessManager(address(this));
    }

    function _core() internal returns (VerificationLayerFactory.CoreDeployment memory core, uint256 used) {
        uint256 g = gasleft();
        core = factory.deployCore(
            1,
            address(accessManager),
            REGISTRY,
            TIMELOCK,
            PARAMS,
            "ipfs://shift/vpt",
            type(VerifierPowerToken1155).creationCode,
            type(VerifierElection).creationCode,
            type(VerifierManager).creationCode,
            type(ValuableActionRegistry).creationCode
        );
        used = g - gasleft();
    }

    function _ops(VerificationLayerFactory.CoreDeployment memory core)
        internal
        returns (VerificationLayerFactory.Deployment memory d, uint256 used)
    {
        uint256 g = gasleft();
        d = factory.deployOperations(
            1,
            address(accessManager),
            MEMBERSHIP,
            core,
            type(ValuableActionSBT).creationCode,
            type(Engagements).creationCode,
            type(PositionManager).creationCode,
            type(CredentialManager).creationCode
        );
        used = g - gasleft();
    }

    function testEachTransactionStaysUnderBudget() public {
        (VerificationLayerFactory.CoreDeployment memory core, uint256 coreGas) = _core();
        (, uint256 opsGas) = _ops(core);
        emit log_named_uint("deployCore gas", coreGas);
        emit log_named_uint("deployOperations gas", opsGas);
        assertLt(coreGas, GAS_BUDGET, "core over budget");
        assertLt(opsGas, GAS_BUDGET, "operations over budget");
        assertLt(GAS_BUDGET, EIP_7825_CAP);
    }

    function testSecondTransactionPublishesTheFullLayer() public {
        (VerificationLayerFactory.CoreDeployment memory core,) = _core();
        (VerificationLayerFactory.Deployment memory d,) = _ops(core);

        assertEq(d.verifierPowerToken, core.verifierPowerToken);
        assertEq(d.valuableActionRegistry, core.valuableActionRegistry);
        assertTrue(d.engagements.code.length > 0, "engagements");
        assertTrue(d.positionManager.code.length > 0, "positions");
        assertTrue(d.credentialManager.code.length > 0, "credentials");
        (address vpt,,,,,,,) = factory.lastDeploymentByCaller(address(this));
        assertEq(vpt, core.verifierPowerToken, "last deployment readable");
    }
}
