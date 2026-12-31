// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {IJuryRandomness, IJuryAssigner} from "./interfaces/IJuryRandomness.sol";
import {IVRFV2PlusWrapper, IVRFWrapperConsumer} from "./interfaces/IVRFV2PlusWrapper.sol";

/// @title JuryRandomness
/// @notice Gets the random number of each jury from Chainlink VRF v2.5 (direct funding, native payment) and assigns
///         the jury with it
/// @dev One per community. The number is stored before anything else: when the jury cannot be assigned in the same
///      transaction, anyone finishes it later with that number, and no request can get a second one.
contract JuryRandomness is IJuryRandomness, IVRFWrapperConsumer, AccessManaged {
    enum Status {
        NONE,
        REQUESTED,
        ANSWERED, // The number is stored, the jury is not assigned
        FINISHED
    }

    struct Request {
        address assigner; // Who requested the number and assigns the jury
        Status status;
        uint256 selectionId;
        uint256 number;
    }

    /// @notice Most gas a callback can ask for
    /// @dev The coordinator allows 2,500,000 and the Wrapper adds its own overhead (13,400 to 50,000 depending on the
    ///      network) and 1/63 of the callback
    uint256 public constant MAX_CALLBACK_GAS = 2_400_000;
    /// @dev Kept back from the assignment, so that the callback ends well and the number stays when it fails
    uint256 internal constant RESERVED_GAS = 10_000;
    uint32 internal constant NUM_WORDS = 1;

    IVRFV2PlusWrapper public immutable wrapper;
    uint16 public immutable confirmations;

    mapping(uint256 => Request) public requests; // Wrapper request id => request

    error CallbackGasTooHigh(uint256 needed, uint256 max);
    error NothingToFinish(uint256 requestId);
    error RequestIdUsed(uint256 requestId);

    event NumberReceived(uint256 indexed requestId, uint256 indexed selectionId, uint256 number);
    /// @notice The number is stored but the jury was not assigned: anyone can call `finishAssignment`
    event AssignmentFailed(uint256 indexed requestId, uint256 indexed selectionId);

    /// @param manager AccessManager authority
    /// @param wrapper_ Chainlink's VRFV2PlusWrapper of this network
    /// @param confirmations_ Blocks the oracle waits before answering
    constructor(address manager, address wrapper_, uint16 confirmations_) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (wrapper_.code.length == 0) revert Errors.InvalidInput("Wrapper is not a contract");
        wrapper = IVRFV2PlusWrapper(wrapper_);
        confirmations = confirmations_;
    }

    /// @inheritdoc IJuryRandomness
    function price(uint256 callbackGas) external view returns (uint256) {
        return wrapper.calculateRequestPriceNative(_callbackGas(callbackGas), NUM_WORDS);
    }

    /// @inheritdoc IJuryRandomness
    function quote(uint256 callbackGas, uint256 gasPrice) external view returns (uint256) {
        return wrapper.estimateRequestPriceNative(_callbackGas(callbackGas), NUM_WORDS, gasPrice);
    }

    /// @inheritdoc IJuryRandomness
    function request(uint256 selectionId, uint256 callbackGas)
        external
        payable
        restricted
        returns (uint256 requestId)
    {
        requestId = wrapper.requestRandomWordsInNative{value: msg.value}(
            _callbackGas(callbackGas),
            confirmations,
            NUM_WORDS,
            abi.encodeWithSelector(bytes4(keccak256("VRF ExtraArgsV1")), true) // native payment
        );
        if (requests[requestId].status != Status.NONE) revert RequestIdUsed(requestId);
        requests[requestId] = Request(msg.sender, Status.REQUESTED, selectionId, 0);
    }

    /// @notice The Wrapper delivers the number
    /// @dev Only the first answer of a request counts
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external {
        if (msg.sender != address(wrapper)) revert Errors.UnauthorizedCaller(msg.sender);
        Request storage r = requests[requestId];
        if (r.status != Status.REQUESTED) return;
        uint256 number = randomWords[0];
        uint256 selectionId = r.selectionId;
        r.number = number;
        r.status = Status.ANSWERED;
        emit NumberReceived(requestId, selectionId, number);

        uint256 available = gasleft();
        available = available > RESERVED_GAS ? available - RESERVED_GAS : 0;
        try IJuryAssigner(r.assigner).assignJury{gas: available}(selectionId, number) {
            r.status = Status.FINISHED;
        } catch {
            emit AssignmentFailed(requestId, selectionId);
        }
    }

    /// @notice Assign a jury whose number arrived but could not be used then. Anyone can call it
    function finishAssignment(uint256 requestId) external {
        Request storage r = requests[requestId];
        if (r.status != Status.ANSWERED) revert NothingToFinish(requestId);
        r.status = Status.FINISHED;
        IJuryAssigner(r.assigner).assignJury(r.selectionId, r.number);
    }

    function _callbackGas(uint256 callbackGas) internal pure returns (uint32) {
        if (callbackGas > MAX_CALLBACK_GAS) revert CallbackGasTooHigh(callbackGas, MAX_CALLBACK_GAS);
        return uint32(callbackGas);
    }
}
