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

    event SanctionNoticed(
        uint256 indexed positionTokenId, address indexed by, uint64 suspendFrom, uint64 until, bytes reason
    );
    event PositionSuspended(uint256 indexed positionTokenId, uint64 until);
    event PositionReactivated(uint256 indexed positionTokenId);
    event SanctionLifted(uint256 indexed positionTokenId);
    event SuspendedShareToTreasury(uint256 indexed communityId, address indexed token, uint256 amount);

    function setUp() public {
        vm.warp(1_000_000);
        usdc = new MockERC20Dec(6);
        am = new AccessManager(address(this));
        MockCommunityRegistry registry = new MockCommunityRegistry();
        registry.setTimelock(COMMUNITY_ID, address(this));
        params = new ParamController(address(this));
        params.setCommunityRegistry(address(registry));
        params.setRevenuePolicy(COMMUNITY_ID, 0, 10_000, 1, 0); // every sale to positions

        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        CohortRegistry cohorts = new CohortRegistry(address(am), COMMUNITY_ID);
        router = new RevenueRouter(address(am), address(params), address(cohorts), address(sbt), COMMUNITY_ID);
        permissions = new SBTPermissions(address(am), COMMUNITY_ID, address(sbt));
        sanctions = new PositionSanctions(
            address(am), COMMUNITY_ID, address(permissions), address(router), address(params)
        );

        bytes4[] memory suspend = new bytes4[](2);
        suspend[0] = router.suspendPosition.selector;
        suspend[1] = router.resumePosition.selector;
        am.setTargetFunctionRole(address(router), suspend, Roles.REVENUE_ROUTER_SANCTIONS_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_SANCTIONS_ROLE, address(sanctions), 0);

        bytes4[] memory notice = new bytes4[](1);
        notice[0] = sanctions.giveNotice.selector;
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
                                 NOTICE
    //////////////////////////////////////////////////////////////*/

    function testCoordinatorNoticeSuspendsOnlyAfterTheGracePeriod() public {
        uint64 from = uint64(block.timestamp + 3 days);
        vm.expectEmit(true, true, false, true);
        emit SanctionNoticed(aliceToken, coordinator, from, from + 10 days, "missed shifts");
        vm.prank(coordinator);
        sanctions.giveNotice(aliceToken, 10 days, "missed shifts", coordinatorToken);

        assertFalse(sanctions.isSuspended(aliceToken));
        _route();
        assertEq(_claimable(aliceToken), SALE / 3, "the notice alone changes nothing");

        vm.warp(from - 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Grace period not over"));
        sanctions.suspend(aliceToken);

        vm.warp(from);
        vm.expectEmit(true, false, false, true);
        emit PositionSuspended(aliceToken, from + 10 days);
        vm.prank(random); // the notice was already authorized: anyone applies it
        sanctions.suspend(aliceToken);
        assertTrue(sanctions.isSuspended(aliceToken));
        assertFalse(sanctions.isSuspended(bobToken));

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already suspended"));
        sanctions.suspend(aliceToken);
    }

    function testOnlyTheCoordinationPositionOrTheAuthorityGivesNotice() public {
        uint256 randomToken = _position(random, WORKER);
        _expectDenied(random, randomToken); // wrong position type
        _expectDenied(random, coordinatorToken); // not the owner

        sbt.closePositionToken(coordinatorToken, 1);
        _expectDenied(coordinator, coordinatorToken); // ended position

        sanctions.giveNotice(aliceToken, 1 days, "", 0); // the AccessManager admin is never locked out
    }

    function testNobodySanctionsTheirOwnPosition() public {
        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Own position"));
        sanctions.giveNotice(coordinatorToken, 1 days, "", coordinatorToken);

        address admin = address(0xAD);
        am.grantRole(am.ADMIN_ROLE(), admin, 0); // the authority is not exempt
        uint256 adminToken = _position(admin, WORKER);
        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Own position"));
        sanctions.giveNotice(adminToken, 1 days, "", 0);
    }

    function testRelayingThroughTheAccessManagerCannotHideTheCaller() public {
        address admin = address(0xAD);
        am.grantRole(am.ADMIN_ROLE(), admin, 0);
        uint256 adminToken = _position(admin, WORKER);
        bytes memory notice = abi.encodeCall(sanctions.giveNotice, (adminToken, 1 days, "", 0));

        vm.prank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(am)));
        am.execute(address(sanctions), notice);
    }

    function testOnlyEarningPositionsCanBeSanctioned() public {
        uint256 investment = sbt.mintInvestment(alice, 1, 100, "");
        _expectNotEarning(investment); // investors are never touched
        _expectNotEarning(999);

        sbt.closePositionToken(aliceToken, 1);
        router.unregisterPosition(aliceToken);
        _expectNotEarning(aliceToken);
    }

    function testTheSuspensionIsBoundedByTheGovernanceMaximum() public {
        _expectBadDuration(0);
        _expectBadDuration(30 days + 1); // default maximum
        params.setUint256(COMMUNITY_ID, params.POSITION_SANCTION_MAX_DURATION(), 5 days);
        _expectBadDuration(5 days + 1);
        _notice(5 days);
    }

    function testGovernanceSetsTheGracePeriod() public {
        params.setUint256(COMMUNITY_ID, params.POSITION_SANCTION_GRACE(), 7 days);
        _notice(1 days);
        vm.warp(block.timestamp + 7 days - 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Grace period not over"));
        sanctions.suspend(aliceToken);
        vm.warp(block.timestamp + 1);
        sanctions.suspend(aliceToken);
    }

    function testSanctionParamsAreBounded() public {
        bytes32 grace = params.POSITION_SANCTION_GRACE();
        bytes32 max = params.POSITION_SANCTION_MAX_DURATION();
        _expectOutOfRange(grace, 1 days - 1, "Sanction grace out of range");
        _expectOutOfRange(grace, 30 days + 1, "Sanction grace out of range");
        _expectOutOfRange(max, 1 days - 1, "Sanction duration out of range");
        _expectOutOfRange(max, 365 days + 1, "Sanction duration out of range");
        params.setUint256(COMMUNITY_ID, grace, 0); // back to the default
        params.setUint256(COMMUNITY_ID, max, 0);
    }

    function testRepeatedSanctionsNeverExtendASuspension() public {
        _notice(30 days);
        _expectSanctionOpen(); // pending
        vm.warp(block.timestamp + 3 days);
        sanctions.suspend(aliceToken);
        _expectSanctionOpen(); // suspended
        vm.warp(block.timestamp + 30 days);
        _expectSanctionOpen(); // expired, not yet reactivated

        sanctions.reactivate(aliceToken);
        _notice(30 days); // a new one starts with a new grace period, in which the position earns
        uint256 before = _claimable(aliceToken);
        _route();
        assertEq(_claimable(aliceToken) - before, SALE / 3);
    }

    function testAnUnappliedNoticeLapsesWithItsWindow() public {
        _notice(2 days);
        vm.warp(block.timestamp + 5 days);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Sanction lapsed"));
        sanctions.suspend(aliceToken);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not suspended"));
        sanctions.reactivate(aliceToken);
        _notice(2 days); // does not block a new one
    }

    function testSuspendNeedsANotice() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No sanction"));
        sanctions.suspend(aliceToken);
    }

    /*//////////////////////////////////////////////////////////////
                                REVENUE
    //////////////////////////////////////////////////////////////*/

    function testTheSuspendedShareGoesToTheTreasuryNeverToPeers() public {
        _suspend(10 days);
        vm.expectEmit(true, true, false, true, address(router));
        emit SuspendedShareToTreasury(COMMUNITY_ID, address(usdc), SALE / 3);
        _route();

        assertEq(_claimable(aliceToken), 0);
        assertEq(_claimable(bobToken), SALE / 3);
        assertEq(_claimable(coordinatorToken), SALE / 3);
        assertEq(router.treasuryAccrual(address(usdc)), SALE / 3);
    }

    function testSpilloverToPositionsAlsoSkipsTheSuspendedPosition() public {
        params.setRevenuePolicy(COMMUNITY_ID, 0, 0, 0, 0); // everything arrives as spillover
        _suspend(10 days);
        _route();
        assertEq(_claimable(bobToken), SALE / 3);
        assertEq(router.treasuryAccrual(address(usdc)), SALE / 3);
    }

    function testRevenueEarnedBeforeTheSuspensionStaysClaimable() public {
        _route();
        _suspend(10 days);
        _route();
        assertEq(_claim(aliceToken, alice), SALE / 3);
        assertEq(_claim(aliceToken, alice), 0);
    }

    function testRevenueKeepsGoingToTheTreasuryUntilReactivation() public {
        _suspend(10 days);
        vm.warp(block.timestamp + 10 days - 1);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Sanction not expired"));
        sanctions.reactivate(aliceToken);

        vm.warp(block.timestamp + 30 days); // expired long ago
        assertTrue(sanctions.isSuspended(aliceToken));
        _route();
        assertEq(_claimable(aliceToken), 0);

        vm.expectEmit(true, false, false, false);
        emit PositionReactivated(aliceToken);
        vm.prank(random); // the holder or anyone
        sanctions.reactivate(aliceToken);
        assertFalse(sanctions.isSuspended(aliceToken));
        assertEq(_claimable(aliceToken), 0, "nothing retroactive");

        _route();
        assertEq(_claimable(aliceToken), SALE / 3);
        assertEq(router.treasuryAccrual(address(usdc)), SALE / 3);
    }

    function testRevokingASuspendedPositionKeepsOnlyWhatItEarnedBefore() public {
        _route();
        _suspend(10 days);
        _route();

        sbt.closePositionToken(aliceToken, 2);
        router.unregisterPosition(aliceToken); // what PositionManager.closePosition does
        assertFalse(sanctions.isSuspended(aliceToken));
        assertEq(router.activePositionPoints(), 200);

        _route(); // now split between the two that remain
        assertEq(_claim(aliceToken, alice), SALE / 3);
        assertEq(_claimable(bobToken), SALE / 3 * 2 + SALE / 2);
        assertEq(router.treasuryAccrual(address(usdc)), SALE / 3);

        vm.warp(block.timestamp + 10 days);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not suspended"));
        sanctions.reactivate(aliceToken);
    }

    function testOnlyTheSanctionsModuleSuspendsInTheRouter() public {
        vm.startPrank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, coordinator));
        router.suspendPosition(aliceToken);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, coordinator));
        router.resumePosition(aliceToken);
        vm.stopPrank();
    }

    function testFuzzSuspendResumeNeverOverdrawsTheRouter(uint256 seed) public {
        am.grantRole(Roles.REVENUE_ROUTER_SANCTIONS_ROLE, address(this), 0);
        uint256[3] memory ids = [coordinatorToken, aliceToken, bobToken];
        for (uint256 step; step < 40; ++step) {
            seed = uint256(keccak256(abi.encode(seed, step)));
            uint256 id = ids[(seed >> 8) % 3];
            if (seed % 3 == 0) {
                router.routeRevenue(address(usdc), 1 + ((seed >> 16) % SALE));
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
        router.routeRevenue(address(usdc), 999e6);

        assertEq(router.treasuryAccrual(address(usdc)), 999e6);
        assertEq(_claimable(coordinatorToken) + _claimable(aliceToken) + _claimable(bobToken), 0);
    }

    function testATokenListedDuringASuspensionIsNotRecoveredOnReactivation() public {
        _suspend(10 days);
        MockERC20Dec other = new MockERC20Dec(18);
        router.setSupportedToken(address(other), true);
        other.mint(address(this), 999e18);
        other.approve(address(router), type(uint256).max);
        router.routeRevenue(address(other), 999e18);

        vm.warp(vm.getBlockTimestamp() + 10 days);
        sanctions.reactivate(aliceToken);

        assertEq(router.getClaimablePosition(aliceToken, address(other)), 0);
        assertEq(router.treasuryAccrual(address(other)), 333e18);
    }

    /*//////////////////////////////////////////////////////////////
                                 APPEAL
    //////////////////////////////////////////////////////////////*/

    function testGovernanceLiftsASuspension() public {
        _suspend(10 days);
        _route();

        vm.expectEmit(true, false, false, false);
        emit SanctionLifted(aliceToken);
        sanctions.lift(aliceToken);
        assertFalse(sanctions.isSuspended(aliceToken));
        assertEq(_claimable(aliceToken), 0, "no retroactive compensation");
        _route();
        assertEq(_claimable(aliceToken), SALE / 3);
    }

    function testGovernanceLiftsAPendingNotice() public {
        _notice(10 days);
        sanctions.lift(aliceToken);
        vm.warp(block.timestamp + 3 days);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No sanction"));
        sanctions.suspend(aliceToken);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No sanction"));
        sanctions.lift(aliceToken);
    }

    function testNeitherTheCoordinatorNorTheHolderCanLift() public {
        _suspend(10 days);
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

    function _notice(uint64 duration) internal {
        vm.prank(coordinator);
        sanctions.giveNotice(aliceToken, duration, "", coordinatorToken);
    }

    function _suspend(uint64 duration) internal {
        _notice(duration);
        vm.warp(block.timestamp + 3 days);
        sanctions.suspend(aliceToken);
    }

    function _route() internal {
        router.routeRevenue(address(usdc), SALE);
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
        sanctions.giveNotice(aliceToken, 1 days, "", token);
    }

    function _expectNotEarning(uint256 target) internal {
        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not an earning position"));
        sanctions.giveNotice(target, 1 days, "", coordinatorToken);
    }

    function _expectBadDuration(uint64 duration) internal {
        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Sanction duration"));
        sanctions.giveNotice(aliceToken, duration, "", coordinatorToken);
    }

    function _expectSanctionOpen() internal {
        vm.prank(coordinator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Sanction open"));
        sanctions.giveNotice(aliceToken, 30 days, "", coordinatorToken);
    }

    function _expectOutOfRange(bytes32 key, uint256 value, string memory reason) internal {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, reason));
        params.setUint256(COMMUNITY_ID, key, value);
    }
}
