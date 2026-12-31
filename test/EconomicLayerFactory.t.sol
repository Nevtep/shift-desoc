// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {EconomicLayerFactory} from "contracts/modules/factories/EconomicLayerFactory.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {InvestorApproval} from "contracts/modules/InvestorApproval.sol";
import {Errors} from "contracts/libs/Errors.sol";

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
            type(TreasuryAdapter).creationCode,
            type(InvestorApproval).creationCode
        );
    }

    function testZeroStableTokenReverts() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        _deploy(address(0));
    }

    function testDeploysTheUsdcEconomicLayer() public {
        EconomicLayerFactory.Deployment memory d = _deploy(address(0x1234));
        assertGt(d.cohortRegistry.code.length, 0);
        assertGt(d.investmentCohortManager.code.length, 0);
        assertGt(d.revenueRouter.code.length, 0);
        assertGt(d.treasuryAdapter.code.length, 0);
        assertGt(d.investorApproval.code.length, 0);
        assertEq(address(InvestorApproval(d.investorApproval).cohortRegistry()), d.cohortRegistry);
        assertEq(RevenueRouter(d.revenueRouter).investmentToken(), address(0x1234));
        assertEq(address(RevenueRouter(d.revenueRouter).cohortRegistry()), d.cohortRegistry);
    }
}
