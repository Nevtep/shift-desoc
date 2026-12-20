// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title GovernanceTiming
/// @notice The voting times every new community starts with, in seconds.
/// @dev The only place where these values are written. The deploy scripts and the deploy wizard read them from
///      the deployed Governor. A community changes its own with `setVotingDelay` and `setVotingPeriod`.
library GovernanceTiming {
    /// @notice Seconds between creating a proposal and opening its vote.
    uint48 internal constant VOTING_DELAY = 1 days;

    /// @notice Seconds a vote stays open.
    uint32 internal constant VOTING_PERIOD = 5 days;
}
