// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Marketplace} from "contracts/modules/Marketplace.sol";
import {BootstrapCoordinator} from "contracts/core/BootstrapCoordinator.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";

/// @dev Stands in for the other modules the runtime bootstrap touches: everything already configured
contract RuntimeStub {
    address public immutable authority;

    constructor(address manager) {
        authority = manager;
    }

    fallback() external {
        assembly {
            mstore(0, 1)
            return(0, 32)
        }
    }
}

/// @notice The catalog gives units to, and takes them back from, the checkout role only
contract StoreCatalogTest is StoreFixture {
    function _market(uint256 communityId_, StoreCatalog bound) internal returns (Marketplace) {
        return new Marketplace(
            address(am),
            address(router),
            communityId_,
            address(usdc),
            address(params),
            address(bound)
        );
    }

    /// @dev The coordinator opens the store; running it again changes nothing
    function testRuntimeBootstrapActivatesTheStore() public {
        BootstrapCoordinator coordinator = new BootstrapCoordinator();
        am.grantRole(am.ADMIN_ROLE(), address(coordinator), 0);
        StoreCatalog fresh = new StoreCatalog(address(am), COMMUNITY_ID, address(permissions));
        address stub = address(new RuntimeStub(address(am)));

        BootstrapCoordinator.RuntimeBootstrapConfig memory cfg;
        cfg.communityId = COMMUNITY_ID;
        cfg.valuableActionRegistry = stub;
        cfg.verifierPowerToken = stub;
        cfg.founder = address(this);
        cfg.valuableActionSBT = address(sbt);
        cfg.revenueRouter = stub;
        cfg.treasuryAdapter = stub;
        cfg.storeCatalog = address(fresh);
        cfg.treasuryVault = SAFE_TREASURY;

        for (uint256 i; i < 2; i++) {
            coordinator.bootstrapAccessAndRuntime(
                address(am),
                new BootstrapCoordinator.TargetRoleConfig[](0),
                new BootstrapCoordinator.RoleGrant[](0),
                cfg
            );
            assertTrue(fresh.communityActive());
        }
    }

    function testOnlyTheCheckoutRoleTakesOrRestoresUnits() public {
        uint256 offerId = _counted(3);

        // the store manager and a stranger hold no checkout role
        address[2] memory callers = [storeKeeper, random];
        for (uint256 i; i < callers.length; i++) {
            bytes memory refused =
                abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, callers[i]);
            vm.prank(callers[i]);
            vm.expectRevert(refused);
            catalog.takeUnit(offerId);
            vm.prank(callers[i]);
            vm.expectRevert(refused);
            catalog.restoreUnit(offerId);
        }
        assertEq(_stock(offerId), 3);
    }

    function testAnInstalledModuleWithTheRoleTakesAndRestoresUnits() public {
        uint256 offerId = _counted(1);
        am.grantRole(Roles.STORE_CHECKOUT_CALLER_ROLE, random, 0);
        vm.startPrank(random);
        catalog.takeUnit(offerId);
        vm.expectRevert(abi.encodeWithSelector(StoreCatalog.OutOfStock.selector, offerId));
        catalog.takeUnit(offerId);
        catalog.restoreUnit(offerId);
        vm.stopPrank();
        assertEq(_stock(offerId), 1);
    }

    function testAnOfferNeedsAPriceAboveZero() public {
        IStoreCatalog.OfferParams memory p = _params(IStoreCatalog.StockType.UNLIMITED, address(0), 0, 0);
        p.basePrice = 0;
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Zero price"));
        catalog.createOffer(p, 0);
    }

    function testAReplacementCheckoutWorksOnceItHoldsTheRole() public {
        uint256 offerId = _counted(3);
        uint256 oldOrder = _buy(offerId);

        Marketplace next = _market(COMMUNITY_ID, catalog);
        am.grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, address(next), 0);
        vm.startPrank(buyer);
        usdc.approve(address(next), type(uint256).max);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, address(next)));
        next.purchase(offerId, "", PRICE);
        vm.stopPrank();

        am.grantRole(Roles.STORE_CHECKOUT_CALLER_ROLE, address(next), 0);
        vm.prank(buyer);
        next.purchase(offerId, "", PRICE);
        assertEq(_stock(offerId), 1);

        // the old checkout keeps the role until its open orders are closed, so they can restock
        vm.warp(vm.getBlockTimestamp() + 14 days + 1);
        vm.prank(buyer);
        store.cancelUndeliveredOrder(oldOrder);
        assertEq(_stock(offerId), 2);
    }

    function testMarketplaceRefusesACatalogOfAnotherCommunity() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Catalog of another community"));
        _market(COMMUNITY_ID + 1, catalog);
    }
}
