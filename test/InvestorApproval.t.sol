// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {RouterFixture} from "test/mocks/RouterFixture.sol";
import {InvestorApproval} from "contracts/modules/InvestorApproval.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";

/// @notice SHI-333 S8, S21, S24: investor votes per cohort. The test contract is the cohort manager.
contract InvestorApprovalTest is RouterFixture {
    uint8 internal constant ROUTER = 1;
    address internal constant TARGET = address(0x7E7);

    InvestorApproval internal approval;
    address internal alice = address(0xA11CE);
    address internal bob = address(0xB0B);
    address internal carol = address(0xCA201);
    address internal insider = address(0x1D51DE);
    address internal stranger = address(0xBAD);
    address internal opener = address(0x0BE7);

    event Approved(uint256 indexed cohortId, uint8 indexed kind, address indexed target, address investor, uint256 weight);
    event ObjectionOpened(bytes32 indexed key, uint64 endsAt);
    event Objected(uint256 indexed cohortId, bytes32 indexed key, address indexed investor, uint256 weight);

    function setUp() public {
        _deployFixture(6);
        approval = new InvestorApproval(address(am), address(cohorts));
        cohorts.setInvestorApproval(address(approval));
        bytes4[] memory sel = new bytes4[](1);
        sel[0] = approval.openObjection.selector;
        am.setTargetFunctionRole(address(approval), sel, Roles.INVESTOR_APPROVAL_OBJECTION_ROLE);
        am.grantRole(Roles.INVESTOR_APPROVAL_OBJECTION_ROLE, opener, 0);
    }

    /// @dev A closed, fully released general cohort with two investors
    function _cohortOf(address a, uint256 amountA, address b, uint256 amountB) internal returns (uint256 id) {
        id = _cohort(0, 1000, 15_000, amountA + amountB);
        _invest(id, a, amountA);
        if (amountB != 0) _invest(id, b, amountB);
        _close(id, amountA + amountB);
    }

    function _approve(address who, uint256 id) internal {
        vm.prank(who);
        approval.approve(id, ROUTER, TARGET);
    }

    function _open(bytes32 key) internal {
        vm.prank(opener);
        approval.openObjection(key, 7 days);
    }

    function _object(address who, uint256 id, bytes32 key) internal {
        vm.prank(who);
        approval.object(id, key);
    }

    /*//////////////////////////////////////////////////////////////
                                APPROVAL
    //////////////////////////////////////////////////////////////*/

    function testApprovalNeedsMoreThanHalfOfTheCohort() public {
        uint256 id = _cohortOf(alice, 500e6, bob, 500e6);
        vm.expectEmit(true, true, true, true, address(approval));
        emit Approved(id, ROUTER, TARGET, alice, 500e6);
        _approve(alice, id);
        assertEq(approval.approvedWeight(approval.approvalKey(ROUTER, TARGET), id), 500e6);
        assertFalse(approval.isApproved(ROUTER, TARGET), "exactly half is not a majority");

        _approve(bob, id);
        assertTrue(approval.isApproved(ROUTER, TARGET));
    }

    function testSilenceNeverApprovesWhileACohortIsOwed() public {
        _cohortOf(alice, 1000e6, address(0), 0);
        assertTrue(approval.hasOwedCohort());
        assertFalse(approval.isApproved(ROUTER, TARGET));
    }

    function testNobodyOwedApprovesEverything() public {
        assertFalse(approval.hasOwedCohort());
        assertTrue(approval.isApproved(ROUTER, TARGET));
        uint256 id = _cohortOf(alice, 1000e6, address(0), 0);
        vm.prank(address(router));
        cohorts.markRecovered(id, 1500e6); // fully recovered: ended
        assertFalse(approval.hasOwedCohort());
        assertTrue(approval.isApproved(ROUTER, TARGET));
    }

    function testEveryOwedCohortMustApprove() public {
        uint256 a = _cohortOf(alice, 600e6, bob, 400e6);
        uint256 b = _cohortOf(carol, 1000e6, address(0), 0);
        _approve(alice, a);
        assertFalse(approval.isApproved(ROUTER, TARGET), "cohort b has not approved");
        _approve(carol, b);
        assertTrue(approval.isApproved(ROUTER, TARGET));
    }

    function testApprovalIsForOneExactAddressAndKind() public {
        uint256 id = _cohortOf(alice, 1000e6, address(0), 0);
        _approve(alice, id);
        assertTrue(approval.isApproved(ROUTER, TARGET));
        assertFalse(approval.isApproved(ROUTER, address(0x7E8)));
        assertFalse(approval.isApproved(2, TARGET));

        vm.prank(alice);
        vm.expectRevert(Errors.ZeroAddress.selector);
        approval.approve(id, ROUTER, address(0));
    }

    function testOpenRoundsCount() public {
        uint256 a = _cohortOf(alice, 1000e6, address(0), 0);
        uint256 open = _cohort(0, 1000, 15_000, 1000e6);
        _invest(open, bob, 100e6); // raising, nothing released: still owed its return target
        _approve(alice, a);
        assertFalse(approval.isApproved(ROUTER, TARGET), "the open round has not approved");
        _approve(bob, open);
        assertTrue(approval.isApproved(ROUTER, TARGET));
    }

    function testACohortFundedByTheCommunityCannotOutvoteTheOthers() public {
        uint256 outsiders = _cohortOf(alice, 1000e6, address(0), 0);
        uint256 selfFunded = _cohortOf(insider, 1_000_000e6, address(0), 0);
        _approve(insider, selfFunded);
        assertFalse(approval.isApproved(ROUTER, TARGET), "a bigger cohort never speaks for another");

        // And the outsiders alone block a currency whatever the big cohort does
        bytes32 key = keccak256("currency");
        _open(key);
        _object(alice, outsiders, key);
        assertTrue(approval.blocked(key));
    }

    function testInvestingMoreTopsUpAnEarlierVote() public {
        uint256 id = _cohort(0, 1000, 15_000, 2000e6);
        _invest(id, alice, 400e6);
        _invest(id, bob, 600e6);
        _approve(alice, id);
        assertFalse(approval.isApproved(ROUTER, TARGET));

        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, alice));
        approval.approve(id, ROUTER, TARGET); // nothing new to count

        _invest(id, alice, 300e6); // 700 of 1300
        vm.expectEmit(true, true, true, true, address(approval));
        emit Approved(id, ROUTER, TARGET, alice, 300e6);
        _approve(alice, id);
        assertTrue(approval.isApproved(ROUTER, TARGET));
    }

    function testNoWeightReverts() public {
        uint256 id = _cohortOf(alice, 1000e6, address(0), 0);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        approval.approve(id, ROUTER, TARGET);

        bytes32 key = keccak256("k");
        _open(key);
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        approval.object(id, key);
    }

    /*//////////////////////////////////////////////////////////////
                               OBJECTION
    //////////////////////////////////////////////////////////////*/

    function testOnlyTheRoleOpensAnObjectionWindow() public {
        bytes32 key = keccak256("k");
        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger));
        approval.openObjection(key, 7 days);

        vm.expectEmit(true, false, false, true, address(approval));
        emit ObjectionOpened(key, uint64(block.timestamp + 7 days));
        _open(key);
        assertEq(approval.objectionEnd(key), block.timestamp + 7 days);

        vm.startPrank(opener);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already opened"));
        approval.openObjection(key, 7 days);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Zero window"));
        approval.openObjection(keccak256("other"), 0);
        vm.stopPrank();
    }

    function testObjectionOnlyWithinTheWindowAndFromAnOwedCohort() public {
        uint256 id = _cohortOf(alice, 1000e6, address(0), 0);
        bytes32 key = keccak256("k");
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No open window"));
        approval.object(id, key);

        _open(key);
        uint256 failed = _cohort(0, 1000, 15_000, 1000e6);
        _invest(failed, alice, 10e6);
        cohorts.failRound(failed);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Cohort not owed"));
        approval.object(failed, key);

        vm.warp(block.timestamp + 7 days + 1);
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "No open window"));
        approval.object(id, key);
    }

    function testAMajorityOfOneCohortBlocks() public {
        uint256 a = _cohortOf(alice, 600e6, bob, 400e6);
        _cohortOf(carol, 1000e6, address(0), 0);
        bytes32 key = keccak256("k");
        _open(key);

        vm.expectEmit(true, true, true, true, address(approval));
        emit Objected(a, key, bob, 400e6);
        _object(bob, a, key);
        assertFalse(approval.blocked(key), "a minority does not block");

        _object(alice, a, key);
        assertTrue(approval.blocked(key), "one cohort's majority is enough");
    }

    function testSilencePassesForObjections() public {
        _cohortOf(alice, 1000e6, address(0), 0);
        bytes32 key = keccak256("k");
        _open(key);
        vm.warp(block.timestamp + 7 days + 1);
        assertFalse(approval.blocked(key));
    }

    function testObjectingTwiceWithoutNewMoneyReverts() public {
        uint256 id = _cohortOf(alice, 600e6, bob, 400e6);
        bytes32 key = keccak256("k");
        _open(key);
        _object(bob, id, key);
        vm.prank(bob);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, bob));
        approval.object(id, key);
        assertEq(approval.objectedWeight(key, id), 400e6);
    }
}
