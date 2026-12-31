// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice What the RevenueRouter needs from the cohort registry
interface ICohortRegistry {
    /// @dev `shares` are basis points scaled by SHARE_SCALE (1e18), so a small share of a partly released round is
    ///      not floored to zero
    function collecting(uint256 projectId)
        external
        view
        returns (uint256[] memory ids, uint256[] memory shares, uint256[] memory caps, uint256[] memory raised);

    function getInvestmentAmountByToken(uint256 tokenId) external view returns (uint256);

    function markRecovered(uint256 cohortId, uint256 amount) external;
}
