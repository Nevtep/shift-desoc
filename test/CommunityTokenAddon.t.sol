// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {VmSafe} from "forge-std/Vm.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {IERC721Receiver} from "@openzeppelin/contracts/token/ERC721/IERC721Receiver.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {CommunityTokenAddon} from "contracts/addons/CommunityTokenAddon.sol";
import {ShiftTimelockController} from "contracts/core/ShiftTimelockController.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Types} from "contracts/libs/Types.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {IShiftAddon} from "contracts/modules/interfaces/IShiftAddon.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {CohortStack} from "test/mocks/CohortStack.sol";
import {WorkOffersStack} from "test/mocks/WorkOffersStack.sol";
import {StorefrontFixture} from "test/utils/StorefrontFixture.sol";

/// @dev A member that is a contract and asks for its payment before the SBT data is stored
contract EagerHolder is IERC721Receiver {
    CommunityTokenAddon private immutable token;
    bytes public reason;

    constructor(CommunityTokenAddon _token) {
        token = _token;
    }

    function onERC721Received(address, address, uint256 tokenId, bytes calldata) external returns (bytes4) {
        try token.payMissed(tokenId) {} catch (bytes memory why) {
            reason = why;
        }
        return this.onERC721Received.selector;
    }
}

/// @notice SHI-330: the token over the real SBT and AccessManager. The test contract is the community authority
contract CommunityTokenAddonTest is Test {
    uint256 private constant ACTION = 7;
    uint208 private constant AMOUNT = 25e18;

    AccessManager private am;
    ValuableActionSBT private sbt;
    CommunityTokenAddon private token;
    address private alice = makeAddr("alice");
    address private bob = makeAddr("bob");

    event AmountSet(uint256 indexed actionTypeId, uint256 amount, uint256 fromTokenId);
    event WorkPaid(uint256 indexed tokenId, address indexed holder, uint256 indexed actionTypeId, uint256 amount);
    event AddonCallFailed(address indexed addon, uint256 indexed tokenId, bytes4 notice);

    function setUp() public {
        am = new AccessManager(address(this));
        sbt = new ValuableActionSBT(address(am), 1);
        token = new CommunityTokenAddon(sbt, "Harvest", "HRV");
    }

    function _install() private {
        sbt.addAddon(address(token));
    }

    function _installWithAmount() private {
        _install();
        token.setAmount(ACTION, AMOUNT);
    }

    function _issue(address to, uint256 actionTypeId) private returns (uint256) {
        return sbt.mintEngagement(to, Types.EngagementSubtype.WORK, bytes32(actionTypeId), "");
    }

    /// @dev The SBT is issued and the add-on does not process the notice
    function _issueWithFailedNotice(address to) private returns (uint256 tokenId) {
        bytes memory notice = abi.encodeWithSelector(IShiftAddon.onTokenIssued.selector);
        vm.mockCallRevert(address(token), notice, "down");
        vm.expectEmit(address(sbt));
        emit AddonCallFailed(address(token), sbt.nextTokenId(), IShiftAddon.onTokenIssued.selector);
        tokenId = _issue(to, ACTION);
        vm.clearMockedCalls();
    }

    function _throughTimelock(ShiftTimelockController timelock, address target, bytes memory data) private {
        timelock.schedule(target, 0, data, bytes32(0), bytes32(0), 1 days);
        vm.warp(vm.getBlockTimestamp() + 1 days);
        timelock.execute(target, 0, data, bytes32(0), bytes32(0));
    }

    function _nothingToPay(uint256 tokenId) private {
        vm.expectRevert(abi.encodeWithSelector(CommunityTokenAddon.NothingToPay.selector, tokenId));
        token.payMissed(tokenId);
    }

    // ============ S1: issue ============

    function testAWorkSBTPaysItsHolderInTheSameTransaction() public {
        _installWithAmount();
        vm.expectEmit(address(token));
        emit WorkPaid(1, alice, ACTION, AMOUNT);
        uint256 tokenId = _issue(alice, ACTION);
        assertEq(token.balanceOf(alice), AMOUNT);
        assertEq(token.totalSupply(), AMOUNT);
        assertTrue(token.paid(tokenId));
    }

    function testAnActionWithoutAmountPaysNothingAndIsNotAFailure() public {
        _installWithAmount();
        vm.recordLogs();
        uint256 tokenId = _issue(alice, ACTION + 1);
        VmSafe.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            assertTrue(logs[i].topics[0] != AddonCallFailed.selector);
        }
        assertEq(token.totalSupply(), 0);
        assertFalse(token.paid(tokenId));
        _nothingToPay(tokenId);
    }

    // ============ S2: only that ============

    /// @dev Every other kind uses the id of a paid action: a course id lives in the same field as an action type
    function testOtherKindsPayNothingEvenWithTheIdOfAPaidAction() public {
        _installWithAmount();
        bytes32 id = bytes32(ACTION);
        uint256 first = sbt.mintEngagement(alice, Types.EngagementSubtype.CREDENTIAL, id, "");
        sbt.mintEngagement(alice, Types.EngagementSubtype.ROLE, id, "");
        sbt.mintPosition(alice, id, 5, "");
        sbt.mintRoleFromPosition(alice, id, 5, 1, 2, 1, "");
        uint256 last = sbt.mintInvestment(alice, ACTION, 5, "");
        assertEq(last - first, 4);
        for (uint256 tokenId = first; tokenId <= last; ++tokenId) {
            assertFalse(token.paid(tokenId));
            _nothingToPay(tokenId);
        }
        assertEq(token.totalSupply(), 0);
    }

    function testOnlyTheSBTContractSendsNotices() public {
        _installWithAmount();
        uint256 tokenId = _issueWithFailedNotice(alice);
        vm.expectRevert(CommunityTokenAddon.OnlySBT.selector); // not even the authority of the community
        token.onTokenIssued(tokenId, address(this));

        ValuableActionSBT other = new ValuableActionSBT(address(am), 2);
        other.addAddon(address(token));
        vm.expectEmit(address(other));
        emit AddonCallFailed(address(token), 1, IShiftAddon.onTokenIssued.selector);
        other.mintEngagement(bob, Types.EngagementSubtype.WORK, bytes32(ACTION), "");
        assertEq(token.totalSupply(), 0);
    }

    function testStartsWithNoSupplyAndHasNoMintFunction() public {
        assertEq(token.totalSupply(), 0);
        string[4] memory mints =
            ["mint(address,uint256)", "mint(uint256)", "ownerMint(address,uint256)", "issue(address,uint256)"];
        for (uint256 i; i < mints.length; ++i) {
            (bool ok,) = address(token).call(abi.encodeWithSignature(mints[i], address(this), 1));
            assertFalse(ok);
        }
    }

    // ============ S3: amounts ============

    function testOnlyTheAuthorityOfTheCommunitySetsAmounts() public {
        _install();
        assertEq(token.authority(), sbt.authority());
        vm.prank(alice);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, alice));
        token.setAmount(ACTION, AMOUNT);

        vm.expectEmit(address(token));
        emit AmountSet(ACTION, AMOUNT, 1);
        token.setAmount(ACTION, AMOUNT);
        assertEq(token.amountOf(ACTION), AMOUNT);
    }

    /// @dev The handoff of a community: the Timelock gets the admin role of the AccessManager and the admin leaves it
    function testAfterTheHandoffOnlyTheTimelockInstallsAndSetsAmounts() public {
        address[] memory self = new address[](1);
        self[0] = address(this);
        ShiftTimelockController timelock = new ShiftTimelockController(1 days, self, self, address(0));
        am.grantRole(am.ADMIN_ROLE(), address(timelock), 0);
        am.renounceRole(am.ADMIN_ROLE(), address(this));

        bytes memory denied = abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, address(this));
        vm.expectRevert(denied);
        sbt.addAddon(address(token));
        vm.expectRevert(denied);
        token.setAmount(ACTION, AMOUNT);

        _throughTimelock(timelock, address(sbt), abi.encodeCall(sbt.addAddon, (address(token))));
        _throughTimelock(timelock, address(token), abi.encodeCall(token.setAmount, (ACTION, AMOUNT)));
        assertTrue(token.isInstalled());
        assertEq(token.amountOf(ACTION), AMOUNT);
    }

    function testAChangeAppliesToLaterSBTsOnly() public {
        _installWithAmount();
        _issue(alice, ACTION);
        token.setAmount(ACTION, 3 * AMOUNT);
        assertEq(token.balanceOf(alice), AMOUNT);
        _issue(bob, ACTION);
        assertEq(token.balanceOf(bob), 3 * AMOUNT);
        token.setAmount(ACTION, 0);
        _issue(bob, ACTION);
        assertEq(token.balanceOf(bob), 3 * AMOUNT);
    }

    function testZeroIsNotAnActionType() public {
        _install();
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid actionTypeId"));
        token.setAmount(0, AMOUNT);
    }

    function testTheLargestAmountNeverMakesAnIssuanceOrItsPaymentFail() public {
        _install();
        token.setAmount(ACTION, type(uint208).max);
        for (uint256 i; i < 50; ++i) {
            uint256 tokenId = _issue(alice, ACTION);
            assertTrue(token.paid(tokenId));
        }
        assertEq(token.balanceOf(alice), 50 * uint256(type(uint208).max));
    }

    // ============ S4: token ============

    function testIsATransferableTokenWithTheNameOfItsDeploy() public {
        assertEq(token.name(), "Harvest");
        assertEq(token.symbol(), "HRV");
        assertEq(token.decimals(), 18);
        _installWithAmount();
        _issue(alice, ACTION);
        vm.prank(alice);
        token.transfer(bob, 10e18);
        assertEq(token.balanceOf(bob), 10e18);
        vm.prank(bob);
        token.approve(alice, 4e18);
        vm.prank(alice);
        token.transferFrom(bob, alice, 4e18);
        assertEq(token.balanceOf(alice), AMOUNT - 6e18);
        assertEq(token.totalSupply(), AMOUNT);
    }

    function testDeclaresTheAddonInterface() public view {
        assertTrue(token.supportsInterface(type(IShiftAddon).interfaceId));
        assertTrue(token.supportsInterface(type(IERC165).interfaceId));
        assertFalse(token.supportsInterface(0xffffffff));
    }

    // ============ S5: missed notice ============

    function testAMissedNoticeIsPaidOnceToTheHolderByAnyone() public {
        _installWithAmount();
        uint256 tokenId = _issueWithFailedNotice(alice);
        assertEq(token.balanceOf(alice), 0);

        vm.expectEmit(address(token));
        emit WorkPaid(tokenId, alice, ACTION, AMOUNT);
        vm.prank(bob);
        token.payMissed(tokenId);
        assertEq(token.balanceOf(alice), AMOUNT);
        assertEq(token.balanceOf(bob), 0);
        _nothingToPay(tokenId);
        assertEq(token.totalSupply(), AMOUNT);
    }

    function testAnSBTPaidOnTimeIsNotPaidAgain() public {
        _installWithAmount();
        uint256 tokenId = _issue(alice, ACTION);
        _nothingToPay(tokenId);
        assertEq(token.totalSupply(), AMOUNT);
    }

    /// @dev Everything in one block: a date could not tell which came first
    function testALatePaymentUsesTheAmountOfItsIssuance() public {
        _installWithAmount();
        uint256 before = _issueWithFailedNotice(alice);
        token.setAmount(ACTION, 9 * AMOUNT);
        uint256 afterChange = _issueWithFailedNotice(bob);
        token.setAmount(ACTION, 0);
        token.payMissed(before);
        token.payMissed(afterChange);
        assertEq(token.balanceOf(alice), AMOUNT);
        assertEq(token.balanceOf(bob), 9 * AMOUNT);
    }

    function testSBTsIssuedBeforeTheInstallationAreNeverPaid() public {
        uint256 early = _issue(alice, ACTION);
        vm.expectRevert(CommunityTokenAddon.NotInstalled.selector);
        token.setAmount(ACTION, AMOUNT);
        _installWithAmount();
        _nothingToPay(early);
        // Nor one issued after it but before the action had an amount
        uint256 noAmount = _issue(alice, ACTION + 1);
        token.setAmount(ACTION + 1, AMOUNT);
        _nothingToPay(noAmount);
        assertEq(token.totalSupply(), 0);
    }

    function testAnUnknownSBTIsNotPaid() public {
        _installWithAmount();
        vm.expectRevert();
        token.payMissed(99);
    }

    function testAHolderCannotAskForThePaymentDuringTheIssuance() public {
        _installWithAmount();
        EagerHolder holder = new EagerHolder(token);
        _issue(address(holder), ACTION);
        assertEq(holder.reason(), abi.encodeWithSelector(CommunityTokenAddon.NothingToPay.selector, 1));
        assertEq(token.balanceOf(address(holder)), AMOUNT);
        _nothingToPay(1);
    }

    // ============ S6, S7: no burn, removal ============

    function testTheEndOfAnSBTChangesNothing() public {
        _installWithAmount();
        uint256 tokenId = _issue(alice, ACTION);
        vm.recordLogs();
        sbt.setEndedAt(tokenId, 1);
        assertEq(vm.getRecordedLogs().length, 0, "the notice was processed");
        assertEq(token.balanceOf(alice), AMOUNT);
    }

    function testRemovingStopsTheIssueAndKeepsWhatWasIssued() public {
        _installWithAmount();
        _issue(alice, ACTION);
        uint256 missed = _issueWithFailedNotice(alice);
        sbt.removeAddon(address(token));
        assertFalse(token.isInstalled());
        _issue(alice, ACTION);
        assertEq(token.totalSupply(), AMOUNT);
        vm.expectRevert(CommunityTokenAddon.NotInstalled.selector);
        token.payMissed(missed);
        vm.prank(alice);
        token.transfer(bob, AMOUNT);
        assertEq(token.balanceOf(bob), AMOUNT);

        sbt.addAddon(address(token));
        token.payMissed(missed);
        assertEq(token.balanceOf(alice), AMOUNT);
    }

    /// @dev With the amounts at zero while removed, which is always allowed, nothing of that time is paid after coming back
    function testAmountsAtZeroKeepTheTimeWithoutTheAddonUnpaid() public {
        _installWithAmount();
        sbt.removeAddon(address(token));
        token.setAmount(ACTION, 0);
        uint256 gap = _issue(alice, ACTION);
        sbt.addAddon(address(token));
        token.setAmount(ACTION, AMOUNT);
        _nothingToPay(gap);
        _issue(alice, ACTION);
        assertEq(token.totalSupply(), AMOUNT);
    }

    /// @dev The documented limit: the SBT contract does not tell an add-on that it was removed
    function testLimitAnAmountLeftSetAlsoCoversTheTimeWithoutTheAddon() public {
        _installWithAmount();
        sbt.removeAddon(address(token));
        uint256 gap = _issue(alice, ACTION);
        sbt.addAddon(address(token));
        token.payMissed(gap);
        assertEq(token.balanceOf(alice), AMOUNT);
    }

    // ============ S8: gas ============

    function _noticeGas(address to) private returns (uint256 used) {
        uint256 tokenId = _issueWithFailedNotice(to);
        vm.cool(address(token));
        vm.cool(address(sbt));
        vm.prank(address(sbt));
        uint256 left = gasleft();
        token.onTokenIssued(tokenId, to);
        used = left - gasleft();
        assertTrue(token.paid(tokenId));
    }

    /// @dev Cold storage, as in the first use of both contracts in a transaction
    function testANoticeUsesLessThanHalfOfItsGas() public {
        if (vm.isContext(VmSafe.ForgeContext.Coverage)) vm.skip(true); // compiled without the optimizer
        _installWithAmount();
        uint256 first = _noticeGas(alice);
        uint256 next = _noticeGas(alice);
        for (uint208 i = 1; i <= 1000; ++i) {
            _issue(bob, ACTION + 1);
            token.setAmount(ACTION, i);
        }
        uint256 afterManyChanges = _noticeGas(bob);
        emit log_named_uint("first payment of the token", first);
        emit log_named_uint("holder with balance", next);
        emit log_named_uint("new holder after 1000 changes", afterManyChanges);
        assertLt(first, sbt.ADDON_GAS() / 2);
        assertLt(next, first);
        assertLt(afterManyChanges, sbt.ADDON_GAS() * 3 / 4);
    }
}

/// @notice SHI-330 S1, S2: real engagements, jury, registry and credentials
contract CommunityTokenApprovalTest is WorkOffersStack {
    uint208 private constant REWARD = 25e18;
    CommunityTokenAddon private token;

    function setUp() public {
        _deploy();
        token = new CommunityTokenAddon(sbt, "Harvest", "HRV");
        sbt.addAddon(address(token));
        token.setAmount(actionId, REWARD);
    }

    function testTheLastVoteOfTheJuryPaysTheMember() public {
        uint256 engagementId = _submit(worker);
        _draw(engagementId);
        address[] memory jurors = engagements.getEngagementJurors(engagementId);
        vm.prank(jurors[0]);
        engagements.verify(engagementId, true);
        assertEq(token.balanceOf(worker), 0);
        vm.prank(jurors[1]);
        engagements.verify(engagementId, true);
        uint256 tokenId = engagements.engagementSbtId(engagementId);
        assertEq(sbt.ownerOf(tokenId), worker);
        assertEq(token.balanceOf(worker), REWARD);
        assertTrue(token.paid(tokenId));
    }

    function testARejectedEngagementPaysNothing() public {
        _judge(_submit(worker), false);
        assertEq(token.totalSupply(), 0);
    }

    function testAnAbsurdAmountDoesNotStopAnApproval() public {
        token.setAmount(actionId, type(uint208).max);
        _judge(_submit(worker), true);
        _judge(_submit(worker2), true);
        assertEq(token.balanceOf(worker), type(uint208).max);
        assertEq(token.balanceOf(worker2), type(uint208).max);
    }

    /// @dev A course whose id is the number of a paid action
    function testACredentialPaysNothing() public {
        credentials.defineCourse(bytes32(actionId), address(this), true);
        credentials.grantCredential(bytes32(actionId), worker);
        assertEq(token.totalSupply(), 0);
    }
}

/// @notice SHI-330 S9: the token as a store currency, over the real router, cohorts, rounds and investor approval
contract CommunityTokenStoreTest is CohortStack, StorefrontFixture {
    uint256 private constant ACTION = 7;

    Marketplace private store;
    CommunityTokenAddon private token;
    address private buyer = makeAddr("buyer");
    address private courier = makeAddr("courier");
    address private member = makeAddr("member");
    uint256 private round;
    uint256 private investment;
    uint256 private position;

    function setUp() public {
        _deployStack();
        store = _newStore(address(am), address(0), COMMUNITY_ID, address(usdc));
        store.setRevenueRouter(address(router));
        store.setInvestorApproval(address(approval));
        am.grantRole(Roles.INVESTOR_APPROVAL_OBJECTION_ROLE, address(store), 0);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, address(store), 0);
        catalog.setCommunityActive(true);

        token = new CommunityTokenAddon(sbt, "Harvest", "HRV");
        sbt.addAddon(address(token));
        token.setAmount(ACTION, 500e18);
        sbt.mintEngagement(buyer, Types.EngagementSubtype.WORK, bytes32(ACTION), "");
        router.setSupportedToken(address(token), true);
        usdc.mint(buyer, 1000e6);
        vm.startPrank(buyer);
        token.approve(address(store), type(uint256).max);
        usdc.approve(address(store), type(uint256).max);
        vm.stopPrank();
    }

    function _sell(address currency, uint256 price) private {
        IStoreCatalog.OfferParams memory offer;
        offer.stockType = IStoreCatalog.StockType.UNLIMITED;
        offer.basePrice = price;
        offer.currency = currency;
        offer.deliveryRole = FIXTURE_DELIVERY_ROLE;
        offer.metadataURI = "ipfs://o";
        uint256 offerId = catalog.createOffer(offer, 0);
        vm.prank(buyer);
        uint256 orderId = store.purchase(offerId, "", price);
        vm.prank(courier);
        store.markOrderDelivered(orderId, _courier(courier));
        vm.warp(vm.getBlockTimestamp() + 3 days + 1);
        store.settleOrder(orderId);
    }

    /// @dev An investor owed by a round, a member with a position, and the token accepted by the store
    function _openWithInvestors() private {
        round = _round(0, 1000, 1000e6, 100e6, _one()); // investors get 10% of the sales in USDC
        investment = _invest(investor, round, 1000e6);
        manager.closeRound(round);
        position = sbt.mintPosition(member, bytes32("role:work"), 1, "");
        router.registerPosition(position);
        assertEq(token.totalSupply(), 500e18, "investments and positions issue no tokens");

        store.proposeCurrency(address(token));
        assertFalse(store.acceptedCurrency(address(token)), "the objection window of the investors comes first");
        vm.warp(vm.getBlockTimestamp() + 7 days + 1);
        store.acceptCurrency(address(token));
    }

    /// @dev Half to work and half to the treasury, with 18 decimals and nothing lost
    function testASaleInTheTokenPaysPositionsAndTreasury() public {
        _openWithInvestors();
        _sell(address(token), 100e18);
        assertEq(token.balanceOf(buyer), 400e18);
        assertEq(token.balanceOf(address(store)), 0);

        vm.prank(member);
        router.claimPosition(position, address(token), member);
        assertEq(token.balanceOf(member), 50e18);
        assertEq(router.treasuryAccrual(address(token)), 50e18);
        vm.prank(safe);
        router.withdrawTreasury(address(token), 50e18, safe);
        assertEq(token.balanceOf(safe), 50e18);
        assertEq(token.balanceOf(address(router)), 0);
        assertEq(token.totalSupply(), 500e18);
    }

    function testInvestorsKeepTheirShareOfTheSalesInUSDCOnly() public {
        _openWithInvestors();
        _sell(address(token), 100e18);
        assertEq(cohortRegistry.getCohort(round).recovered, 0);
        assertEq(router.getClaimableInvestment(investment, address(token)), 0);

        _sell(address(0), 100e6);
        assertEq(cohortRegistry.getCohort(round).recovered, 10e6);
        vm.prank(investor);
        router.claimInvestment(investment, address(usdc), investor);
        assertEq(usdc.balanceOf(investor), 10e6);
    }
}
