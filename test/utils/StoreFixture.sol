// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ERC20Mock} from "@openzeppelin/contracts/mocks/token/ERC20Mock.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {StorefrontFixture, StoreParamsMock} from "test/utils/StorefrontFixture.sol";

/// @dev A wired community store: the test contract is the AccessManager admin (admin-managed mode)
abstract contract StoreFixture is StorefrontFixture {
    uint256 internal constant COMMUNITY_ID = 1;
    uint256 internal constant PRICE = 100e6;
    bytes32 internal constant MANAGER_ROLE = bytes32("role:store");
    bytes32 internal constant DELIVERY_ROLE = bytes32("role:courier");

    AccessManager internal am;
    ERC20Mock internal usdc;
    ValuableActionSBT internal sbt;
    StoreParamsMock internal params;
    CommerceDisputes internal disputes;
    MockArbitrator internal arbitrator;
    Marketplace internal store;
    SBTPermissions internal permissions;
    RevenueRouter internal router;

    address internal storeKeeper = address(0x5709E);
    address internal courier = address(0xC0);
    address internal buyer = address(0xB0B);
    address internal random = address(0xBAD);

    uint256 internal keeperToken;
    uint256 internal courierToken;

    function setUp() public virtual {
        am = new AccessManager(address(this));
        usdc = new ERC20Mock();
        sbt = new ValuableActionSBT(address(am), COMMUNITY_ID);
        params = new StoreParamsMock();
        disputes = new CommerceDisputes(address(am), COMMUNITY_ID);
        permissions = new SBTPermissions(address(am), COMMUNITY_ID, address(sbt));
        catalog = new StoreCatalog(address(am), COMMUNITY_ID, address(permissions));
        store = new Marketplace(
            address(am), address(disputes), address(0), COMMUNITY_ID, address(usdc), address(params), address(catalog)
        );
        _grantCheckout(am, catalog, address(store));
        _grantDisputeCallbacks(am, store, address(disputes));
        router = _wireRouter(am, store, address(usdc), COMMUNITY_ID);

        bytes4[] memory caller = new bytes4[](1);
        caller[0] = disputes.openDispute.selector;
        am.setTargetFunctionRole(address(disputes), caller, Roles.COMMERCE_DISPUTES_CALLER_ROLE);
        am.grantRole(Roles.COMMERCE_DISPUTES_CALLER_ROLE, address(store), 0);
        disputes.setDisputeReceiver(address(store));
        arbitrator = _wireArbitrator(disputes);

        catalog.setCommunityActive(true);
        _setStoreManagerRole(MANAGER_ROLE);

        keeperToken = sbt.mintPosition(storeKeeper, MANAGER_ROLE, 1, "");
        courierToken = sbt.mintPosition(courier, DELIVERY_ROLE, 1, "");

        usdc.mint(buyer, 1_000_000e6);
        vm.prank(buyer);
        usdc.approve(address(store), type(uint256).max);
    }

    function _storeManagerSelectors() internal view returns (bytes4[] memory s) {
        s = new bytes4[](6);
        s[0] = catalog.createOffer.selector;
        s[1] = catalog.updateOffer.selector;
        s[2] = catalog.addStock.selector;
        s[3] = catalog.removeStock.selector;
        s[4] = catalog.pauseAddon.selector;
        s[5] = catalog.releaseAddonStock.selector;
    }

    /// @dev Positions of this type manage the store
    function _setStoreManagerRole(bytes32 roleTypeId) internal {
        permissions.setRequirements(
            address(catalog), _storeManagerSelectors(), ISBTPermissions.RequirementKind.POSITION, roleTypeId
        );
    }

    function _params(IStoreCatalog.StockType stockType, address provider, uint256 productId, uint256 stock)
        internal
        pure
        returns (IStoreCatalog.OfferParams memory)
    {
        return IStoreCatalog.OfferParams({
            stockType: stockType,
            provider: provider,
            productId: productId,
            basePrice: PRICE,
            stock: stock,
            cohortTag: 0,
            deliveryRole: DELIVERY_ROLE,
            metadataURI: "ipfs://offer"
        });
    }

    function _counted(uint256 stock) internal returns (uint256) {
        return catalog.createOffer(_params(IStoreCatalog.StockType.COUNTED, address(0), 0, stock), 0);
    }

    function _service() internal returns (uint256) {
        return catalog.createOffer(_params(IStoreCatalog.StockType.UNLIMITED, address(0), 0, 0), 0);
    }

    function _buy(uint256 offerId) internal returns (uint256 orderId) {
        vm.prank(buyer);
        orderId = store.purchase(offerId, "", PRICE);
    }

    function _deliver(uint256 orderId) internal {
        vm.prank(courier);
        store.markOrderDelivered(orderId, courierToken);
    }

    function _stock(uint256 offerId) internal view returns (uint256) {
        return catalog.getOffer(offerId).stock;
    }

    /// @dev Units a USDC buyer can take from a counted offer
    function _available(uint256 offerId) internal view returns (uint256) {
        return _stock(offerId) - catalog.totalSetAside(offerId);
    }

    function _status(uint256 orderId) internal view returns (Marketplace.OrderStatus) {
        return store.getOrder(orderId).status;
    }
}
