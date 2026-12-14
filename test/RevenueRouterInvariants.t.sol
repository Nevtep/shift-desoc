// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StdInvariant} from "forge-std/StdInvariant.sol";
import {Test} from "forge-std/Test.sol";
import {RouterFixture} from "test/mocks/RouterFixture.sol";

/// Random sequence of routings, (un)registrations, claims and treasury withdrawals.
contract RouterHandler is RouterFixture {
    uint256[3] public posIds;
    address[3] public posOwners;
    uint256[3] public invIds;
    address[3] public invOwners;
    uint256 public routings;
    uint256 public lateInvestAttempts;
    uint256[] internal lateIds;

    constructor() {
        _deployFixture(6);
        for (uint256 i = 0; i < 3; i++) {
            posOwners[i] = address(uint160(0xA00 + i));
            posIds[i] = sbt.mintPosition(posOwners[i], COMMUNITY_ID, uint32(100 * (i + 1)));
            invOwners[i] = address(uint160(0xB00 + i));
        }
        uint256 c1 = _cohort(15_000, 1);
        uint256 c2 = _cohort(20_000, 4);
        invIds[0] = _invest(c1, invOwners[0], 300e6);
        invIds[1] = _invest(c1, invOwners[1], 700e6);
        invIds[2] = _invest(c2, invOwners[2], 500e6);
    }

    function setPolicy(uint16 t, uint16 p, uint8 target, uint16 split) external {
        t = uint16(bound(t, 0, 10_000));
        p = uint16(bound(p, 0, 10_000 - t));
        target = uint8(bound(target, 0, 2));
        split = uint16(bound(split, 0, 10_000));
        params.setRevenuePolicy(COMMUNITY_ID, t, p, target, split);
    }

    function route(uint256 amount) external {
        amount = bound(amount, 1, 5_000e6);
        _route(amount);
        routings++;
    }

    function register(uint256 i) external {
        i = i % 3;
        if (router.positionRegistered(posIds[i])) return;
        router.registerPosition(posIds[i]);
    }

    function unregister(uint256 i) external {
        i = i % 3;
        if (!router.positionRegistered(posIds[i])) return;
        router.unregisterPosition(posIds[i]);
    }

    function claimPos(uint256 i) external {
        i = i % 3;
        vm.prank(posOwners[i]);
        router.claimPosition(posIds[i], address(token), posOwners[i]);
    }

    function claimInv(uint256 i) external {
        i = i % 3;
        vm.prank(invOwners[i]);
        router.claimInvestment(invIds[i], address(token), invOwners[i]);
    }

    function withdraw(uint256 amount) external {
        uint256 max = router.treasuryAccrual(address(token));
        if (max == 0) return;
        amount = bound(amount, 1, max);
        vm.prank(treasury);
        router.withdrawTreasury(address(token), amount, treasury);
    }

    function lateInvest() external {
        uint256 id = sbt.mintInvestmentToken(address(0xC0), COMMUNITY_ID, 1);
        lateInvestAttempts++;
        // allowed only while cohort 1 has recovered nothing
        try cohorts.addInvestment(1, address(0xC0), 1e6, id) {
            lateIds.push(id);
        } catch {}
    }

    function balanceHeld() public view returns (uint256) {
        return token.balanceOf(address(router));
    }

    function owed() public view returns (uint256 sum) {
        sum = router.treasuryAccrual(address(token));
        for (uint256 i = 0; i < 3; i++) {
            sum += router.getClaimablePosition(posIds[i], address(token));
            sum += router.getClaimableInvestment(invIds[i], address(token));
        }
        for (uint256 j = 0; j < lateIds.length; j++) {
            sum += router.getClaimableInvestment(lateIds[j], address(token));
        }
    }

    function dustBound() public view returns (uint256) {
        return routings * 12 + 12;
    }
}

contract RevenueRouterInvariantsTest is StdInvariant, Test {
    RouterHandler internal h;

    function setUp() public {
        h = new RouterHandler();
        targetContract(address(h));
        bytes4[] memory sels = new bytes4[](8);
        sels[0] = h.setPolicy.selector;
        sels[1] = h.route.selector;
        sels[2] = h.register.selector;
        sels[3] = h.unregister.selector;
        sels[4] = h.claimPos.selector;
        sels[5] = h.claimInv.selector;
        sels[6] = h.withdraw.selector;
        sels[7] = h.lateInvest.selector;
        targetSelector(FuzzSelector({addr: address(h), selectors: sels}));
    }

    /// Solvency: the router always holds at least everything it owes.
    function invariant_solvent() public view {
        assertGe(h.balanceHeld(), h.owed());
    }

    /// No leak: what is not owed is bounded dust.
    function invariant_dustBounded() public view {
        uint256 bal = h.balanceHeld();
        // Unowed balance is only rounding dust plus claimed-then-recomputed residue.
        // Withdrawn/claimed amounts left the router, so compare against what remains owed.
        assertLe(bal - h.owed(), h.dustBound());
    }
}
