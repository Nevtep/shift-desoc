// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IArbitrableV2} from "./IArbitrableV2.sol";

/**
 * @title IArbitratorV2
 * @notice Minimal arbitrator interface compatible with ERC-792 / Kleros V2 `IArbitratorV2`
 * @dev Shape taken from the public Kleros V2 interface (see ODD SHI-295 research). Shift talks to ANY
 *      contract implementing it; no provider is hardcoded.
 */
interface IArbitratorV2 {
    /// @notice Emitted when a dispute is created at the arbitrator
    event DisputeCreation(uint256 indexed _disputeID, IArbitrableV2 indexed _arbitrable);

    /// @notice Create a dispute; the caller is the arbitrable that will receive `rule`
    /// @param _numberOfChoices Number of rulings (excluding 0 = "refuse to arbitrate")
    /// @param _extraData Arbitrator specific data (e.g. court id and minimum jurors)
    /// @return disputeID Arbitrator-side dispute id
    function createDispute(uint256 _numberOfChoices, bytes calldata _extraData)
        external
        payable
        returns (uint256 disputeID);

    /// @notice Native-token cost of creating a dispute with `_extraData`
    function arbitrationCost(bytes calldata _extraData) external view returns (uint256 cost);

    /// @notice Current ruling of a dispute
    function currentRuling(uint256 _disputeID) external view returns (uint256 ruling, bool tied, bool overridden);
}
