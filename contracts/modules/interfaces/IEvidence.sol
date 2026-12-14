// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IArbitratorV2} from "./IArbitratorV2.sol";

/**
 * @title IEvidence
 * @notice ERC-1497 evidence standard events (MetaEvidence, Evidence); the legacy `Dispute` event is omitted
 *         because it collides with the CommerceDisputes `Dispute` struct, `DisputeRequest` carries the link
 */
interface IEvidence {
    /// @notice Dispute template / meta-evidence registered under `_metaEvidenceID`
    event MetaEvidence(uint256 indexed _metaEvidenceID, string _evidence);

    /// @notice Evidence submitted by `_party` for the evidence group `_evidenceGroupID`
    event Evidence(IArbitratorV2 indexed _arbitrator, uint256 indexed _evidenceGroupID, address indexed _party, string _evidence);

    /// @notice ERC-1497: links an arbitrator dispute to its meta-evidence (template) and evidence group
    event Dispute(
        IArbitratorV2 indexed _arbitrator,
        uint256 indexed _disputeID,
        uint256 _metaEvidenceID,
        uint256 _evidenceGroupID
    );
}
