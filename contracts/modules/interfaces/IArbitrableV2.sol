// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IArbitratorV2} from "./IArbitratorV2.sol";

/**
 * @title IArbitrableV2
 * @notice Arbitrable side of ERC-792 / Kleros V2 (`IArbitrableV2`)
 * @dev Ruling 0 means "refuse to arbitrate" and MUST be handled by implementers.
 */
interface IArbitrableV2 {
    /// @notice Emitted when a dispute is requested at the arbitrator
    event DisputeRequest(
        IArbitratorV2 indexed _arbitrator,
        uint256 indexed _arbitratorDisputeID,
        uint256 _externalDisputeID,
        uint256 _templateId,
        string _templateUri
    );

    /// @notice Emitted when a ruling is given
    event Ruling(IArbitratorV2 indexed _arbitrator, uint256 indexed _disputeID, uint256 _ruling);

    /// @notice Called by the arbitrator to give the ruling
    /// @param _disputeID Arbitrator-side dispute id
    /// @param _ruling 0 = refused to arbitrate, otherwise the winning choice
    function rule(uint256 _disputeID, uint256 _ruling) external;
}
