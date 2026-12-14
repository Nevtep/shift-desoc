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

/// SHI-289 T2/T3: investor entry sends capital straight to the treasury Safe.
contract InvestorEntryTest is Test {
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

    function setUp() public {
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

        bytes4[] memory cAdmin = new bytes4[](2);
        cAdmin[0] = cohortRegistry.createCohort.selector;
        cAdmin[1] = cohortRegistry.setCohortActive.selector;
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
        bytes4[] memory pub = new bytes4[](1);
        pub[0] = manager.invest.selector;
        am.setTargetFunctionRole(address(manager), pub, am.PUBLIC_ROLE());

        bytes4[] memory rAdmin = new bytes4[](2);
        rAdmin[0] = router.setCommunityTreasury.selector;
        rAdmin[1] = router.setSupportedToken.selector;
        am.setTargetFunctionRole(address(router), rAdmin, am.ADMIN_ROLE());
        bytes4[] memory rDist = new bytes4[](1);
        rDist[0] = bytes4(keccak256("routeRevenue(address,uint256)"));
        am.setTargetFunctionRole(address(router), rDist, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, distributor, 0);
        router.setSupportedToken(address(usdc), true);
        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 1, 0);

        cohortId = manager.createCohort(15_000, 1, TERMS, 0, 0, true);
        usdc.mint(investor, 1_000_000e6);
        vm.prank(investor);
        usdc.approve(address(manager), type(uint256).max);
    }

    function _invest(uint256 amount) internal returns (uint256) {
        vm.prank(investor);
        return manager.invest(cohortId, amount, TERMS, bytes("meta"));
    }

    function testCapitalGoesStraightToTreasury() public {
        uint256 before = usdc.balanceOf(investor);
        uint256 tokenId = _invest(5_000e6);
        assertEq(usdc.balanceOf(investor), before - 5_000e6);
        assertEq(usdc.balanceOf(safe), 5_000e6);
        assertEq(usdc.balanceOf(address(manager)), 0);

        ValuableActionSBT.TokenData memory d = sbt.getTokenData(tokenId);
        assertEq(uint256(d.kind), uint256(ValuableActionSBT.TokenKind.INVESTMENT));
        assertEq(uint256(d.weight), 5_000e6);
        assertEq(sbt.ownerOf(tokenId), investor);
        assertEq(cohortRegistry.getInvestmentAmountByToken(tokenId), 5_000e6);
        assertEq(cohortRegistry.getInvestmentAmount(cohortId, investor), 5_000e6);
    }

    function testEoaTreasuryAlsoWorks() public {
        ICommunityRegistry.ModuleAddresses memory mods;
        mods.treasuryVault = address(0xE0A);
        communityRegistry.setCommunityModules(COMMUNITY_ID, mods);
        _invest(100e6);
        assertEq(usdc.balanceOf(address(0xE0A)), 100e6);
    }

    function testRevertsWithoutTreasury() public {
        ICommunityRegistry.ModuleAddresses memory mods;
        communityRegistry.setCommunityModules(COMMUNITY_ID, mods);
        vm.prank(investor);
        vm.expectRevert(Errors.ZeroAddress.selector);
        manager.invest(cohortId, 1e6, TERMS, "");
    }

    function testTermsMismatchReverts() public {
        vm.prank(investor);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Terms mismatch"));
        manager.invest(cohortId, 1e6, keccak256("other"), "");
    }

    function testInactiveCohortReverts() public {
        manager.setCohortActive(cohortId, false);
        vm.prank(investor);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cohort inactive"));
        manager.invest(cohortId, 1e6, TERMS, "");
    }

    function testZeroAmountReverts() public {
        vm.prank(investor);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Zero amount"));
        manager.invest(cohortId, 0, TERMS, "");
    }

    function testAmountAboveUint128Reverts() public {
        usdc.mint(investor, uint256(type(uint128).max) + 1);
        vm.prank(investor);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Amount too large"));
        manager.invest(cohortId, uint256(type(uint128).max) + 1, TERMS, "");
    }

    function testClosedAfterFirstRecovery() public {
        _invest(1_000e6);
        _sale(100e6);
        vm.prank(investor);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cohort closed to new investment"));
        manager.invest(cohortId, 1e6, TERMS, "");
    }

    function testNoMembershipOrCommunityTokenIsMinted() public {
        uint256 supplyBefore = usdc.totalSupply();
        _invest(10e6);
        assertEq(usdc.totalSupply(), supplyBefore, "no token minted or burned");
        assertEq(sbt.balanceOf(investor), 1, "only the investment SBT");
    }

    function testNoCapitalLessIssuancePath() public {
        (bool ok,) = address(manager).call(
            abi.encodeWithSignature("issueInvestment(address,uint256,uint128,bytes)", investor, cohortId, uint128(1), "")
        );
        assertFalse(ok, "issueInvestment must not exist");
        // the SBT and registry minters stay restricted
        vm.prank(investor);
        vm.expectRevert();
        sbt.mintInvestment(investor, cohortId, 1, "");
        vm.prank(investor);
        vm.expectRevert();
        vaRegistry.issueInvestment(investor, cohortId, 1, "");
    }

    function testNoInvestorWithdrawalSelectorsExist() public {
        string[8] memory sigs = [
            "withdraw(uint256)",
            "withdraw()",
            "refund(uint256)",
            "redeem(uint256)",
            "exit(uint256)",
            "claimBack(uint256)",
            "withdrawInvestment(uint256)",
            "burn(uint256)"
        ];
        address[4] memory targets = [address(manager), address(cohortRegistry), address(sbt), address(vaRegistry)];
        for (uint256 t = 0; t < targets.length; t++) {
            for (uint256 i = 0; i < sigs.length; i++) {
                (bool ok,) = targets[t].call(abi.encodeWithSignature(sigs[i], uint256(1)));
                assertFalse(ok, sigs[i]);
            }
        }
    }

    function testSbtIsNonTransferable() public {
        uint256 tokenId = _invest(10e6);
        vm.prank(investor);
        vm.expectRevert();
        sbt.transferFrom(investor, address(0xBAD), tokenId);
    }

    function testRecoversOnlyThroughTheWaterfall() public {
        uint256 tokenId = _invest(1_000e6);
        _sale(600e6);
        assertApproxEqAbs(router.getClaimableInvestment(tokenId, address(usdc)), 600e6, 1);
        uint256 before = usdc.balanceOf(investor);
        vm.prank(investor);
        router.claimInvestment(tokenId, address(usdc), investor);
        assertApproxEqAbs(usdc.balanceOf(investor) - before, 600e6, 1);
        // capped at the recovery target (150%)
        _sale(2_000e6);
        vm.prank(investor);
        router.claimInvestment(tokenId, address(usdc), investor);
        assertApproxEqAbs(usdc.balanceOf(investor) - before, 1_500e6, 2);
    }

    function testFuzzInvestAmount(uint128 amount) public {
        amount = uint128(bound(amount, 1, 1_000_000e6));
        uint256 tokenId = _invest(amount);
        assertEq(usdc.balanceOf(safe), amount);
        assertEq(uint256(sbt.getTokenData(tokenId).weight), amount);
    }

    function _sale(uint256 amount) internal {
        usdc.mint(distributor, amount);
        vm.startPrank(distributor);
        usdc.approve(address(router), amount);
        router.routeRevenue(address(usdc), amount);
        vm.stopPrank();
    }
}
