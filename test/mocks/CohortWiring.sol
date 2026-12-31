// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @dev Roles of the cohort registry as deployed: admin setters, role 2 for the cohort manager, role 1 for the
///      router, and the two exact addresses stored. Must run as the AccessManager admin before any cohort exists.
abstract contract CohortWiring is Test {
    function _wireCohortRegistry(AccessManager am_, CohortRegistry reg, address manager_, address router_) internal {
        bytes4[] memory admin = new bytes4[](6);
        admin[0] = reg.setParamController.selector;
        admin[1] = reg.setRevenueRouter.selector;
        admin[2] = reg.setCohortManager.selector;
        admin[3] = reg.setInvestorApproval.selector;
        admin[4] = reg.pause.selector;
        admin[5] = reg.unpause.selector;
        am_.setTargetFunctionRole(address(reg), admin, am_.ADMIN_ROLE());
        bytes4[] memory mgr = new bytes4[](6);
        mgr[0] = reg.createCohort.selector;
        mgr[1] = reg.addInvestment.selector;
        mgr[2] = reg.closeRound.selector;
        mgr[3] = reg.failRound.selector;
        mgr[4] = reg.release.selector;
        mgr[5] = reg.stopReleases.selector;
        am_.setTargetFunctionRole(address(reg), mgr, Roles.COHORT_INVESTMENT_RECORDER_ROLE);
        bytes4[] memory rt = new bytes4[](1);
        rt[0] = reg.markRecovered.selector;
        am_.setTargetFunctionRole(address(reg), rt, Roles.COHORT_REVENUE_ROUTER_ROLE);
        am_.grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, manager_, 0);
        am_.grantRole(Roles.COHORT_REVENUE_ROUTER_ROLE, router_, 0);
        reg.setCohortManager(manager_);
        reg.setRevenueRouter(router_);
    }
}
