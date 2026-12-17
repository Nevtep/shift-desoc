// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {PositionSanctions} from "contracts/modules/PositionSanctions.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {CommerceLayerFactory} from "contracts/modules/factories/CommerceLayerFactory.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {ProjectFactory} from "contracts/modules/ProjectFactory.sol";

/// @notice The factory must encode each module's constructor exactly (a stale layout silently mis-scopes communityId)
contract CommerceLayerFactoryTest is Test {
    function testDeployedModulesCarryTheRightConstructorArgs() public {
        AccessManager am = new AccessManager(address(this));
        CommerceLayerFactory factory = new CommerceLayerFactory();
        address router = address(0xB0);
        uint256 communityId = 7;

        CommerceLayerFactory.Deployment memory d = factory.deployLayer(
            communityId,
            address(am),
            address(0xCAFE), // USDC
            router,
            address(0x5B7), // position SBT
            address(0xBA7), // ParamController
            type(CommerceDisputes).creationCode,
            type(Marketplace).creationCode,
            type(HousingManager).creationCode,
            type(ProjectFactory).creationCode,
            type(StoreCatalog).creationCode,
            type(SBTPermissions).creationCode,
            type(PositionSanctions).creationCode
        );

        PositionSanctions sanctions = PositionSanctions(d.positionSanctions);
        assertEq(sanctions.communityId(), communityId);
        assertEq(sanctions.authority(), address(am));
        assertEq(address(sanctions.permissions()), d.sbtPermissions);
        assertEq(address(sanctions.revenueRouter()), router);
        assertEq(address(sanctions.paramController()), address(0xBA7));

        assertEq(CommerceDisputes(payable(d.commerceDisputes)).communityId(), communityId);
        assertEq(address(CommerceDisputes(payable(d.commerceDisputes)).permissions()), d.sbtPermissions);
        assertEq(address(CommerceDisputes(payable(d.commerceDisputes)).paramController()), address(0xBA7));
        assertEq(Marketplace(d.marketplace).communityId(), communityId);
        assertEq(Marketplace(d.marketplace).usdc(), address(0xCAFE));
        assertEq(address(Marketplace(d.marketplace).permissions()), d.sbtPermissions);
        assertEq(address(StoreCatalog(d.storeCatalog).permissions()), d.sbtPermissions);
        assertEq(SBTPermissions(d.sbtPermissions).sbt(), address(0x5B7));
        assertEq(SBTPermissions(d.sbtPermissions).communityId(), communityId);
        assertEq(SBTPermissions(d.sbtPermissions).authority(), address(am));
        assertEq(address(Marketplace(d.marketplace).catalog()), d.storeCatalog);
        assertEq(StoreCatalog(d.storeCatalog).communityId(), communityId);
        assertEq(StoreCatalog(d.storeCatalog).authority(), address(am));
        assertEq(address(Marketplace(d.marketplace).paramController()), address(0xBA7));
        assertEq(HousingManager(d.housingManager).communityId(), communityId);
        assertEq(HousingManager(d.housingManager).authority(), address(am));
        assertEq(ProjectFactory(d.projectFactory).communityId(), communityId);
    }
}
