// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {Test} from "forge-std/Test.sol";
import {RequestHub} from "contracts/modules/RequestHub.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract RequestHubGuardsTest is Test {
    RequestHub internal hub;
    uint256 internal communityId;

    function setUp() public {
        ParamController params = new ParamController(address(this));
        CommunityRegistry registry = new CommunityRegistry(address(params));
        params.setCommunityRegistry(address(registry));
        communityId = registry.registerCommunity("c", "d", "ipfs://x", 0, address(new ShiftAccessManager(address(this))));
        hub = new RequestHub(address(registry), communityId);
        registry.setModuleAddress(communityId, keccak256("requestHub"), address(hub));
    }

    function testConstructorRejectsAMissingRegistry() public {
        vm.expectRevert(Errors.ZeroAddress.selector);
        new RequestHub(address(0), 1);
    }

    function testConstructorRejectsAMissingCommunity() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid communityId"));
        new RequestHub(address(1), 0);
    }

    function testUnknownCommentsCannotBeModerated() public {
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Comment does not exist"));
        hub.moderateComment(99, true);
    }

    function testAHubWithoutRequestsListsNothing() public view {
        assertEq(hub.getCommunityRequests(communityId).length, 0);
        assertEq(hub.getRequestsByTag(communityId, "housing").length, 0);
        assertEq(hub.getRequestsByTag("housing").length, 0);
    }

    function testAnotherCommunitysRequestsAreNotListed() public {
        string[] memory tags = new string[](1);
        tags[0] = "housing";
        hub.createRequest(communityId, "title", "cid", tags);
        assertEq(hub.getCommunityRequests(communityId).length, 1);
        assertEq(hub.getRequestsByTag(communityId, "housing").length, 1);

        assertEq(hub.getCommunityRequests(communityId + 1).length, 0);
        assertEq(hub.getRequestsByTag(communityId + 1, "housing").length, 0);
    }
}
