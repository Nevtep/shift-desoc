// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IVerifierManager
/// @notice Interface for VPT-based verifier management system
interface IVerifierManager {
    /// @notice Fix everything that decides a jury before its random number is requested: the eligible verifiers with
    ///         their power, who is excluded, the size of the panel and the weighting
    /// @param selectionId Key of the jury (engagement id, or a derived appeal key). It can be frozen once
    /// @param panelSize Total number of jurors to select (N)
    /// @param excluded Addresses that must never be selected (the participant; for an appeal, the original jurors too)
    /// @return candidates Number of verifiers in the frozen list, excluded ones included
    function freezeJury(uint256 selectionId, uint256 panelSize, address[] calldata excluded)
        external
        returns (uint256 candidates);

    /// @notice Select the jurors of a frozen jury with its random number
    /// @param selectionId Key the jury was frozen with
    /// @param seed Random number
    /// @return selectedJurors Array of selected juror addresses
    function drawJury(uint256 selectionId, uint256 seed) external returns (address[] memory selectedJurors);

    /// @notice Handle fraud detection by initiating governance ban process
    /// @param engagementId Selection id of the jury where fraud was detected
    /// @param offenders Array of juror addresses that voted incorrectly
    /// @param evidenceCID IPFS hash with fraud evidence
    function reportFraud(
        uint256 engagementId,
        address[] calldata offenders,
        string calldata evidenceCID
    ) external;

    /// @notice Check if address has verifier power for community
    /// @param verifier Address to check
    /// @return True if verifier has power > 0
    function hasVerifierPower(address verifier) external view returns (bool);

    /// @notice Get eligible verifier count
    /// @return Number of eligible verifiers (power > 0, not banned)
    function getEligibleVerifierCount() external view returns (uint256);

    /// @notice Get verifier power amount
    /// @param verifier Address to check
    /// @return power Amount of verifier power tokens
    function getVerifierPower(address verifier) external view returns (uint256 power);
}