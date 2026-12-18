// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What the RevenueRouter needs from the cohort registry
interface ICohortRegistry {
    function collecting(uint256 projectId)
        external
        view
        returns (uint256[] memory ids, uint16[] memory bps, uint256[] memory caps, uint256[] memory raised);

    function getInvestmentAmountByToken(uint256 tokenId) external view returns (uint256);

    function markRecovered(uint256 cohortId, uint256 amount) external;
}
