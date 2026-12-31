// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IArbitratorV2} from "contracts/modules/interfaces/IArbitratorV2.sol";
import {IArbitrableV2} from "contracts/modules/interfaces/IArbitrableV2.sol";

/// @dev Test-only ERC-792/V2 style arbitrator. Staging may deploy it from scripts; never used in production.
contract MockArbitrator is IArbitratorV2 {
    uint256 public cost;
    uint256 public nextId = 1;
    mapping(uint256 => address) public arbitrableOf;
    mapping(uint256 => uint256) public ruling;
    bytes public lastExtraData;
    uint256 public lastChoices;

    function setCost(uint256 c) external {
        cost = c;
    }

    function createDispute(uint256 choices, bytes calldata extraData) external payable returns (uint256 id) {
        require(msg.value >= cost, "fee");
        id = nextId++;
        arbitrableOf[id] = msg.sender;
        lastExtraData = extraData;
        lastChoices = choices;
        emit DisputeCreation(id, IArbitrableV2(msg.sender));
    }

    function arbitrationCost(bytes calldata) external view returns (uint256) {
        return cost;
    }

    function currentRuling(uint256 id) external view returns (uint256, bool, bool) {
        return (ruling[id], false, false);
    }

    /// @dev Give a ruling: calls `rule` on the arbitrable that created the dispute
    function giveRuling(uint256 id, uint256 r) external {
        ruling[id] = r;
        IArbitrableV2(arbitrableOf[id]).rule(id, r);
    }
}
