// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// SHI-289 T1: investment weight is the invested amount in raw token units (uint128).
/// 6-decimal USDC overflows uint32 at 4,294.967295 USDC.
contract InvestmentWeightTest is Test {
    ValuableActionSBT internal sbt;
    address internal manager = makeAddr("manager");

    function setUp() public {
        AccessManager am = new AccessManager(address(this));
        sbt = new ValuableActionSBT(address(am), 1);
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = sbt.mintInvestment.selector;
        am.setTargetFunctionRole(address(sbt), sel, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        am.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, manager, 0);
    }

    function testFiveThousandUsdcFitsInWeight() public {
        vm.prank(manager);
        uint256 id = sbt.mintInvestment(address(0xBEEF), 1, 5_000e6, "");
        ValuableActionSBT.TokenData memory d = sbt.getTokenData(id);
        assertEq(uint256(d.weight), 5_000e6);
    }

    function testMaxUint128Weight() public {
        vm.prank(manager);
        uint256 id = sbt.mintInvestment(address(0xBEEF), 1, type(uint128).max, "");
        assertEq(uint256(sbt.getTokenData(id).weight), uint256(type(uint128).max));
    }

    function testFuzzWeightRoundTrips(uint128 w) public {
        w = uint128(bound(w, 1, type(uint128).max));
        vm.prank(manager);
        uint256 id = sbt.mintInvestment(address(0xBEEF), 1, w, "");
        assertEq(uint256(sbt.getTokenData(id).weight), uint256(w));
    }
}
