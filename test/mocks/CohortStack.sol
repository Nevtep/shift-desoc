// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";
import {MockERC20Dec, MockPolicyParams} from "test/mocks/RouterFixture.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// Stand-in for a Gnosis Safe: a contract that can hold ERC20.
contract SafeLike {}

/// Shared stack for investor-entry and staged-release tests (real contracts, mock community registry).
abstract contract CohortStack is Test {
    uint256 constant COMMUNITY_ID = 1;
    bytes32 constant TERMS = keccak256("recovery target, not a guarantee");

    AccessManager am;
    CohortRegistry cohortRegistry;
    ValuableActionRegistry vaRegistry;
    ValuableActionSBT sbt;
    InvestmentCohortManager manager;
    MockCommunityRegistry communityRegistry;
    MockERC20Dec usdc;
    RevenueRouter router;
    MockPolicyParams params;

    address safe;
    address investor = makeAddr("investor");
    address distributor = makeAddr("distributor");
    uint256 cohortId;

    function _deployStack() internal {
        am = new AccessManager(address(this));
        communityRegistry = new MockCommunityRegistry();
        safe = address(new SafeLike());
        ICommunityRegistry.ModuleAddresses memory mods;
        mods.treasuryVault = safe;
        communityRegistry.setCommunityModules(COMMUNITY_ID, mods);

        usdc = new MockERC20Dec(6);
        cohortRegistry = new CohortRegistry(address(am), COMMUNITY_ID);
        vaRegistry = new ValuableActionRegistry(address(am), address(communityRegistry), address(this), COMMUNITY_ID);
        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        manager = new InvestmentCohortManager(
            address(am),
            address(cohortRegistry),
            address(vaRegistry),
            address(sbt),
            COMMUNITY_ID,
            address(communityRegistry),
            address(usdc)
        );
        params = new MockPolicyParams();
        router = new RevenueRouter(address(am), address(params), address(cohortRegistry), address(sbt), COMMUNITY_ID);

        bytes4[] memory cAdmin = new bytes4[](4);
        cAdmin[0] = cohortRegistry.createCohort.selector;
        cAdmin[1] = cohortRegistry.setCohortActive.selector;
        cAdmin[2] = cohortRegistry.setParamController.selector;
        cAdmin[3] = cohortRegistry.activatePlanCohort.selector;
        am.setTargetFunctionRole(address(cohortRegistry), cAdmin, am.ADMIN_ROLE());
        am.grantRole(am.ADMIN_ROLE(), address(manager), 0);
        bytes4[] memory rec = new bytes4[](1);
        rec[0] = cohortRegistry.addInvestment.selector;
        am.setTargetFunctionRole(address(cohortRegistry), rec, Roles.COHORT_INVESTMENT_RECORDER_ROLE);
        am.grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, address(manager), 0);
        bytes4[] memory rt = new bytes4[](1);
        rt[0] = cohortRegistry.markRecovered.selector;
        am.setTargetFunctionRole(address(cohortRegistry), rt, Roles.COHORT_REVENUE_ROUTER_ROLE);
        am.grantRole(Roles.COHORT_REVENUE_ROUTER_ROLE, address(router), 0);

        bytes4[] memory sbtSel = new bytes4[](1);
        sbtSel[0] = sbt.mintInvestment.selector;
        am.setTargetFunctionRole(address(sbt), sbtSel, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        am.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(vaRegistry), 0);
        bytes4[] memory regAdmin = new bytes4[](2);
        regAdmin[0] = vaRegistry.setValuableActionSBT.selector;
        regAdmin[1] = vaRegistry.setIssuanceModule.selector;
        am.setTargetFunctionRole(address(vaRegistry), regAdmin, am.ADMIN_ROLE());
        vaRegistry.setValuableActionSBT(address(sbt));
        am.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, address(manager), 0);
        vaRegistry.setIssuanceModule(address(manager), true);

        bytes4[] memory mgrAdmin = new bytes4[](2);
        mgrAdmin[0] = manager.createCohort.selector;
        mgrAdmin[1] = manager.setCohortActive.selector;
        am.setTargetFunctionRole(address(manager), mgrAdmin, am.ADMIN_ROLE());
        bytes4[] memory staged = new bytes4[](4);
        staged[0] = manager.createPlan.selector;
        staged[1] = manager.closeCommitments.selector;
        staged[2] = manager.submitMilestone.selector;
        staged[3] = manager.enableRefund.selector;
        am.setTargetFunctionRole(address(manager), staged, am.ADMIN_ROLE());
        bytes4[] memory pub = new bytes4[](8);
        pub[0] = manager.invest.selector;
        pub[1] = manager.commit.selector;
        pub[2] = manager.voteMilestone.selector;
        pub[3] = manager.attest.selector;
        pub[4] = manager.finalizeMilestone.selector;
        pub[5] = manager.releaseTranche.selector;
        pub[6] = manager.claimRefund.selector;
        pub[7] = manager.invest.selector;
        am.setTargetFunctionRole(address(manager), pub, am.PUBLIC_ROLE());

        bytes4[] memory rAdmin = new bytes4[](2);
        rAdmin[0] = router.setCommunityTreasury.selector;
        rAdmin[1] = router.setSupportedToken.selector;
        am.setTargetFunctionRole(address(router), rAdmin, am.ADMIN_ROLE());
        bytes4[] memory rDist = new bytes4[](2);
        rDist[0] = bytes4(keccak256("routeRevenue(address,uint256)"));
        rDist[1] = bytes4(keccak256("routeRevenue(address,uint256,uint256)"));
        am.setTargetFunctionRole(address(router), rDist, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, distributor, 0);
        router.setSupportedToken(address(usdc), true);
        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 1, 0);

        cohortId = manager.createCohort(15_000, 1, TERMS, 0, 0, true);
    }
}
