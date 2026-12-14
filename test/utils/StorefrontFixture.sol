// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {ParamControllerMock, CohortRegistryMock, ValuableActionSBTMock} from "test/MarketplaceRevenueRouter.t.sol";

/// @dev Test helper: wires a RevenueRouter (100% treasury policy) to a Marketplace so purchases can route.
///      Must run as the AccessManager admin (the test contract in these suites).
abstract contract StorefrontFixture is Test {
    address internal constant SAFE_TREASURY = address(0x5AFE5AFE);

    function _wireRouter(AccessManager am, Marketplace m, address token, uint256 communityId)
        internal
        returns (RevenueRouter router)
    {
        ParamControllerMock params = new ParamControllerMock();
        router = new RevenueRouter(
            address(am), address(params), address(new CohortRegistryMock()), address(new ValuableActionSBTMock()), communityId
        );
        bytes4[] memory adminSel = new bytes4[](2);
        adminSel[0] = router.setCommunityTreasury.selector;
        adminSel[1] = router.setSupportedToken.selector;
        am.setTargetFunctionRole(address(router), adminSel, am.ADMIN_ROLE());
        bytes4[] memory distSel = new bytes4[](2);
        distSel[0] = bytes4(keccak256("routeRevenue(address,uint256)"));
        distSel[1] = bytes4(keccak256("routeRevenue(address,uint256,uint256)"));
        am.setTargetFunctionRole(address(router), distSel, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, address(m), 0);
        router.setCommunityTreasury(SAFE_TREASURY);
        router.setSupportedToken(token, true);
        params.setRevenuePolicy(communityId, 10_000, 0, 1, 0);
        m.setRevenueRouter(address(router));
        m.setCommunityToken(token);
    }

    /// @dev Plug a zero-cost mock arbitrator (disputes need one since SHI-295)
    function _wireArbitrator(CommerceDisputes d) internal returns (MockArbitrator a) {
        a = new MockArbitrator();
        d.setArbitrator(address(a), "");
    }

    /// @dev Arbitrator gives `ruling` on a local dispute
    function _rule(CommerceDisputes d, MockArbitrator a, uint256 disputeId, uint256 ruling) internal {
        a.giveRuling(d.getDispute(disputeId).arbitratorDisputeId, ruling);
    }
}
