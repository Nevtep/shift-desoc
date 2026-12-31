// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {RouterFixture, MockERC20Dec} from "test/mocks/RouterFixture.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {Errors} from "contracts/libs/Errors.sol";

/// @notice SHI-342: what the router must refuse. Money paths live in the other RevenueRouter suites.
contract RevenueRouterGuardsTest is RouterFixture {
    address internal investor = makeAddr("investor");
    address internal worker = makeAddr("worker");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        _deployFixture(6);
    }

    function _invalid(string memory reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Errors.InvalidInput.selector, reason);
    }

    function _registeredPosition() internal returns (uint256 id) {
        id = sbt.mintPosition(worker, COMMUNITY_ID, 100);
        router.registerPosition(id);
    }

    /*//////////////////////////////////////////////////////////////
                                  CLAIMS
    //////////////////////////////////////////////////////////////*/

    function testStrangerCannotClaimAnInvestorsShare() public {
        (, uint256 tokenId) = _collectingCohort(1000, 15_000, investor, 1000e6);
        _route(100e6);

        vm.prank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        router.claimInvestment(tokenId, address(token), stranger);
        assertEq(token.balanceOf(stranger), 0);

        vm.prank(investor);
        router.claimInvestment(tokenId, address(token), investor);
        assertEq(token.balanceOf(investor), 10e6, "the investor still collects the whole share");
    }

    function testClaimInvestmentRejectsTokensWithoutAnInvestment() public {
        uint256 position = _registeredPosition();
        vm.prank(worker);
        vm.expectRevert(_invalid("Not investment token"));
        router.claimInvestment(position, address(token), worker);

        uint256 noCohort = sbt.mintInvestmentToken(investor, COMMUNITY_ID, 0);
        vm.prank(investor);
        vm.expectRevert(_invalid("Missing cohort"));
        router.claimInvestment(noCohort, address(token), investor);

        // Minted for a cohort, but the registry never recorded the investment
        uint256 unrecorded = sbt.mintInvestmentToken(investor, COMMUNITY_ID, _cohort(0, 1000, 15_000, 1000e6));
        vm.prank(investor);
        vm.expectRevert(_invalid("No investment weight"));
        router.claimInvestment(unrecorded, address(token), investor);
    }

    function testClaimPositionRejectsOtherTokensAndCommunities() public {
        (, uint256 investment) = _collectingCohort(1000, 15_000, investor, 1000e6);
        vm.prank(investor);
        vm.expectRevert(_invalid("Not position token"));
        router.claimPosition(investment, address(token), investor);

        uint256 foreign = sbt.mintPosition(worker, COMMUNITY_ID + 1, 100);
        vm.prank(worker);
        vm.expectRevert(_invalid("Community mismatch"));
        router.claimPosition(foreign, address(token), worker);
    }

    function testClaimsAndWithdrawalsNeverGoToTheZeroAddress() public {
        uint256 position = _registeredPosition();
        (, uint256 investment) = _collectingCohort(1000, 15_000, investor, 1000e6);
        _route(100e6);

        vm.prank(worker);
        vm.expectRevert(Errors.ZeroAddress.selector);
        router.claimPosition(position, address(token), address(0));
        vm.prank(investor);
        vm.expectRevert(Errors.ZeroAddress.selector);
        router.claimInvestment(investment, address(token), address(0));
        vm.prank(treasury);
        vm.expectRevert(Errors.ZeroAddress.selector);
        router.withdrawTreasury(address(token), 1, address(0));
    }

    function testClaimFailsWhenTheOwnerCannotBeRead() public {
        uint256 position = _registeredPosition();
        vm.mockCallRevert(address(sbt), abi.encodeWithSignature("ownerOf(uint256)", position), "no owner");
        vm.prank(worker);
        vm.expectRevert(_invalid("ownerOf failed"));
        router.claimPosition(position, address(token), worker);
    }

    function testClaimableIsZeroForTheWrongKindOfToken() public {
        uint256 position = _registeredPosition();
        (, uint256 investment) = _collectingCohort(1000, 15_000, investor, 1000e6);
        uint256 foreign = sbt.mintPosition(worker, COMMUNITY_ID + 1, 100);
        uint256 unrecorded = sbt.mintInvestmentToken(investor, COMMUNITY_ID, 1);
        params.setRevenuePolicy(COMMUNITY_ID, 10_000, 10_000);
        _route(100e6);

        assertEq(router.getClaimablePosition(position, address(token)), 90e6);
        assertEq(router.getClaimableInvestment(investment, address(token)), 10e6);
        assertEq(router.getClaimablePosition(investment, address(token)), 0);
        assertEq(router.getClaimablePosition(foreign, address(token)), 0);
        assertEq(router.getClaimableInvestment(position, address(token)), 0);
        assertEq(router.getClaimableInvestment(unrecorded, address(token)), 0);
    }

    /*//////////////////////////////////////////////////////////////
                             TREASURY AND ROUTING
    //////////////////////////////////////////////////////////////*/

    function testWithdrawTreasuryNeedsATreasuryAndAnAmount() public {
        vm.prank(treasury);
        vm.expectRevert(_invalid("Zero amount"));
        router.withdrawTreasury(address(token), 0, treasury);

        RevenueRouter unset = new RevenueRouter(
            address(am), address(params), address(cohorts), address(sbt), COMMUNITY_ID, address(token)
        );
        vm.expectRevert(Errors.ZeroAddress.selector);
        unset.withdrawTreasury(address(token), 1, treasury);
    }

    function testRouteRevenueRejectsUnsupportedTokens() public {
        MockERC20Dec other = new MockERC20Dec(18);
        vm.prank(distributor);
        vm.expectRevert(_invalid("Unsupported token"));
        router.routeRevenue(address(other), 1e18, 0);

        router.setSupportedToken(address(token), false);
        vm.prank(distributor);
        vm.expectRevert(_invalid("Unsupported token"));
        router.routeRevenue(address(token), 1e6, 0);
    }

    /*//////////////////////////////////////////////////////////////
                                 POSITIONS
    //////////////////////////////////////////////////////////////*/

    function testRegisterPositionRejectsInvalidTokens() public {
        uint256 investment = sbt.mintInvestmentToken(investor, COMMUNITY_ID, 1);
        vm.expectRevert(_invalid("Not position token"));
        router.registerPosition(investment);

        uint256 noPoints = sbt.mintPosition(worker, COMMUNITY_ID, 0);
        vm.expectRevert(_invalid("Zero points"));
        router.registerPosition(noPoints);

        uint256 foreign = sbt.mintPosition(worker, COMMUNITY_ID + 1, 100);
        vm.expectRevert(_invalid("Community mismatch"));
        router.registerPosition(foreign);
        assertEq(router.activePositionPoints(), 0);
    }

    function testAPositionIsRegisteredOnlyOnce() public {
        uint256 id = _registeredPosition();
        vm.expectRevert(_invalid("Already registered"));
        router.registerPosition(id);
        assertEq(router.activePositionPoints(), 100, "its points count once");
    }

    function testUnregisteredPositionsCannotBeSuspendedOrUnregistered() public {
        uint256 id = sbt.mintPosition(worker, COMMUNITY_ID, 100);
        vm.expectRevert(_invalid("Not registered"));
        router.suspendPosition(id);
        vm.expectRevert(_invalid("Not registered"));
        router.unregisterPosition(id);
    }

    function testSuspensionCannotBeRepeatedOrLiftedTwice() public {
        uint256 id = _registeredPosition();
        vm.expectRevert(_invalid("Not suspended"));
        router.resumePosition(id);

        router.suspendPosition(id);
        vm.expectRevert(_invalid("Already suspended"));
        router.suspendPosition(id);

        router.resumePosition(id);
        vm.expectRevert(_invalid("Not suspended"));
        router.resumePosition(id);
    }

    /*//////////////////////////////////////////////////////////////
                               CONFIGURATION
    //////////////////////////////////////////////////////////////*/

    function testSettersRejectTheZeroAddress() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        router.setCommunityTreasury(address(0));
        vm.expectRevert(Errors.ZeroAddress.selector);
        router.setSupportedToken(address(0), true);
        vm.expectRevert(Errors.ZeroAddress.selector);
        router.setParamController(address(0));
    }

    function testListedTokensAreBounded() public {
        uint256 max = router.MAX_LISTED_TOKENS();
        // The fixture lists one
        for (uint160 i = 1; i < max; i++) {
            router.setSupportedToken(address(0x1000 + i), true);
        }
        vm.expectRevert(_invalid("Too many tokens"));
        router.setSupportedToken(address(0x2000), true);

        // A token already listed can still be turned off and on
        router.setSupportedToken(address(token), false);
        router.setSupportedToken(address(token), true);
        assertTrue(router.supportedTokens(address(token)));
    }

    function testConstructorRejectsMissingDependencies() public {
        for (uint256 missing = 0; missing < 5; missing++) {
            address[5] memory a = [address(am), address(params), address(cohorts), address(sbt), address(token)];
            a[missing] = address(0);
            vm.expectRevert(Errors.ZeroAddress.selector);
            new RevenueRouter(a[0], a[1], a[2], a[3], COMMUNITY_ID, a[4]);
        }
        vm.expectRevert(_invalid("Invalid community"));
        new RevenueRouter(address(am), address(params), address(cohorts), address(sbt), 0, address(token));
    }
}
