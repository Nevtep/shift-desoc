// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {Types} from "../contracts/libs/Types.sol";
import {ValuableActionSBT} from "../contracts/modules/ValuableActionSBT.sol";
import {Roles} from "../contracts/libs/Roles.sol";
import {Errors} from "../contracts/libs/Errors.sol";
import {IValuableActionSBT} from "../contracts/core/interfaces/IValuableActionSBT.sol";
import {
    CountingAddOn,
    RevertingAddOn,
    GasBurningAddOn,
    ReturnBombAddOn,
    ReentrantAddOn,
    NotAnAddOn
} from "./mocks/AddOnMocks.sol";

contract ValuableActionSBTTest is Test {
    ValuableActionSBT public valuableActionSBT;
    AccessManager public accessManager;
    uint256 public constant COMMUNITY_ID = 1;

    address public owner = makeAddr("owner");
    address public manager = makeAddr("manager");
    address public governance = makeAddr("governance");
    address public alice = makeAddr("alice");
    address public bob = makeAddr("bob");

    function setUp() public {
        accessManager = new AccessManager(owner);
        valuableActionSBT = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);

        vm.startPrank(owner);
        bytes4[] memory selectors = new bytes4[](7);
        selectors[0] = valuableActionSBT.mintEngagement.selector;
        selectors[1] = valuableActionSBT.mintPosition.selector;
        selectors[2] = valuableActionSBT.mintInvestment.selector;
        selectors[3] = valuableActionSBT.setEndedAt.selector;
        selectors[4] = valuableActionSBT.closePositionToken.selector;
        selectors[5] = valuableActionSBT.updateTokenURI.selector;
        selectors[6] = valuableActionSBT.mintRoleFromPosition.selector;
        accessManager.setTargetFunctionRole(address(valuableActionSBT), selectors, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, manager, 0);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, governance, 0);
        vm.stopPrank();
    }

    /*//////////////////////////////////////////////////////////////
                          CONSTRUCTOR TESTS
    //////////////////////////////////////////////////////////////*/
    function testConstructorSetsRolesAndCounters() public view {
        (bool isAdmin,) = accessManager.hasRole(accessManager.ADMIN_ROLE(), owner);
        assertTrue(isAdmin);
        (bool isManager,) = accessManager.hasRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, manager);
        assertTrue(isManager);
        assertEq(valuableActionSBT.nextTokenId(), 1);
    }

    function testConstructorZeroAddressReverts() public {
        vm.expectRevert();
        new ValuableActionSBT(address(0), COMMUNITY_ID);

        vm.expectRevert();
        new ValuableActionSBT(address(accessManager), 0);
    }

    /*//////////////////////////////////////////////////////////////
                           MINT ENGAGEMENT
    //////////////////////////////////////////////////////////////*/
    function testMintEngagementWorkSubtype() public {
        bytes memory metadata = bytes("{engagement:1}");

        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintEngagement(
            alice,
            Types.EngagementSubtype.WORK,
            bytes32("ACTION1"),
            metadata
        );

        assertEq(tokenId, 1);
        ValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        assertEq(uint256(data.kind), uint256(ValuableActionSBT.TokenKind.WORK));
        assertEq(data.communityId, COMMUNITY_ID);
        assertEq(data.actionTypeId, bytes32("ACTION1"));
        assertEq(data.roleTypeId, bytes32(0));
        assertEq(data.cohortId, 0);
        assertEq(data.points, 0);
        assertEq(data.weight, 0);
        assertEq(data.endedAt, 0);
        assertEq(data.verifier, address(0));
        assertEq(valuableActionSBT.ownerOf(tokenId), alice);
    }

    function testMintEngagementRoleStoresRoleType() public {
        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintEngagement(
            alice,
            Types.EngagementSubtype.ROLE,
            bytes32("ROLE-ADMIN"),
            ""
        );

        ValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        assertEq(uint256(data.kind), uint256(ValuableActionSBT.TokenKind.ROLE));
        assertEq(data.actionTypeId, bytes32(0));
        assertEq(data.roleTypeId, bytes32("ROLE-ADMIN"));
    }

    function testMintEngagementInvalidInputsRevert() public {
        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.mintEngagement(address(0), Types.EngagementSubtype.WORK, bytes32("A"), "");

        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.mintEngagement(alice, Types.EngagementSubtype.WORK, bytes32(0), "");
    }

    /*//////////////////////////////////////////////////////////////
                             MINT POSITION
    //////////////////////////////////////////////////////////////*/
    function testMintPositionStoresData() public {
        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintPosition(alice, bytes32("POSITION"), 50, bytes("meta"));

        ValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        assertEq(uint256(data.kind), uint256(ValuableActionSBT.TokenKind.POSITION));
        assertEq(data.communityId, COMMUNITY_ID);
        assertEq(data.roleTypeId, bytes32("POSITION"));
        assertEq(data.points, 50);
    }

    function testMintPositionInvalidInputsRevert() public {
        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.mintPosition(alice, bytes32(0), 1, "");
    }

    /*//////////////////////////////////////////////////////////////
                           MINT INVESTMENT
    //////////////////////////////////////////////////////////////*/
    function testMintInvestmentStoresData() public {
        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintInvestment(bob, 1, 100, bytes("invest"));

        ValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        assertEq(uint256(data.kind), uint256(ValuableActionSBT.TokenKind.INVESTMENT));
        assertEq(data.communityId, COMMUNITY_ID);
        assertEq(data.cohortId, 1);
        assertEq(data.weight, 100);
    }

    function testMintInvestmentInvalidInputsRevert() public {
        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.mintInvestment(bob, 0, 1, "");
    }

    /*//////////////////////////////////////////////////////////////
                              METADATA
    //////////////////////////////////////////////////////////////*/
    function testUpdateTokenURI() public {
        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintEngagement(alice, Types.EngagementSubtype.WORK, bytes32("ACTION1"), "");

        vm.prank(manager);
        valuableActionSBT.updateTokenURI(tokenId, "ipfs://example");

        assertEq(valuableActionSBT.tokenURI(tokenId), "ipfs://example");
    }

    function testSetEndedAt() public {
        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintPosition(alice, bytes32("POSITION"), 10, "");

        vm.prank(manager);
        valuableActionSBT.setEndedAt(tokenId, 1234);

        ValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        assertEq(data.endedAt, 1234);
    }

    function testSetEndedAtNonexistentReverts() public {
        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.setEndedAt(99, 1);
    }

    /*//////////////////////////////////////////////////////////////
                              SOULBOUND
    //////////////////////////////////////////////////////////////*/
    function testSoulboundTransferReverts() public {
        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintEngagement(alice, Types.EngagementSubtype.WORK, bytes32("ACTION1"), "");

        vm.prank(alice);
        vm.expectRevert(ValuableActionSBT.Soulbound.selector);
        valuableActionSBT.transferFrom(alice, bob, tokenId);
    }

    function testSoulboundApproveReverts() public {
        vm.prank(manager);
        uint256 tokenId = valuableActionSBT.mintEngagement(alice, Types.EngagementSubtype.WORK, bytes32("ACTION1"), "");

        vm.prank(alice);
        vm.expectRevert(ValuableActionSBT.Soulbound.selector);
        valuableActionSBT.approve(bob, tokenId);
    }

    function testSoulboundSetApprovalForAllReverts() public {
        vm.prank(manager);
        valuableActionSBT.mintEngagement(alice, Types.EngagementSubtype.WORK, bytes32("ACTION1"), "");

        vm.prank(alice);
        vm.expectRevert(ValuableActionSBT.Soulbound.selector);
        valuableActionSBT.setApprovalForAll(bob, true);
    }

    /*//////////////////////////////////////////////////////////////
                              ADD-ON CONNECTOR
    //////////////////////////////////////////////////////////////*/
    event TokenIssued(uint256 indexed tokenId, ValuableActionSBT.TokenKind kind, uint256 indexed communityId, address indexed subject);
    event AddOnAdded(address indexed addOn);
    event AddOnRemoved(address indexed addOn);
    event AddOnFailed(address indexed addOn, uint256 indexed tokenId, bool ended);

    function _register(address addOn) internal {
        vm.prank(owner);
        valuableActionSBT.addAddOn(addOn);
    }

    function _mintPositionToken() internal returns (uint256) {
        vm.prank(manager);
        return valuableActionSBT.mintPosition(alice, bytes32("POSITION"), 10, "");
    }

    // S1
    function testAddAddOnRegistersAndEmits() public {
        CountingAddOn a = new CountingAddOn();
        vm.expectEmit(true, false, false, false, address(valuableActionSBT));
        emit AddOnAdded(address(a));
        _register(address(a));

        assertTrue(valuableActionSBT.isAddOn(address(a)));
        assertEq(valuableActionSBT.addOnCount(), 1);
        assertEq(valuableActionSBT.getAddOns()[0], address(a));
    }

    function testRemoveAddOnSwapAndPopAndEmits() public {
        CountingAddOn a = new CountingAddOn();
        CountingAddOn b = new CountingAddOn();
        CountingAddOn c = new CountingAddOn();
        _register(address(a));
        _register(address(b));
        _register(address(c));

        vm.expectEmit(true, false, false, false, address(valuableActionSBT));
        emit AddOnRemoved(address(a));
        vm.prank(owner);
        valuableActionSBT.removeAddOn(address(a));

        assertFalse(valuableActionSBT.isAddOn(address(a)));
        address[] memory list = valuableActionSBT.getAddOns();
        assertEq(list.length, 2);
        assertEq(list[0], address(c));
        assertEq(list[1], address(b));
    }

    function testAddAddOnRevertsForNonAdmin() public {
        CountingAddOn a = new CountingAddOn();
        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.addAddOn(address(a));

        _register(address(a));
        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.removeAddOn(address(a));
    }

    function testAddAddOnRejectsZeroDuplicateEoaAndUnrelatedContract() public {
        address eoa = makeAddr("eoa");
        address notAddOn = address(new NotAnAddOn());
        CountingAddOn a = new CountingAddOn();
        vm.startPrank(owner);
        vm.expectRevert(Errors.ZeroAddress.selector);
        valuableActionSBT.addAddOn(address(0));

        vm.expectRevert();
        valuableActionSBT.addAddOn(eoa);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Not an add-on"));
        valuableActionSBT.addAddOn(notAddOn);

        valuableActionSBT.addAddOn(address(a));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Add-on already registered"));
        valuableActionSBT.addAddOn(address(a));
        vm.stopPrank();
    }

    function testRemoveAddOnUnknownReverts() public {
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown add-on"));
        valuableActionSBT.removeAddOn(address(0xBEEF));
    }

    function testNinthAddOnReverts() public {
        assertEq(valuableActionSBT.MAX_ADD_ONS(), 8);
        for (uint256 i; i < 8; i++) _register(address(new CountingAddOn()));
        CountingAddOn ninth = new CountingAddOn();
        vm.prank(owner);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Too many add-ons"));
        valuableActionSBT.addAddOn(address(ninth));
        assertEq(valuableActionSBT.addOnCount(), 8);
    }

    function testGasConstantIs150k() public view {
        assertEq(valuableActionSBT.ADD_ON_GAS(), 150_000);
    }

    // S2: every mint path notifies once with the stored data
    function testMintEngagementNotifiesAddOn() public {
        CountingAddOn a = new CountingAddOn();
        _register(address(a));
        vm.prank(manager);
        uint256 id =
            valuableActionSBT.mintEngagement(alice, Types.EngagementSubtype.WORK, bytes32("ACTION1"), "meta");

        assertEq(a.noticeCount(), 1);
        CountingAddOn.Notice memory n = a.noticeAt(0);
        assertFalse(n.ended);
        assertEq(n.tokenId, id);
        assertEq(uint256(n.kind), uint256(IValuableActionSBT.TokenKind.WORK));
        assertEq(n.actionTypeId, bytes32("ACTION1"));
        assertEq(n.subject, alice);
        assertEq(n.metadata, bytes("meta"));
    }

    function testMintPositionNotifiesAddOn() public {
        CountingAddOn a = new CountingAddOn();
        _register(address(a));
        uint256 id = _mintPositionToken();
        assertEq(a.issuedCount(), 1);
        assertEq(a.noticeAt(0).tokenId, id);
        assertEq(uint256(a.noticeAt(0).kind), uint256(IValuableActionSBT.TokenKind.POSITION));
    }

    function testMintInvestmentNotifiesAddOn() public {
        CountingAddOn a = new CountingAddOn();
        _register(address(a));
        vm.prank(manager);
        valuableActionSBT.mintInvestment(bob, 1, 100, "inv");
        assertEq(a.issuedCount(), 1);
        assertEq(a.noticeAt(0).subject, bob);
        assertEq(uint256(a.noticeAt(0).kind), uint256(IValuableActionSBT.TokenKind.INVESTMENT));
    }

    function testMintRoleFromPositionNotifiesIssuedNotEnded() public {
        CountingAddOn a = new CountingAddOn();
        _register(address(a));
        vm.prank(manager);
        valuableActionSBT.mintRoleFromPosition(alice, bytes32("ROLE"), 5, 10, 20, 1, "");
        assertEq(a.issuedCount(), 1);
        assertEq(a.endedCount(), 0);
        assertEq(uint256(a.noticeAt(0).kind), uint256(IValuableActionSBT.TokenKind.ROLE));
    }

    function testMintNotifiesAddOnsInRegistrationOrderOnce() public {
        CountingAddOn a = new CountingAddOn();
        CountingAddOn b = new CountingAddOn();
        _register(address(a));
        _register(address(b));
        _mintPositionToken();
        assertEq(a.issuedCount(), 1);
        assertEq(b.issuedCount(), 1);
    }

    function testNoticeRunsAfterTokenStateIsWritten() public {
        StateReadingAddOn a = new StateReadingAddOn(valuableActionSBT);
        _register(address(a));
        uint256 id = _mintPositionToken();
        assertEq(a.seenOwner(), alice);
        assertEq(a.seenTokenId(), id);
        assertEq(a.seenRoleType(), bytes32("POSITION"));
    }

    function testRemovedAddOnIsNotNotified() public {
        CountingAddOn a = new CountingAddOn();
        _register(address(a));
        vm.prank(owner);
        valuableActionSBT.removeAddOn(address(a));
        _mintPositionToken();
        assertEq(a.noticeCount(), 0);
    }

    // S3
    function testSetEndedAtNotifiesOnlyOnZeroToNonZero() public {
        uint256 id = _mintPositionToken();
        CountingAddOn a = new CountingAddOn();
        _register(address(a));

        vm.prank(manager);
        valuableActionSBT.setEndedAt(id, 100);
        assertEq(a.endedCount(), 1);
        assertTrue(a.noticeAt(0).ended);
        assertEq(a.noticeAt(0).tokenId, id);
        assertEq(a.noticeAt(0).subject, alice);

        vm.prank(manager);
        valuableActionSBT.setEndedAt(id, 200); // already ended
        assertEq(a.endedCount(), 1);

        vm.prank(manager);
        valuableActionSBT.setEndedAt(id, 0); // reopen
        assertEq(a.endedCount(), 1);

        vm.prank(manager);
        valuableActionSBT.setEndedAt(id, 300); // ends again
        assertEq(a.endedCount(), 2);
    }

    function testClosePositionTokenNotifiesEnded() public {
        uint256 id = _mintPositionToken();
        CountingAddOn a = new CountingAddOn();
        _register(address(a));
        vm.prank(manager);
        valuableActionSBT.closePositionToken(id, 2);
        assertEq(a.endedCount(), 1);
        assertEq(uint256(a.noticeAt(0).kind), uint256(IValuableActionSBT.TokenKind.POSITION));
    }

    function testRevertedEndingNotifiesNobody() public {
        CountingAddOn a = new CountingAddOn();
        _register(address(a));
        uint256 id = _mintPositionToken();
        vm.prank(manager);
        valuableActionSBT.closePositionToken(id, 1);
        vm.prank(manager);
        vm.expectRevert();
        valuableActionSBT.closePositionToken(id, 1);
        assertEq(a.endedCount(), 1);
    }

    // S4
    function testRevertingAddOnNeverBlocksMintAndEmitsFailure() public {
        RevertingAddOn bad = new RevertingAddOn();
        CountingAddOn good = new CountingAddOn();
        _register(address(bad));
        _register(address(good));

        vm.expectEmit(true, true, false, true, address(valuableActionSBT));
        emit AddOnFailed(address(bad), 1, false);
        uint256 id = _mintPositionToken();

        assertEq(id, 1);
        assertEq(valuableActionSBT.ownerOf(id), alice);
        assertEq(good.issuedCount(), 1);
    }

    function testRevertingAddOnNeverBlocksEndingAndEmitsFailure() public {
        uint256 id = _mintPositionToken();
        RevertingAddOn bad = new RevertingAddOn();
        CountingAddOn good = new CountingAddOn();
        _register(address(bad));
        _register(address(good));

        vm.expectEmit(true, true, false, true, address(valuableActionSBT));
        emit AddOnFailed(address(bad), id, true);
        vm.prank(manager);
        valuableActionSBT.closePositionToken(id, 1);

        assertEq(good.endedCount(), 1);
        assertGt(valuableActionSBT.getTokenData(id).endedAt, 0);
    }

    function testGasBurningAddOnIsBoundedAndSkipped() public {
        GasBurningAddOn bad = new GasBurningAddOn();
        vm.prank(manager);
        uint256 g0 = gasleft();
        valuableActionSBT.mintPosition(alice, bytes32("POSITION"), 10, "");
        uint256 baseline = g0 - gasleft();
        _register(address(bad));

        vm.expectEmit(true, true, false, true, address(valuableActionSBT));
        emit AddOnFailed(address(bad), 2, false);
        vm.prank(manager);
        uint256 gasBefore = gasleft();
        valuableActionSBT.mintPosition(alice, bytes32("POSITION"), 10, "");
        uint256 used = gasBefore - gasleft();

        assertLt(used, baseline + valuableActionSBT.ADD_ON_GAS() + 60_000);
        assertEq(valuableActionSBT.ownerOf(2), alice);
    }

    function testAddOnWithoutCodeNeverBlocksMintOrEnding() public {
        CountingAddOn gone = new CountingAddOn();
        _register(address(gone));
        vm.etch(address(gone), "");

        vm.expectEmit(true, true, false, true, address(valuableActionSBT));
        emit AddOnFailed(address(gone), 1, false);
        uint256 id = _mintPositionToken();
        assertEq(valuableActionSBT.ownerOf(id), alice);

        vm.expectEmit(true, true, false, true, address(valuableActionSBT));
        emit AddOnFailed(address(gone), id, true);
        vm.prank(manager);
        valuableActionSBT.closePositionToken(id, 1);
        assertGt(valuableActionSBT.getTokenData(id).endedAt, 0);
    }

    function testReturnBombAddOnDoesNotBlock() public {
        ReturnBombAddOn bad = new ReturnBombAddOn();
        _register(address(bad));
        uint256 id = _mintPositionToken();
        assertEq(valuableActionSBT.ownerOf(id), alice);
        vm.prank(manager);
        valuableActionSBT.closePositionToken(id, 1);
        assertGt(valuableActionSBT.getTokenData(id).endedAt, 0);
    }

    function testLowCallerGasEmitsFailureInsteadOfReverting() public {
        CountingAddOn a = new CountingAddOn();
        _register(address(a));

        vm.expectEmit(true, true, false, true, address(valuableActionSBT));
        emit AddOnFailed(address(a), 1, false);
        vm.prank(manager);
        // enough for the mint itself, not enough for a full add-on stipend
        (bool ok,) = address(valuableActionSBT).call{gas: 330_000}(
            abi.encodeCall(valuableActionSBT.mintPosition, (alice, bytes32("POSITION"), 10, bytes("")))
        );
        assertTrue(ok);
        assertEq(valuableActionSBT.ownerOf(1), alice);
        assertEq(a.noticeCount(), 0);
    }

    // S5
    function testAddOnCannotMutateSbt() public {
        ReentrantAddOn bad = new ReentrantAddOn(address(valuableActionSBT));
        _register(address(bad));

        vm.expectEmit(true, true, false, true, address(valuableActionSBT));
        emit AddOnFailed(address(bad), 1, false);
        uint256 id = _mintPositionToken();

        assertEq(id, 1);
        assertFalse(bad.lastAttemptSucceeded());
        assertEq(valuableActionSBT.nextTokenId(), 2);
        assertEq(valuableActionSBT.activePositions(bytes32("REENTER")), 0);
    }

    // S7: existing accounting unchanged with add-ons registered
    function testActivePositionsAccountingUnchangedWithAddOns() public {
        _register(address(new CountingAddOn()));
        _register(address(new RevertingAddOn()));
        uint256 id = _mintPositionToken();
        assertEq(valuableActionSBT.activePositions(bytes32("POSITION")), 1);
        vm.prank(manager);
        valuableActionSBT.closePositionToken(id, 1);
        assertEq(valuableActionSBT.activePositions(bytes32("POSITION")), 0);
        vm.prank(manager);
        valuableActionSBT.setEndedAt(id, 0);
        assertEq(valuableActionSBT.activePositions(bytes32("POSITION")), 1);
    }

    function testTokenIssuedEventShapeUnchanged() public {
        _register(address(new CountingAddOn()));
        vm.expectEmit(true, true, true, true, address(valuableActionSBT));
        emit TokenIssued(1, ValuableActionSBT.TokenKind.POSITION, COMMUNITY_ID, alice);
        _mintPositionToken();
    }
}

/// @dev Reads the SBT from inside a notice to prove state is final when the notice runs
contract StateReadingAddOn is CountingAddOn {
    ValuableActionSBT public immutable sbt;
    address public seenOwner;
    uint256 public seenTokenId;
    bytes32 public seenRoleType;

    constructor(ValuableActionSBT sbt_) {
        sbt = sbt_;
    }

    function onSbtIssued(
        uint256 tokenId,
        IValuableActionSBT.TokenData calldata,
        address,
        bytes calldata
    ) external override {
        seenTokenId = tokenId;
        seenOwner = sbt.ownerOf(tokenId);
        seenRoleType = sbt.getTokenData(tokenId).roleTypeId;
    }
}
