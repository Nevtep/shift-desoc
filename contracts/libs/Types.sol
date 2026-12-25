// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

library Types {
    /// @notice Engagement subtypes for SBTs
    enum EngagementSubtype {
        WORK,
        ROLE,
        CREDENTIAL
    }

    /// @notice Action categories that map to issuance flows
    enum ActionCategory {
        ENGAGEMENT_ONE_SHOT,
        POSITION_ASSIGNMENT,
        INVESTMENT,
        CREDENTIAL
    }

    /// @notice Verifier policy per valuable action
    enum VerifierPolicy {
        NONE,
        FIXED,
        ROLE_BASED,
        JURY,
        MULTISIG
    }
    enum EngagementStatus { Pending, Approved, Rejected }
    
    struct ValuableAction {
        uint32 membershipTokenReward;   // MembershipToken amount minted on completion

        // Action classification
        ActionCategory category;        // High-level action category
        bytes32 roleTypeId;             // Default role/position type (for POSITION_ASSIGNMENT)
        uint32 positionPoints;          // Default points for position assignments
        VerifierPolicy verifierPolicy;  // How approvals are authorized
        bytes32 metadataSchemaId;       // Off-chain/on-chain metadata schema identifier
        
        // Verification Parameters
        uint32 jurorsMin;              // M (minimum approvals needed)
        uint32 panelSize;              // N (total jurors selected)
        uint32 verifyWindow;           // Time limit for jury decision
        
        // Quality Control
        uint32 cooldownPeriod;         // Minimum time between engagements of this type
        uint32 maxConcurrent;          // Maximum active engagements per person
        
        // Proposal
        address proposer;              // Who proposed this Valuable Action
        
        // Metadata
        string evidenceSpecCID;        // IPFS: detailed evidence requirements
        string titleTemplate;          // Template for engagement titles
    }
    
    // Legacy support - will be removed after migration
    struct ActionType {
        uint32 weight;              // puntos
        uint32 jurorsMin;           // M
        uint32 panelSize;           // N
        uint32 verifyWindow;        // segundos
        uint32 cooldown;            // segundos
        uint32 rewardVerify;        // puntos para verificador
        bool   revocable;
        string evidenceSpecCID;     // IPFS: foto/video + geo + ts
    }
}
