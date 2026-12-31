// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {CohortStack} from "test/mocks/CohortStack.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";

/// @notice SHI-284: circuit breaker on InvestmentCohortManager, CohortRegistry and TreasuryAdapter
contract PauseCohortTreasuryTest is CohortStack {
    TreasuryAdapter adapter;
    address stranger = makeAddr("stranger");

    function setUp() public {
        _deployStack();
        adapter = new TreasuryAdapter(address(am), address(communityRegistry), COMMUNITY_ID);
    }

    function testPauseIsRestrictedOnEveryModule() public {
        address[3] memory mods = [address(manager), address(cohortRegistry), address(adapter)];
        for (uint256 i; i < mods.length; i++) {
            vm.prank(stranger);
            vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger));
            TreasuryAdapter(mods[i]).pause();

            TreasuryAdapter(mods[i]).pause();
            assertTrue(TreasuryAdapter(mods[i]).paused());
            vm.prank(stranger);
            vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger));
            TreasuryAdapter(mods[i]).unpause();
            TreasuryAdapter(mods[i]).unpause();
            assertFalse(TreasuryAdapter(mods[i]).paused());
        }
    }

    function testManagerPausedBlocksCapitalEntryPoints() public {
        uint256 cohortId = _round(0, 1000, 1_000e6, 100e6, _three());
        bytes32 h = cohortRegistry.getCohort(cohortId).termsHash;
        InvestmentCohortManager.RoundTerms memory t = _terms(0, 1000, 1_000e6, 100e6, _three());
        manager.pause();
        vm.startPrank(investor);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        manager.invest(cohortId, 1e6, h, "");
        vm.expectRevert(Pausable.EnforcedPause.selector);
        manager.closeRound(cohortId);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        manager.withdraw(cohortId);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        manager.finalizeMilestone(cohortId);
        vm.stopPrank();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        manager.createRound(t);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        manager.submitMilestone(cohortId, bytes32("e"));

        manager.unpause();
        _invest(investor, cohortId, 1_000e6);
        assertEq(usdc.balanceOf(address(manager)), 1_000e6, "escrowed until close");
        assertEq(usdc.balanceOf(safe), 0);
    }

    function testRegistryPausedBlocksAccountingButNotClosing() public {
        uint256 cohortId = _round(0, 1000, 1_000e6, 100e6, _one());
        _invest(investor, cohortId, 500e6);
        bytes32 h = cohortRegistry.getCohort(cohortId).termsHash;
        am.grantRole(Roles.COHORT_REVENUE_ROUTER_ROLE, address(this), 0);
        am.grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, address(this), 0);
        cohortRegistry.pause();
        vm.expectRevert(Pausable.EnforcedPause.selector);
        cohortRegistry.createCohort(0, 1000, 15_000, 1e6, 1, h);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        cohortRegistry.markRecovered(cohortId, 1);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        cohortRegistry.addInvestment(cohortId, investor, 1, 1);
        usdc.mint(investor, 1e6);
        vm.startPrank(investor);
        usdc.approve(address(manager), 1e6);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        manager.invest(cohortId, 1e6, h, "");
        vm.stopPrank();

        // Closing the round is never stuck by the registry pause
        vm.warp(block.timestamp + 11 days);
        manager.closeRound(cohortId);
        assertEq(uint8(cohortRegistry.getCohort(cohortId).status), uint8(CohortRegistry.Status.COLLECTING));
        assertEq(usdc.balanceOf(safe), 500e6);
    }

    function testAdapterPausedStopsPayloadGenerationOnly() public {
        adapter.setTokenAllowed(address(usdc), true);
        adapter.setDestinationAllowed(address(0xD00D), true);
        adapter.setCapBps(address(usdc), 10_000);
        (bool okBefore,) = adapter.validateSpend(address(usdc), address(0xD00D), 1);
        // whatever the base verdict is, pausing must flip it to PAUSED and block the builders
        adapter.pause();
        (bool ok, bytes32 reason) = adapter.validateSpend(address(usdc), address(0xD00D), 1);
        assertFalse(ok);
        assertEq(reason, bytes32("PAUSED"));
        vm.expectRevert(Pausable.EnforcedPause.selector);
        adapter.buildERC20TransferTx(address(usdc), address(0xD00D), 1);
        vm.expectRevert(Pausable.EnforcedPause.selector);
        adapter.buildVaultDepositTx(address(1), address(usdc), 1, "");

        adapter.unpause();
        (bool okAfter,) = adapter.validateSpend(address(usdc), address(0xD00D), 1);
        assertEq(okAfter, okBefore);
    }
}
