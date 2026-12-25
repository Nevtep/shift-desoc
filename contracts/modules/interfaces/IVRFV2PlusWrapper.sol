// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @title IVRFV2PlusWrapper
/// @notice What Shift uses of Chainlink's VRF v2.5 Wrapper (direct funding), paying in the network's native currency
interface IVRFV2PlusWrapper {
    /// @notice Price at the gas price of the transaction
    function calculateRequestPriceNative(uint32 callbackGasLimit, uint32 numWords) external view returns (uint256);

    /// @notice Price at a given gas price, for a quote outside a transaction
    function estimateRequestPriceNative(uint32 callbackGasLimit, uint32 numWords, uint256 requestGasPriceWei)
        external
        view
        returns (uint256);

    function requestRandomWordsInNative(
        uint32 callbackGasLimit,
        uint16 requestConfirmations,
        uint32 numWords,
        bytes calldata extraArgs
    ) external payable returns (uint256 requestId);
}

/// @notice The function the Wrapper calls with the answer
interface IVRFWrapperConsumer {
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external;
}
