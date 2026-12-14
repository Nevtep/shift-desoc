// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

/// @notice Safe operation kind (mirrors Safe v1.5.0 `Enum.Operation`)
enum SafeOperation {
    Call,
    DelegateCall
}

interface ISafeERC165 {
    function supportsInterface(bytes4 interfaceId) external view returns (bool);
}

/// @notice Safe v1.5.0 transaction guard (id 0xe6d7a83a), regenerated from `GuardManager.sol`
interface ISafeTransactionGuard is ISafeERC165 {
    function checkTransaction(
        address to,
        uint256 value,
        bytes memory data,
        SafeOperation operation,
        uint256 safeTxGas,
        uint256 baseGas,
        uint256 gasPrice,
        address gasToken,
        address payable refundReceiver,
        bytes memory signatures,
        address msgSender
    ) external;

    function checkAfterExecution(bytes32 hash, bool success) external;
}

/// @notice Safe v1.5.0 module guard (id 0x58401ed8), regenerated from `ModuleManager.sol`
interface ISafeModuleGuard is ISafeERC165 {
    function checkModuleTransaction(
        address to,
        uint256 value,
        bytes memory data,
        SafeOperation operation,
        address module
    ) external returns (bytes32 moduleTxHash);

    function checkAfterModuleExecution(bytes32 txHash, bool success) external;
}
