// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IJuryRandomness
/// @notice Source of the random numbers that draw juries. Another provider is another contract behind this interface
interface IJuryRandomness {
    /// @notice What a request costs in this transaction, in the network's native currency
    /// @dev Reverts when the provider cannot give the callback that much gas
    function price(uint256 callbackGas) external view returns (uint256);

    /// @notice What a request would cost at a given gas price, for a quote outside a transaction
    function quote(uint256 callbackGas, uint256 gasPrice) external view returns (uint256);

    /// @notice Request one number, paid with exactly `price(callbackGas)`
    /// @param selectionId Jury the number is for; it comes back with the answer
    /// @param callbackGas Gas the answer needs to assign the jury
    function request(uint256 selectionId, uint256 callbackGas) external payable returns (uint256 requestId);
}

/// @notice Who requests the numbers and receives them
interface IJuryAssigner {
    /// @notice Assign the jury of `selectionId` with its number
    function assignJury(uint256 selectionId, uint256 number) external;
}
