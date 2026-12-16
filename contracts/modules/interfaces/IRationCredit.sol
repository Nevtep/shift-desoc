// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IRationCredit
/// @notice Surface of the ration credit used by the modules that sell for ration.
interface IRationCredit {
    function rationEnabled() external view returns (bool);
    function balanceOf(address account) external view returns (uint256);
    function currentPeriod() external view returns (uint64 index, uint48 start, uint48 end);
    function periodInfo(uint64 period)
        external
        view
        returns (uint128 pool, uint16 ratioBps, uint8 carryover, bool locked);
    function lockCurrentPeriod() external returns (uint64 period, uint128 pool);
    function lastClaim(address account)
        external
        view
        returns (uint64 period, uint96 weight, uint96 totalWeight);

    /// @notice Burn `amount` of `from`'s oldest live credits; restricted to the selling modules
    function spend(address from, uint256 amount) external returns (uint256 receiptId);
    /// @notice Return up to the receipt's remainder with the original period stamps
    function refund(uint256 receiptId, uint256 amount) external returns (uint256 credited);
    function receiptRemaining(uint256 receiptId) external view returns (uint256);
}
