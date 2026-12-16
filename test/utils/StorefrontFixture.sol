// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {IValuableActionSBT} from "contracts/core/interfaces/IValuableActionSBT.sol";
import {ParamControllerMock, CohortRegistryMock, ValuableActionSBTMock} from "test/MarketplaceRevenueRouter.t.sol";

/// @dev ParamController stand-in for the Marketplace (delivery period)
contract StoreParamsMock {
    mapping(uint256 => mapping(bytes32 => uint256)) private values;

    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256) {
        return values[communityId][key];
    }

    function setUint256(uint256 communityId, bytes32 key, uint256 value) external {
        values[communityId][key] = value;
    }
}

/// @dev Position SBT stand-in: token id `uint160(holder)` is that holder's open delivery position
contract StorePositionsMock {
    uint256 private immutable communityId;
    bytes32 private immutable roleTypeId;

    constructor(uint256 _communityId, bytes32 _roleTypeId) {
        communityId = _communityId;
        roleTypeId = _roleTypeId;
    }

    function ownerOf(uint256 tokenId) external pure returns (address) {
        return address(uint160(tokenId));
    }

    function getTokenData(uint256) external view returns (IValuableActionSBT.TokenData memory data) {
        data.kind = IValuableActionSBT.TokenKind.POSITION;
        data.communityId = communityId;
        data.roleTypeId = roleTypeId;
    }
}

/// @dev Test helper: wires a RevenueRouter (100% treasury policy) to a Marketplace so purchases can route.
///      Must run as the AccessManager admin (the test contract in these suites).
abstract contract StorefrontFixture is Test {
    address internal constant SAFE_TREASURY = address(0x5AFE5AFE);
    bytes32 internal constant FIXTURE_DELIVERY_ROLE = bytes32("role:fixture-delivery");

    function _newStore(address am, address disputes_, uint256 communityId_, address token)
        internal
        returns (Marketplace)
    {
        return _newStore(am, disputes_, address(0), communityId_, token);
    }

    function _newStore(address am, address disputes_, address router_, uint256 communityId_, address token)
        internal
        returns (Marketplace)
    {
        return new Marketplace(
            am,
            disputes_,
            router_,
            communityId_,
            token,
            address(new StorePositionsMock(communityId_, FIXTURE_DELIVERY_ROLE)),
            address(new StoreParamsMock())
        );
    }

    /// @dev The delivery position token of `who` in a store built by `_newStore`
    function _courier(address who) internal pure returns (uint256) {
        return uint160(who);
    }

    function _offerParams(Marketplace.StockType stockType, address provider, uint256 productId, uint256 price, uint256 tag)
        internal
        pure
        returns (Marketplace.OfferParams memory)
    {
        return Marketplace.OfferParams(stockType, provider, productId, price, 0, tag, FIXTURE_DELIVERY_ROLE, "ipfs://o");
    }

    /// @dev Unlimited (service) offer, created by the caller as AccessManager authority
    function _list(Marketplace m, uint256 price, uint256 tag) internal returns (uint256) {
        return m.createOffer(_offerParams(Marketplace.StockType.UNLIMITED, address(0), 0, price, tag), 0);
    }

    function _listProvider(Marketplace m, address provider, uint256 productId, uint256 price)
        internal
        returns (uint256)
    {
        m.setStockProvider(provider, true);
        return m.createOffer(_offerParams(Marketplace.StockType.PROVIDER, provider, productId, price, 0), 0);
    }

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
