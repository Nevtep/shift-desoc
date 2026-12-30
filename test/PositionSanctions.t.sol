// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {PositionSanctions} from "contracts/modules/PositionSanctions.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";
import {MockERC20Dec} from "test/mocks/RouterFixture.sol";

/// @notice Position sanctions (S28-S30) over the real router, SBT, permissions and ParamController
contract PositionSanctionsTest is Test {
    uint256 internal constant COMMUNITY_ID = 1;
    uint256 internal constant SALE = 1_000e6;
    bytes32 internal constant COORDINATOR = bytes32("role:coordinator");
    bytes32 internal constant WORKER = bytes32("role:worker");

    AccessManager internal am;
    ParamController internal params;
    RevenueRouter internal router;
    ValuableActionSBT internal sbt;
    SBTPermissions internal permissions;
    PositionSanctions internal sanctions;
    MockERC20Dec internal usdc;

    address internal coordinator = address(0xC0);
    address internal alice = address(0xA1);
    address internal bob = address(0xB0B);
    address internal random = address(0xBAD);
    address internal treasury = address(0xCAFE);

    uint256 internal coordinatorToken;
    uint256 internal aliceToken;
    uint256 internal bobToken;

    event PositionSuspended(uint256 indexed positionTokenId, address indexed by, bytes reason);
    event SanctionLifted(uint256 indexed positionTokenId);
    event SuspendedShareToTreasury(uint256 indexed communityId, address indexed token, uint256 amount);

    function setUp() public {
        vm.warp(1_000_000);
        usdc = new MockERC20Dec(6);
        am = new AccessManager(address(this));
        MockCommunityRegistry registry = new MockCommunityRegistry();
        registry.setAdmin(COMMUNITY_ID, address(this), true);
        params = new ParamController(address(this));
        params.setCommunityRegistry(address(registry));
        params.setRevenuePolicy(COMMUNITY_ID, 5000, 10_000); // no cohorts: every sale to positions

        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        CohortRegistry cohorts = new CohortRegistry(address(am), COMMUNITY_ID);
        router = new RevenueRouter(address(am), address(params), address(cohorts), address(sbt), COMMUNITY_ID, address(usdc));
        permissions = new SBTPermissions(address(am), COMMUNITY_ID, address(sbt));
        sanctions = new PositionSanctions(address(am), COMMUNITY_ID, address(permissions), address(router));

        bytes4[] memory suspend = new bytes4[](2);
        suspend[0] = router.suspendPosition.selector;
        suspend[1] = router.resumePosition.selector;
        am.setTargetFunctionRole(address(router), suspend, Roles.REVENUE_ROUTER_SANCTIONS_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_SANCTIONS_ROLE, address(sanctions), 0);

        bytes4[] memory notice = new bytes4[](1);
        notice[0] = sanctions.sanction.selector;
        permissions.setRequirements(
            address(sanctions), notice, ISBTPermissions.RequirementKind.POSITION, COORDINATOR
        );

        router.setCommunityTreasury(treasury);
        router.setSupportedToken(address(usdc), true);
        usdc.mint(address(this), type(uint128).max);
        usdc.approve(address(router), type(uint256).max);

        coordinatorToken = _position(coordinator, COORDINATOR);
        aliceToken = _position(alice, WORKER);
        bobToken = _position(bob, WORKER);
    }

    /*//////////////////////////////////////////////////////////////
                                SANCTION
    //////////////////////////////////////////////////////////////*/

    function testCoordinatorSanctionSuspendsAtOnce() public {
        vm.expectEmit(true, true, false, true);
        emit PositionSuspended(aliceToken, coordinator, "missed shifts");
        vm.prank(coordinator);
        sanctions.sanction(aliceToken, "missed shifts", coordinatorToken);

        assertTrue(sanctions.isSuspended(aliceToken));
        assertFalse(sanctions.isSuspended(bobToken));
        _route();
        assertEq(_claimable(aliceToken), 0);

        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already suspended"));
        sanctions.sanction(aliceToken, "", coordinatorToken);
    }

    function testOnlyTheCoordinationPositionOrTheAuthoritySanctions() public {
        uint256 randomToken = _position(random, WORKER);
        _expectDenied(random, randomToken); // wrong position type
        _expectDenied(random, coordinatorToken); // not the owner

        sbt.closePositionToken(coordinatorToken, 1);
        _expectDenied(coordinator, coordinatorToken); // ended position

        sanctions.sanction(aliceToken, "", 0); // the AccessManager admin is never locked out
    }

    function testNobodySanctionsTheirOwnPosition() public {
        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Own position"));
        sanctions.sanction(coordinatorToken, "", coordinatorToken);

        address admin = address(0xAD);
        am.grantRole(am.ADMIN_ROLE(), admin, 0); // the authority is not exempt
        uint256 adminToken = _position(admin, WORKER);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Own position"));
        sanctions.sanction(adminToken, "", 0);
    }

    function testRelayingThroughTheAccessManagerCannotHideTheCaller() public {
        address admin = address(0xAD);
        am.grantRole(am.ADMIN_ROLE(), admin, 0);
        uint256 adminToken = _position(admin, WORKER);
        bytes memory call_ = abi.encodeCall(sanctions.sanction, (adminToken, "", 0));

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(am)));
        am.execute(address(sanctions), call_);
    }

    function testOnlyEarningPositionsCanBeSanctioned() public {
        uint256 investment = sbt.mintInvestment(alice, 1, 100, "");
        _expectNotEarning(investment); // investors are never touched
        _expectNotEarning(999);

        sbt.closePositionToken(aliceToken, 1);
        router.unregisterPosition(aliceToken);
        _expectNotEarning(aliceToken);
    }

    function testASuspensionNeverExpiresByItself() public {
        _suspend();
        vm.warp(vm.getBlockTimestamp() + 3650 days);
        assertTrue(sanctions.isSuspended(aliceToken));
        _route();
        assertEq(_claimable(aliceToken), 0);
    }

    /*//////////////////////////////////////////////////////////////
                                REVENUE
    //////////////////////////////////////////////////////////////*/

    function testTheSuspendedShareGoesToTheTreasuryNeverToPeers() public {
        _suspend();
        vm.expectEmit(true, true, false, true, address(router));
        emit SuspendedShareToTreasury(COMMUNITY_ID, address(usdc), SALE / 3);
        _route();

        assertEq(_claimable(aliceToken), 0);
        assertEq(_claimable(bobToken), SALE / 3);
        assertEq(_claimable(coordinatorToken), SALE / 3);
        // Index rounding dust stays unallocated in the router
        assertEq(router.treasuryAccrual(address(usdc)), SALE / 3);
    }

    function testAPartialWorkShareAlsoSkipsTheSuspendedPosition() public {
        params.setRevenuePolicy(COMMUNITY_ID, 5000, 5000); // half of the sale to work, half to the treasury
        _suspend();
        _route();
        assertApproxEqAbs(_claimable(bobToken), SALE / 2 / 3, 1);
        assertEq(_claimable(aliceToken), 0);
        assertApproxEqAbs(router.treasuryAccrual(address(usdc)), SALE / 2 + SALE / 2 / 3, 2);
    }

    function testRevenueEarnedBeforeTheSuspensionStaysClaimable() public {
        _route();
        _suspend();
        _route();
        assertEq(_claim(aliceToken, alice), SALE / 3);
        assertEq(_claim(aliceToken, alice), 0);
    }

    function testRevokingASuspendedPositionKeepsOnlyWhatItEarnedBefore() public {
        _route();
        _suspend();
        _route();

        sbt.closePositionToken(aliceToken, 2);
        router.unregisterPosition(aliceToken); // what PositionManager.closePosition does
        assertFalse(sanctions.isSuspended(aliceToken));
        assertEq(router.activePositionPoints(), 200);

        _route(); // now split between the two that remain
        assertEq(_claim(aliceToken, alice), SALE / 3);
        assertEq(_claimable(bobToken), SALE / 3 * 2 + SALE / 2);
        // Index rounding dust stays unallocated in the router
        assertEq(router.treasuryAccrual(address(usdc)), SALE / 3);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not suspended"));
        sanctions.lift(aliceToken);
    }

    function testOnlyTheSanctionsModuleSuspendsInTheRouter() public {
        vm.startPrank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, coordinator));
        router.suspendPosition(aliceToken);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, coordinator));
        router.resumePosition(aliceToken);
        vm.stopPrank();
    }

    /// Index rounding dust stays unallocated in the router, so suspending and resuming never owes it twice.
    function testFuzzSuspendResumeNeverOverdrawsTheRouter(uint256 seed) public {
        am.grantRole(Roles.REVENUE_ROUTER_SANCTIONS_ROLE, address(this), 0);
        uint256[3] memory ids = [coordinatorToken, aliceToken, bobToken];
        for (uint256 step; step < 40; ++step) {
            seed = uint256(keccak256(abi.encode(seed, step)));
            uint256 id = ids[(seed >> 8) % 3];
            if (seed % 3 == 0) {
                router.routeRevenue(address(usdc), 1 + ((seed >> 16) % SALE), 0);
            } else if (router.positionSuspended(id)) {
                router.resumePosition(id);
            } else {
                router.suspendPosition(id);
            }
            assertGe(
                usdc.balanceOf(address(router)),
                router.treasuryAccrual(address(usdc)) + _claimable(ids[0]) + _claimable(ids[1]) + _claimable(ids[2])
            );
        }
    }

    function testAllPositionsSuspendedSendEverythingToTheTreasury() public {
        am.grantRole(Roles.REVENUE_ROUTER_SANCTIONS_ROLE, address(this), 0);
        router.suspendPosition(coordinatorToken);
        router.suspendPosition(aliceToken);
        router.suspendPosition(bobToken);
        router.routeRevenue(address(usdc), 999e6, 0);

        assertEq(router.treasuryAccrual(address(usdc)), 999e6);
        assertEq(_claimable(coordinatorToken) + _claimable(aliceToken) + _claimable(bobToken), 0);
    }

    function testATokenListedDuringASuspensionIsNotRecoveredOnLift() public {
        _suspend();
        MockERC20Dec other = new MockERC20Dec(18);
        router.setSupportedToken(address(other), true);
        other.mint(address(this), 999e18);
        other.approve(address(router), type(uint256).max);
        router.routeRevenue(address(other), 999e18, 0);

        sanctions.lift(aliceToken);

        assertEq(router.getClaimablePosition(aliceToken, address(other)), 0);
        assertEq(router.treasuryAccrual(address(other)), 333e18);
    }

    /*//////////////////////////////////////////////////////////////
                                 APPEAL
    //////////////////////////////////////////////////////////////*/

    function testGovernanceLiftsASuspension() public {
        _suspend();
        _route();

        vm.expectEmit(true, false, false, false);
        emit SanctionLifted(aliceToken);
        sanctions.lift(aliceToken);
        assertFalse(sanctions.isSuspended(aliceToken));
        assertEq(_claimable(aliceToken), 0, "no retroactive compensation");
        _route();
        assertEq(_claimable(aliceToken), SALE / 3);
    }

    function testNeitherTheCoordinatorNorTheHolderCanLift() public {
        _suspend();
        address[2] memory callers = [coordinator, alice];
        for (uint256 i; i < 2; ++i) {
            vm.prank(callers[i]);
            vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, callers[i]));
            sanctions.lift(aliceToken);
        }
    }

    /*//////////////////////////////////////////////////////////////
                                HELPERS
    //////////////////////////////////////////////////////////////*/

    function _position(address holder, bytes32 roleType) internal returns (uint256 id) {
        id = sbt.mintPosition(holder, roleType, 100, "");
        router.registerPosition(id);
    }

    function _suspend() internal {
        vm.prank(coordinator);
        sanctions.sanction(aliceToken, "", coordinatorToken);
    }

    function _route() internal {
        router.routeRevenue(address(usdc), SALE, 0);
    }

    function _claimable(uint256 id) internal view returns (uint256) {
        return router.getClaimablePosition(id, address(usdc));
    }

    function _claim(uint256 id, address who) internal returns (uint256 got) {
        uint256 before = usdc.balanceOf(who);
        vm.prank(who);
        router.claimPosition(id, address(usdc), who);
        got = usdc.balanceOf(who) - before;
    }

    function _expectDenied(address who, uint256 token) internal {
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, who));
        sanctions.sanction(aliceToken, "", token);
    }

    function _expectNotEarning(uint256 target) internal {
        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not an earning position"));
        sanctions.sanction(target, "", coordinatorToken);
    }
}
