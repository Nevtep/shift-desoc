// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ProjectFactory} from "contracts/modules/ProjectFactory.sol";

contract ProjectFactoryGuardsTest is Test {
    function testAFactoryBelongsToACommunity() public {
        vm.expectRevert(bytes("invalid community"));
        new ProjectFactory(address(this), 0);

        assertEq(new ProjectFactory(address(this), 7).communityId(), 7);
    }
}
