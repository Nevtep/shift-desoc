// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {PositionManager} from "contracts/modules/PositionManager.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {RevenueRouterMock} from "test/PositionManager.t.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";

/// @notice One governance proposal sets up the whole store: types, people, permissions and offers
contract StoreProposalTest is StoreFixture {
    bytes32 internal constant KEEPER_TYPE = bytes32("role:shopkeeper");
    bytes32 internal constant RUNNER_TYPE = bytes32("role:runner");

    TimelockController internal timelock;
    PositionManager internal positions;

    address internal keeper = address(0x1EE9);
    address internal runner = address(0x2FF2);

    address[] internal targets;
    bytes[] internal calls;

    function setUp() public override {
        super.setUp();
        address[] memory self = new address[](1);
        self[0] = address(this);
        timelock = new TimelockController(1 days, self, self, address(0));
        am.grantRole(am.ADMIN_ROLE(), address(timelock), 0);

        // the wiring a community deploy already does for position issuance
        ValuableActionRegistry registry =
            new ValuableActionRegistry(address(am), address(0xC0FFEE), address(this), COMMUNITY_ID);
        positions = new PositionManager(address(am), address(registry), address(sbt), address(0xBEEF), COMMUNITY_ID);
        bytes4[] memory mint = new bytes4[](1);
        mint[0] = sbt.mintPosition.selector;
        am.setTargetFunctionRole(address(sbt), mint, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        am.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, address(registry), 0);
        bytes4[] memory issue = new bytes4[](1);
        issue[0] = registry.issuePosition.selector;
        am.setTargetFunctionRole(address(registry), issue, Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE);
        am.grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, address(positions), 0);
        registry.setValuableActionSBT(address(sbt));
        registry.setIssuanceModule(address(positions), true);
        positions.setRevenueRouter(address(new RevenueRouterMock()));
    }

    function _call(address target, bytes memory data) internal {
        targets.push(target);
        calls.push(data);
    }

    function testOneProposalDefinesAppointsConfiguresAndLists() public {
        _call(address(positions), abi.encodeCall(positions.definePositionType, (KEEPER_TYPE, 10, true, 0)));
        _call(address(positions), abi.encodeCall(positions.definePositionType, (RUNNER_TYPE, 5, true, 0)));
        _call(address(positions), abi.encodeCall(positions.appoint, (keeper, KEEPER_TYPE, "")));
        _call(address(positions), abi.encodeCall(positions.appoint, (runner, RUNNER_TYPE, "")));
        _call(
            address(permissions),
            abi.encodeCall(
                permissions.setRequirements,
                (address(catalog), _storeManagerSelectors(), ISBTPermissions.RequirementKind.POSITION, KEEPER_TYPE)
            )
        );
        IStoreCatalog.OfferParams memory p = _params(IStoreCatalog.StockType.COUNTED, address(0), 0, 5);
        p.deliveryRole = RUNNER_TYPE;
        _call(address(catalog), abi.encodeCall(catalog.createOffer, (p, 0)));

        uint256[] memory values = new uint256[](targets.length);
        uint256 offerId = catalog.nextOfferId();
        uint256 keeperSbt = 3; // the fixture minted two tokens
        uint256 runnerSbt = 4;
        timelock.scheduleBatch(targets, values, calls, 0, 0, 1 days);
        vm.warp(block.timestamp + 1 days);
        timelock.executeBatch(targets, values, calls, 0, 0);

        assertEq(sbt.ownerOf(keeperSbt), keeper);
        assertEq(sbt.ownerOf(runnerSbt), runner);
        vm.prank(keeper);
        catalog.addStock(offerId, 1, keeperSbt);
        uint256 orderId = _buy(offerId);
        vm.prank(runner);
        store.markOrderDelivered(orderId, runnerSbt);
        assertEq(_stock(offerId), 5);
    }
}
