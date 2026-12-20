// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IVRFV2PlusWrapper, IVRFWrapperConsumer} from "contracts/modules/interfaces/IVRFV2PlusWrapper.sol";

/// @dev Chainlink's VRFV2PlusWrapper 1.0.0 reduced to what a consumer sees: the native price formula, the payment mode
///      check, the gas limit of the coordinator, the call with an exact amount of gas and the failure it swallows.
///      The figures are those of Base. The test plays the oracle: it answers late, in any order, twice or never
contract MockVRFWrapper is IVRFV2PlusWrapper {
    event WrapperFulfillmentFailed(uint256 indexed requestId, address indexed consumer);

    error LINKPaymentInRequestRandomWordsInNative();
    error IncorrectExtraArgsLength(uint16 expected, uint16 actual);
    error GasLimitTooBig(uint32 have, uint32 want);

    struct Callback {
        address callbackAddress;
        uint32 callbackGasLimit;
        uint64 requestGasPrice;
    }

    uint256 internal constant GAS_FOR_CALL_EXACT_CHECK = 5_000;
    uint32 internal constant COORDINATOR_MAX_GAS = 2_500_000;
    uint256 internal constant COORDINATOR_OVERHEAD = 128_500 + 435; // native payment, one word
    uint256 internal constant PREMIUM = 60;
    uint32 public wrapperGasOverhead = 13_400;
    uint256 public l1CostWei;
    bool public disabled;
    /// @dev Gives a callback all the gas there is: the coverage report runs without the optimizer
    bool public unmetered;

    uint256 public lastRequestId;
    uint16 public lastConfirmations;
    mapping(uint256 => Callback) public callbacks;
    /// @dev Gas used by the last callback
    uint256 public callbackGasUsed;

    function setL1Cost(uint256 value) external {
        l1CostWei = value;
    }

    /// @dev The next request gets the id after this one
    function setLastRequestId(uint256 value) external {
        lastRequestId = value;
    }

    function setDisabled(bool value) external {
        disabled = value;
    }

    function setUnmetered(bool value) external {
        unmetered = value;
    }

    function setWrapperGasOverhead(uint32 value) external {
        wrapperGasOverhead = value;
    }

    function calculateRequestPriceNative(uint32 gas_, uint32 numWords) external view returns (uint256) {
        return _price(gas_, numWords, tx.gasprice);
    }

    function estimateRequestPriceNative(uint32 gas_, uint32 numWords, uint256 gasPrice)
        external
        view
        returns (uint256)
    {
        return _price(gas_, numWords, gasPrice);
    }

    function requestRandomWordsInNative(
        uint32 callbackGasLimit,
        uint16 confirmations,
        uint32 numWords,
        bytes calldata extraArgs
    ) external payable returns (uint256 requestId) {
        if (extraArgs.length == 0) revert LINKPaymentInRequestRandomWordsInNative();
        if (extraArgs.length < 36) revert IncorrectExtraArgsLength(36, uint16(extraArgs.length));
        if (extraArgs[35] != hex"01") revert LINKPaymentInRequestRandomWordsInNative();
        require(bytes4(extraArgs[:4]) == bytes4(keccak256("VRF ExtraArgsV1")), "coordinator: invalid extraArgs tag");
        require(msg.value >= _price(callbackGasLimit, numWords, tx.gasprice), "fee too low");
        uint32 total = callbackGasLimit + callbackGasLimit / 63 + 1 + wrapperGasOverhead;
        if (total > COORDINATOR_MAX_GAS) revert GasLimitTooBig(total, COORDINATOR_MAX_GAS);

        requestId = ++lastRequestId;
        lastConfirmations = confirmations;
        callbacks[requestId] = Callback(msg.sender, callbackGasLimit, uint64(tx.gasprice));
    }

    /// @dev The oracle's answer, as the coordinator passes it to the real Wrapper
    function fulfill(uint256 requestId, uint256 number) external {
        Callback memory callback = callbacks[requestId];
        delete callbacks[requestId];
        require(callback.callbackAddress != address(0), "request not found");
        bytes memory data = _answer(requestId, number);
        uint256 gas_ = unmetered ? gasleft() / 2 : callback.callbackGasLimit;
        uint256 before = gasleft();
        bool success = _callWithExactGas(gas_, callback.callbackAddress, data);
        callbackGasUsed = before - gasleft();
        if (!success) emit WrapperFulfillmentFailed(requestId, callback.callbackAddress);
    }

    /// @dev An answer the real Wrapper never sends: repeated, unknown or with another amount of gas
    function deliver(address consumer, uint256 requestId, uint256 number, uint256 gas_) external returns (bool ok) {
        return _callWithExactGas(gas_, consumer, _answer(requestId, number));
    }

    function _answer(uint256 requestId, uint256 number) internal pure returns (bytes memory) {
        uint256[] memory words = new uint256[](1);
        words[0] = number;
        return abi.encodeCall(IVRFWrapperConsumer.rawFulfillRandomWords, (requestId, words));
    }

    function _price(uint256 gas_, uint256 numWords, uint256 gasPrice) internal view returns (uint256) {
        require(!disabled, "wrapper is disabled");
        require(numWords == 1, "this mock prices one word");
        uint256 coordinatorCost = gasPrice * (gas_ + COORDINATOR_OVERHEAD) + l1CostWei;
        return gasPrice * wrapperGasOverhead + coordinatorCost * (PREMIUM + 100) / 100;
    }

    /// @dev Copied from the real Wrapper
    function _callWithExactGas(uint256 gasAmount, address target, bytes memory data) private returns (bool success) {
        assembly {
            let g := gas()
            if lt(g, GAS_FOR_CALL_EXACT_CHECK) { revert(0, 0) }
            g := sub(g, GAS_FOR_CALL_EXACT_CHECK)
            if iszero(gt(sub(g, div(g, 64)), gasAmount)) { revert(0, 0) }
            if iszero(extcodesize(target)) { revert(0, 0) }
            success := call(gasAmount, target, 0, add(data, 0x20), mload(data), 0, 0)
        }
    }
}
