// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {InvestorApproval} from "contracts/modules/InvestorApproval.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {MockERC20Dec, MockPolicyParams} from "test/mocks/RouterFixture.sol";
import {CohortWiring} from "test/mocks/CohortWiring.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// Stand-in for a Gnosis Safe: a contract that can hold ERC20.
contract SafeLike {}

/// @dev Real rounds stack: CohortRegistry, InvestmentCohortManager, RevenueRouter, InvestorApproval, SBT and
///      ValuableActionRegistry over a real AccessManager (the test contract is its admin) and a mock arbitrator.
abstract contract CohortStack is CohortWiring {
    uint256 constant COMMUNITY_ID = 1;
    bytes32 constant DOC = keccak256("revenue share until the return target, not a guarantee");
    uint64 constant WINDOW = 7 days;

    AccessManager am;
    CohortRegistry cohortRegistry;
    ValuableActionRegistry vaRegistry;
    ValuableActionSBT sbt;
    InvestmentCohortManager manager;
    MockCommunityRegistry communityRegistry;
    MockERC20Dec usdc;
    RevenueRouter router;
    MockPolicyParams params;
    InvestorApproval approval;
    MockArbitrator arbitrator;

    address safe;
    address investor = makeAddr("investor");
    address distributor = makeAddr("distributor");

    function _deployStack() internal {
        am = new AccessManager(address(this));
        communityRegistry = new MockCommunityRegistry();
        safe = address(new SafeLike());
        ICommunityRegistry.ModuleAddresses memory mods;
        mods.treasuryVault = safe;
        communityRegistry.setCommunityModules(COMMUNITY_ID, mods);

        usdc = new MockERC20Dec(6);
        params = new MockPolicyParams();
        params.setRevenuePolicy(COMMUNITY_ID, 5000, 5000);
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
        router = new RevenueRouter(
            address(am), address(params), address(cohortRegistry), address(sbt), COMMUNITY_ID, address(usdc)
        );
        approval = new InvestorApproval(address(am), address(cohortRegistry));

        _wireCohortRegistry(am, cohortRegistry, address(manager), address(router));
        cohortRegistry.setParamController(address(params));
        cohortRegistry.setInvestorApproval(address(approval));

        // SBT: the registry mints investments, the rounds manager ends them on a full refund
        bytes4[] memory sbtSel = new bytes4[](2);
        sbtSel[0] = sbt.mintInvestment.selector;
        sbtSel[1] = sbt.setEndedAt.selector;
        am.setTargetFunctionRole(address(sbt), sbtSel, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        am.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(vaRegistry), 0);
        am.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(manager), 0);
        vaRegistry.setValuableActionSBT(address(sbt));
        bytes4[] memory issue = new bytes4[](1);
        issue[0] = vaRegistry.issueInvestment.selector;
        am.setTargetFunctionRole(address(vaRegistry), issue, Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE);
        am.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, address(manager), 0);
        vaRegistry.setIssuanceModule(address(manager), true);

        // InvestorApproval: the objection window is opened by the role holder (the Marketplace when deployed)
        bytes4[] memory obj = new bytes4[](1);
        obj[0] = approval.openObjection.selector;
        am.setTargetFunctionRole(address(approval), obj, Roles.INVESTOR_APPROVAL_OBJECTION_ROLE);

        // Router
        bytes4[] memory rDist = new bytes4[](1);
        rDist[0] = router.routeRevenue.selector;
        am.setTargetFunctionRole(address(router), rDist, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, distributor, 0);
        router.setCommunityTreasury(safe);
        router.setSupportedToken(address(usdc), true);
        usdc.mint(distributor, type(uint128).max);
        vm.prank(distributor);
        usdc.approve(address(router), type(uint256).max);

        arbitrator = new MockArbitrator();
        manager.setArbitrator(address(arbitrator), "");
    }

    /// @dev Round terms with `tranches` (bps each), deadline in 10 days, one milestone due every 30 days after it
    function _terms(uint256 projectId, uint16 shareBps, uint256 target, uint256 minAmount, uint16[] memory tranches)
        internal
        view
        returns (InvestmentCohortManager.RoundTerms memory t)
    {
        uint256 n = tranches.length;
        t.projectId = projectId;
        t.shareBps = shareBps;
        t.targetRoiBps = 15_000;
        t.targetAmount = target;
        t.minAmount = minAmount;
        t.deadline = uint64(block.timestamp + 10 days);
        t.objectionWindow = WINDOW;
        t.documentHash = DOC;
        t.trancheBps = tranches;
        t.dueDates = new uint64[](n - 1);
        t.milestoneHashes = new bytes32[](n - 1);
        for (uint256 i = 0; i + 1 < n; i++) {
            t.dueDates[i] = t.deadline + uint64(30 days * (i + 1));
            t.milestoneHashes[i] = keccak256(abi.encode("milestone", i));
        }
    }

    function _one() internal pure returns (uint16[] memory a) {
        a = new uint16[](1);
        a[0] = 10_000;
    }

    function _three() internal pure returns (uint16[] memory a) {
        a = new uint16[](3);
        a[0] = 5000;
        a[1] = 3000;
        a[2] = 2000;
    }

    function _round(uint256 projectId, uint16 shareBps, uint256 target, uint256 minAmount, uint16[] memory tranches)
        internal
        returns (uint256)
    {
        return manager.createRound(_terms(projectId, shareBps, target, minAmount, tranches));
    }

    function _invest(address who, uint256 cohortId, uint256 amount) internal returns (uint256 tokenId) {
        usdc.mint(who, amount);
        bytes32 h = cohortRegistry.getCohort(cohortId).termsHash;
        vm.startPrank(who);
        usdc.approve(address(manager), amount);
        tokenId = manager.invest(cohortId, amount, h, "");
        vm.stopPrank();
    }

    function _routeSale(uint256 amount, uint256 projectId) internal {
        vm.prank(distributor);
        router.routeRevenue(address(usdc), amount, projectId);
    }
}
