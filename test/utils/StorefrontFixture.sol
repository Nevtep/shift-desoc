// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {InvestorApproval} from "contracts/modules/InvestorApproval.sol";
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
    StoreCatalog internal catalog;
    /// @dev Disputes module of the last store built by `_newStore`
    address internal _disputes;

    function _disputesOfStore() internal view returns (CommerceDisputes) {
        return CommerceDisputes(payable(_disputes));
    }

    function _newStore(address am, address disputes_, uint256 communityId_, address token)
        internal
        returns (Marketplace)
    {
        return _newStore(am, disputes_, address(0), communityId_, token);
    }

    /// @dev The test contract must be the AccessManager admin: it binds the new Marketplace to its catalog
    function _newStore(address am, address disputes_, address router_, uint256 communityId_, address token)
        internal
        returns (Marketplace m)
    {
        address positions = address(new StorePositionsMock(communityId_, FIXTURE_DELIVERY_ROLE));
        catalog = new StoreCatalog(am, communityId_, address(new SBTPermissions(am, communityId_, positions)));
        m = new Marketplace(am, router_, communityId_, token, address(new StoreParamsMock()), address(catalog));
        _disputes = disputes_;
        _grantCheckout(AccessManager(am), catalog, address(m));
        if (disputes_ != address(0)) _grantDisputeCallbacks(AccessManager(am), m, disputes_);
    }

    /// @dev `disputes_` holds claimed orders and closes them. The test contract is the AccessManager admin
    function _grantDisputeCallbacks(AccessManager am, Marketplace m, address disputes_) internal {
        bytes4[] memory hold = new bytes4[](1);
        hold[0] = m.holdOrder.selector;
        am.setTargetFunctionRole(address(m), hold, Roles.COMMERCE_DISPUTES_HOLDER_ROLE);
        am.grantRole(Roles.COMMERCE_DISPUTES_HOLDER_ROLE, disputes_, 0);
        bytes4[] memory resolve = new bytes4[](1);
        resolve[0] = m.onDisputeResolved.selector;
        am.setTargetFunctionRole(address(m), resolve, Roles.COMMERCE_DISPUTES_RESOLVER_ROLE);
        am.grantRole(Roles.COMMERCE_DISPUTES_RESOLVER_ROLE, disputes_, 0);
    }

    /// @dev The delivery position token of `who` in a store built by `_newStore`
    function _courier(address who) internal pure returns (uint256) {
        return uint160(who);
    }

    function _offerParams(
        IStoreCatalog.StockType stockType,
        address provider,
        uint256 productId,
        uint256 price,
        uint256 projectId
    ) internal pure returns (IStoreCatalog.OfferParams memory) {
        return IStoreCatalog.OfferParams(
            stockType, provider, productId, price, 0, projectId, address(0), FIXTURE_DELIVERY_ROLE, "ipfs://o"
        );
    }

    /// @dev Unlimited (service) offer in the investment currency, created by the caller as AccessManager authority
    function _list(uint256 price, uint256 projectId) internal returns (uint256) {
        return catalog.createOffer(_offerParams(IStoreCatalog.StockType.UNLIMITED, address(0), 0, price, projectId), 0);
    }

    function _listProvider(address provider, uint256 productId, uint256 price)
        internal
        returns (uint256)
    {
        catalog.setStockProvider(provider, true);
        return catalog.createOffer(_offerParams(IStoreCatalog.StockType.PROVIDER, provider, productId, price, 0), 0);
    }

    /// @dev Grants `checkout` the role that takes and restores units. The test contract is the AccessManager admin
    function _grantCheckout(AccessManager am, StoreCatalog store_, address checkout) internal {
        bytes4[] memory units = new bytes4[](2);
        units[0] = store_.takeUnit.selector;
        units[1] = store_.restoreUnit.selector;
        am.setTargetFunctionRole(address(store_), units, Roles.STORE_CHECKOUT_CALLER_ROLE);
        am.grantRole(Roles.STORE_CHECKOUT_CALLER_ROLE, checkout, 0);
    }

    function _wireRouter(AccessManager am, Marketplace m, address token, uint256 communityId)
        internal
        returns (RevenueRouter router)
    {
        ParamControllerMock params = new ParamControllerMock();
        router = new RevenueRouter(
            address(am),
            address(params),
            address(new CohortRegistryMock()),
            address(new ValuableActionSBTMock()),
            communityId,
            token
        );
        bytes4[] memory adminSel = new bytes4[](2);
        adminSel[0] = router.setCommunityTreasury.selector;
        adminSel[1] = router.setSupportedToken.selector;
        am.setTargetFunctionRole(address(router), adminSel, am.ADMIN_ROLE());
        bytes4[] memory distSel = new bytes4[](1);
        distSel[0] = router.routeRevenue.selector;
        am.setTargetFunctionRole(address(router), distSel, Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, address(m), 0);
        router.setCommunityTreasury(SAFE_TREASURY);
        router.setSupportedToken(token, true);
        params.setRevenuePolicy(communityId, 5000, 0); // no cohorts, no work share: all to the treasury
        m.setRevenueRouter(address(router));
    }

    /// @dev Give the store an investor approval contract over an empty cohort registry: nobody is owed, so
    ///      governance alone may replace the router. The test contract is the AccessManager admin
    function _wireEmptyApproval(AccessManager am, Marketplace m, uint256 communityId) internal returns (InvestorApproval a) {
        a = new InvestorApproval(address(am), address(new CohortRegistry(address(am), communityId)));
        m.setInvestorApproval(address(a));
    }

    /// @dev Plug a zero-cost mock arbitrator (disputes need one since SHI-295)
    function _wireArbitrator(CommerceDisputes d) internal returns (MockArbitrator a) {
        a = new MockArbitrator();
        d.setArbitrator(address(a), "");
    }

    /// @dev The buyer claims the whole order and the caller, as AccessManager authority, sends it to the jury
    function _toJury(Marketplace m, address buyer_, uint256 orderId) internal {
        CommerceDisputes d = _disputesOfStore();
        uint256 amount = m.getOrder(orderId).amount;
        vm.prank(buyer_);
        d.claimOrder(orderId, amount, "ipfs://e");
        d.sendClaimToJury(orderId, "ipfs://c", 0);
    }

    /// @dev Local id of the dispute of a claimed order
    function _disputeOf(Marketplace, uint256 orderId) internal view returns (uint256) {
        return _disputesOfStore().getClaim(orderId).disputeId;
    }

    /// @dev A CommerceDisputes wired to `am`; its own permissions, no SBT answers its claims
    function _newDisputes(address am, uint256 communityId_) internal returns (CommerceDisputes) {
        address positions = address(new StorePositionsMock(communityId_, FIXTURE_DELIVERY_ROLE));
        return new CommerceDisputes(
            am, communityId_, address(new SBTPermissions(am, communityId_, positions)), address(new StoreParamsMock())
        );
    }

    /// @dev Arbitrator gives `ruling` on a local dispute
    function _rule(CommerceDisputes d, MockArbitrator a, uint256 disputeId, uint256 ruling) internal {
        a.giveRuling(d.getDispute(disputeId).arbitratorDisputeId, ruling);
    }
}
