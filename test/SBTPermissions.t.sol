// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {ISBTPermissions} from "contracts/modules/interfaces/ISBTPermissions.sol";
import {IStoreCatalog} from "contracts/modules/interfaces/IStoreCatalog.sol";
import {Types} from "contracts/libs/Types.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {StoreFixture} from "test/utils/StoreFixture.sol";

/// @notice The per-community SBT permission module, seen through the store that uses it
contract SBTPermissionsTest is StoreFixture {
    bytes32 internal constant COURSE = bytes32("course:food-safety");

    function _credential(address who, bytes32 course) internal returns (uint256) {
        return sbt.mintEngagement(who, Types.EngagementSubtype.CREDENTIAL, course, "");
    }

    function _expectDenied(address who, uint256 token) internal {
        vm.prank(who);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, who));
        catalog.createOffer(_params(IStoreCatalog.StockType.UNLIMITED, address(0), 0, 0), token);
    }

    function _create(address who, uint256 token) internal {
        vm.prank(who);
        catalog.createOffer(_params(IStoreCatalog.StockType.UNLIMITED, address(0), 0, 0), token);
    }

    function _require(ISBTPermissions.RequirementKind kind, bytes32 id) internal {
        permissions.setRequirements(address(catalog), _storeManagerSelectors(), kind, id);
    }

    function testCredentialRequirementAdmitsOnlyThatCourse() public {
        _require(ISBTPermissions.RequirementKind.CREDENTIAL, COURSE);
        _expectDenied(storeKeeper, keeperToken); // a position no longer qualifies
        _expectDenied(random, _credential(random, bytes32("course:other")));
        uint256 token = _credential(random, COURSE);
        _expectDenied(courier, token); // not the owner
        _create(random, token);

        sbt.setEndedAt(token, uint64(block.timestamp)); // revoked
        _expectDenied(random, token);
    }

    function testTokenOfAnotherCommunityNeverPasses() public {
        ValuableActionSBT other = new ValuableActionSBT(address(am), COMMUNITY_ID + 1);
        uint256 foreign = other.mintPosition(random, MANAGER_ROLE, 1, "");
        // same id and owner in this community's SBT does not exist: the foreign token means nothing here
        assertFalse(
            permissions.holds(random, foreign, ISBTPermissions.RequirementKind.POSITION, bytes32("role:other"))
        );
        _expectDenied(random, keeperToken);
    }

    function testUnconfiguredFunctionLeavesOnlyTheAccessManager() public {
        _require(ISBTPermissions.RequirementKind.NONE, bytes32(0));
        _expectDenied(storeKeeper, keeperToken);
        _create(address(this), 0); // the AccessManager admin is never locked out
    }

    function testRequirementIsPerFunction() public {
        bytes4[] memory only = new bytes4[](1);
        only[0] = catalog.createOffer.selector;
        permissions.setRequirements(address(catalog), only, ISBTPermissions.RequirementKind.CREDENTIAL, COURSE);
        uint256 id = _counted(1);
        vm.prank(storeKeeper);
        catalog.addStock(id, 1, keeperToken);
        _expectDenied(storeKeeper, keeperToken);
    }

    function testOnlyGovernanceConfiguresAndTheIdMatchesTheKind() public {
        bytes4[] memory selectors = _storeManagerSelectors();
        vm.prank(random);
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, random));
        permissions.setRequirements(address(catalog), selectors, ISBTPermissions.RequirementKind.CREDENTIAL, COURSE);

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Requirement id"));
        permissions.setRequirements(address(catalog), selectors, ISBTPermissions.RequirementKind.POSITION, bytes32(0));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Requirement id"));
        permissions.setRequirements(address(catalog), selectors, ISBTPermissions.RequirementKind.NONE, COURSE);
    }

    function testClosingTheTargetInItsCurrentAuthorityStopsHolders() public {
        AccessManager next = new AccessManager(address(this));
        am.updateAuthority(address(catalog), address(next));
        next.setTargetClosed(address(catalog), true);
        _expectDenied(storeKeeper, keeperToken);
    }

    function testUnknownTokenFailsTheCheckAndLeavesTheAccessManager() public {
        assertFalse(permissions.holds(storeKeeper, 999, ISBTPermissions.RequirementKind.POSITION, MANAGER_ROLE));
        _expectDenied(storeKeeper, 999);
        _create(address(this), 999);
    }

    function testCatalogRejectsPermissionsOfAnotherCommunity() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Permissions community"));
        new StoreCatalog(address(am), COMMUNITY_ID + 1, address(permissions));
    }
}
