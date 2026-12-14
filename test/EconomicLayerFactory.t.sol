// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {EconomicLayerFactory} from "contracts/modules/factories/EconomicLayerFactory.sol";
import {CommunityToken} from "contracts/tokens/CommunityToken.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockUSDC6} from "test/CommunityToken.t.sol";

contract EconomicLayerFactoryTest is Test {
    EconomicLayerFactory factory;
    AccessManager am;
    address constant DUMMY = address(0xD00D);

    function setUp() public {
        factory = new EconomicLayerFactory();
        am = new AccessManager(address(this));
    }

    function _deploy(address stable) internal returns (EconomicLayerFactory.Deployment memory) {
        return factory.deployLayer(
            1,
            "Test",
            address(am),
            DUMMY,
            DUMMY,
            DUMMY,
            DUMMY,
            stable,
            address(0x5AFE),
            type(CohortRegistry).creationCode,
            type(InvestmentCohortManager).creationCode,
            type(RevenueRouter).creationCode,
            type(CommunityToken).creationCode,
            type(TreasuryAdapter).creationCode
        );
    }

    function testZeroStableTokenReverts() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        _deploy(address(0));
    }

    function testMaxSupplyIsOneMillionWholeTokensInBackingDecimals() public {
        MockUSDC6 usdc6 = new MockUSDC6();
        EconomicLayerFactory.Deployment memory d = _deploy(address(usdc6));
        CommunityToken t = CommunityToken(d.communityToken);
        assertEq(t.decimals(), 6);
        assertEq(t.maxSupply(), 1_000_000 * 10 ** 6);
        assertEq(t.treasury(), address(0x5AFE));
    }
}
