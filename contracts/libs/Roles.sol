// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title Roles
/// @notice Canonical role identifiers for AccessManager-gated functions across Shift
/// @dev Keep role ids unique and stable once deployed; update this file when introducing new roles.
library Roles {
    /// @dev OpenZeppelin AccessManager ADMIN_ROLE. Its holder administers the community, whether a wallet or the timelock
    uint64 public constant ADMIN_ROLE = 0;

    // AccessManager roles (uint64) — unique across the system
    uint64 public constant COHORT_REVENUE_ROUTER_ROLE = 1;
    uint64 public constant COHORT_INVESTMENT_RECORDER_ROLE = 2;
    uint64 public constant VALUABLE_ACTION_REGISTRY_ISSUER_ROLE = 3;
    uint64 public constant VALUABLE_ACTION_SBT_MANAGER_ROLE = 4;
    uint64 public constant VALUABLE_ACTION_SBT_GOVERNANCE_ROLE = 5;
    uint64 public constant REVENUE_ROUTER_DISTRIBUTOR_ROLE = 6;
    uint64 public constant REVENUE_ROUTER_POSITION_MANAGER_ROLE = 7;
    // 8, 9 and 10 belonged to the removed CommunityToken: retired, do not reuse
    uint64 public constant MEMBERSHIP_TOKEN_MINTER_ROLE = 11;
    uint64 public constant MEMBERSHIP_TOKEN_GOVERNANCE_ROLE = 12;
    /// @dev Holds claimed orders (Marketplace.holdOrder): the community's current CommerceDisputes
    uint64 public constant COMMERCE_DISPUTES_HOLDER_ROLE = 13;
    uint64 public constant HOUSING_MARKETPLACE_CALLER_ROLE = 14;
    uint64 public constant VERIFIER_MANAGER_CALLER_ROLE = 15;
    uint64 public constant CREDENTIAL_MANAGER_APPROVER_ROLE = 16;
    // 17 belonged to the removed moderator list of ValuableActionRegistry: retired, do not reuse
    /// @dev Pauses community treasury outflows only (TreasuryPolicyGuard.pause); never unpauses or moves funds
    uint64 public constant TREASURY_GUARDIAN_ROLE = 18;

    /// @dev Takes and restores store units (StoreCatalog.takeUnit / restoreUnit): the Marketplace and any installed module that takes stock
    uint64 public constant STORE_CHECKOUT_CALLER_ROLE = 19;

    /// @dev Closes held orders (Marketplace.onDisputeResolved): a replaced CommerceDisputes keeps it to finish
    uint64 public constant COMMERCE_DISPUTES_RESOLVER_ROLE = 20;

    /// @dev Suspends and resumes a position's revenue (RevenueRouter.suspendPosition / resumePosition): PositionSanctions
    uint64 public constant REVENUE_ROUTER_SANCTIONS_ROLE = 21;

    /// @dev Opens an investor objection window for a new currency (InvestorApproval.openObjection): the Marketplace
    uint64 public constant INVESTOR_APPROVAL_OBJECTION_ROLE = 22;

    /// @dev Requests the random number of a jury (JuryRandomness.request): Engagements
    uint64 public constant JURY_RANDOMNESS_CALLER_ROLE = 23;

    /// @dev Assigns a jury with its random number (Engagements.assignJury): JuryRandomness. A replaced one keeps it to finish
    uint64 public constant ENGAGEMENTS_JURY_ASSIGNER_ROLE = 24;

    /// @dev Moderates the requests of its community (RequestHub.setRequestStatus / moderateComment)
    uint64 public constant COMMUNITY_MODERATOR_ROLE = 25;
}