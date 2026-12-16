// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {RationWeights} from "contracts/modules/RationWeights.sol";
import {RationCredit} from "contracts/tokens/RationCredit.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Types} from "contracts/libs/Types.sol";
import {MockCommunityRegistry} from "../mocks/MockCommunityRegistry.sol";

/// @notice Stand-in for the Marketplace: eligible stock value checkpointed by time.
contract MockPoolSource {
    uint48[] internal keys;
    uint256[] internal values;

    function set(uint256 value) external {
        keys.push(uint48(block.timestamp));
        values.push(value);
    }

    function eligibleStockValueAt(uint48 timestamp) external view returns (uint256 value) {
        for (uint256 i = 0; i < keys.length && keys[i] <= timestamp; i++) {
            value = values[i];
        }
    }
}

/// @notice The test contract is the AccessManager admin, so it may call every restricted function.
abstract contract RationFixture is Test {
    uint256 internal constant COMMUNITY_ID = 1;
    uint32 internal constant WEEK = 7 days;
    bytes32 internal constant DEPENDENT = bytes32("course:dependent");
    bytes32 internal constant ROLE_TYPE = bytes32("role:ops");

    AccessManager internal accessManager;
    ValuableActionSBT internal sbt;
    RationWeights internal weights;
    RationCredit internal credit;
    ParamController internal params;
    MockPoolSource internal source;

    address internal timy = makeAddr("timy");
    address internal murcia = makeAddr("murcia");
    address internal paco = makeAddr("paco");

    function _deploy() internal {
        vm.warp(1_000_000);
        accessManager = new AccessManager(address(this));
        sbt = new ValuableActionSBT(address(accessManager), COMMUNITY_ID);
        weights = new RationWeights(address(accessManager), address(sbt));
        sbt.setRationWeights(address(weights));

        MockCommunityRegistry registry = new MockCommunityRegistry();
        params = new ParamController(address(this));
        params.setCommunityRegistry(address(registry));
        registry.setTimelock(COMMUNITY_ID, address(this));

        credit = new RationCredit(
            address(accessManager), address(params), address(weights), COMMUNITY_ID
        );
        source = new MockPoolSource();
    }

    function _activate(uint256 stockValue, uint256 ratioBps) internal {
        params.setUint256(COMMUNITY_ID, params.RATION_RATIO_BPS(), ratioBps);
        credit.setPoolSource(address(source));
        source.set(stockValue);
        credit.activate(WEEK);
        skip(1);
    }

    function _position(address to, uint32 points) internal returns (uint256) {
        return sbt.mintPosition(to, ROLE_TYPE, points, "");
    }

    function _credential(address to, bytes32 courseId) internal returns (uint256) {
        return sbt.mintEngagement(to, Types.EngagementSubtype.CREDENTIAL, courseId, "");
    }

    function _end(uint256 tokenId) internal {
        sbt.setEndedAt(tokenId, uint64(block.timestamp));
    }

    function _ids(uint256 a) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](1);
        ids[0] = a;
    }

    function _ids(uint256 a, uint256 b) internal pure returns (uint256[] memory ids) {
        ids = new uint256[](2);
        ids[0] = a;
        ids[1] = b;
    }

    function _claim(address who, uint256 tokenId) internal returns (uint256) {
        vm.prank(who);
        return credit.claim(_ids(tokenId));
    }
}
