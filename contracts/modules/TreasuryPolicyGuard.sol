// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "../libs/Errors.sol";
import {ISafe, SafeSlots} from "../interfaces/ISafe.sol";
import {ISafeTransactionGuard, ISafeModuleGuard, ISafeERC165, SafeOperation} from "../interfaces/ISafeGuards.sol";
import {TreasuryAdapter} from "./TreasuryAdapter.sol";

/// @title TreasuryPolicyGuard
/// @notice Safe v1.5.0 transaction guard AND module guard for one community treasury.
/// @dev The static policy (tokens, destinations, registered calls) is read from `TreasuryAdapter.isSafeTxAllowed`.
///      Spend limits are optional and OFF by default. Independent audit required before any mainnet deployment.
contract TreasuryPolicyGuard is ISafeTransactionGuard, ISafeModuleGuard, AccessManaged {
    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    error NotSafe();
    error Reentrant();
    error NotInFlight();
    error TimelockAlreadyBound();
    error GasRefundForbidden();
    error DelegateCallForbidden();
    error SelfCallForbidden();
    error ValueForbidden();
    error Paused();
    error PolicyRejected(bytes32 reason);
    error PolicyUnavailable();

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event TimelockBound(uint256 indexed communityId, address indexed timelock);

    /*//////////////////////////////////////////////////////////////
                               IMMUTABLES
    //////////////////////////////////////////////////////////////*/

    address public immutable safe;
    uint256 public immutable communityId;
    TreasuryAdapter public immutable adapter;
    address public immutable paramController;
    /// @notice Stateless SafeHandoffHelper: the only delegatecall target, admin state only
    address public immutable handoffHelper;

    /*//////////////////////////////////////////////////////////////
                                 STORAGE
    //////////////////////////////////////////////////////////////*/

    /// @notice Community Timelock, bound once; zero means "admin state"
    address public timelock;
    /// @notice Outflows are blocked while `block.timestamp < pausedUntil`
    uint256 public pausedUntil;
    /// @dev Shared by the transaction and module paths and both after-hooks
    bool internal _inFlight;

    /*//////////////////////////////////////////////////////////////
                              CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/

    constructor(
        address _safe,
        uint256 _communityId,
        address _authority,
        address _adapter,
        address _paramController,
        address _handoffHelper
    ) AccessManaged(_authority) {
        if (_safe == address(0) || _authority == address(0) || _adapter == address(0)) revert Errors.ZeroAddress();
        if (_paramController == address(0) || _handoffHelper == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        safe = _safe;
        communityId = _communityId;
        adapter = TreasuryAdapter(_adapter);
        paramController = _paramController;
        handoffHelper = _handoffHelper;
    }

    modifier onlySafe() {
        if (msg.sender != safe) revert NotSafe();
        _;
    }

    /*//////////////////////////////////////////////////////////////
                           ADMIN (ACCESS MANAGER)
    //////////////////////////////////////////////////////////////*/

    /// @notice Bind the community Timelock (once). Governance state requires owners == [timelock].
    function bindTimelock(address _timelock) external restricted {
        if (_timelock == address(0)) revert Errors.ZeroAddress();
        if (timelock != address(0)) revert TimelockAlreadyBound();
        timelock = _timelock;
        emit TimelockBound(communityId, _timelock);
    }

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @notice Governance state iff the Safe's only owner is the bound Timelock with threshold 1 (derived, no flag)
    function isGovernanceState() public view returns (bool) {
        address tl = timelock;
        if (tl == address(0)) return false;
        address[] memory owners = ISafe(safe).getOwners();
        return owners.length == 1 && owners[0] == tl && ISafe(safe).getThreshold() == 1;
    }

    function isPaused() public view returns (bool) {
        return block.timestamp < pausedUntil;
    }

    function supportsInterface(bytes4 interfaceId) external pure override(ISafeERC165) returns (bool) {
        return interfaceId == type(ISafeTransactionGuard).interfaceId || interfaceId == type(ISafeModuleGuard).interfaceId
            || interfaceId == 0x01ffc9a7;
    }

    /*//////////////////////////////////////////////////////////////
                           TRANSACTION GUARD
    //////////////////////////////////////////////////////////////*/

    function checkTransaction(
        address to,
        uint256 value,
        bytes memory data,
        SafeOperation operation,
        uint256,
        uint256,
        uint256 gasPrice,
        address,
        address payable,
        bytes memory,
        address
    ) external override onlySafe {
        _enter();
        if (gasPrice != 0) revert GasRefundForbidden();

        if (operation == SafeOperation.DelegateCall) {
            // the only delegatecall is the stateless handoff helper, and only before the Timelock owns the Safe
            if (to != handoffHelper || isGovernanceState()) revert DelegateCallForbidden();
            return;
        }
        if (to == safe) revert SelfCallForbidden();
        _checkSpend(to, value, data, operation);
    }

    function checkAfterExecution(bytes32, bool) external override onlySafe {
        _exit();
    }

    /*//////////////////////////////////////////////////////////////
                              MODULE GUARD
    //////////////////////////////////////////////////////////////*/

    function checkModuleTransaction(address to, uint256 value, bytes memory data, SafeOperation operation, address module)
        external
        override
        onlySafe
        returns (bytes32)
    {
        _enter();
        if (operation == SafeOperation.DelegateCall) revert DelegateCallForbidden();
        if (to == safe) revert SelfCallForbidden();
        _checkSpend(to, value, data, operation);
        return keccak256(abi.encode(to, value, data, operation, module));
    }

    function checkAfterModuleExecution(bytes32, bool) external override onlySafe {
        _exit();
    }

    /*//////////////////////////////////////////////////////////////
                               INTERNALS
    //////////////////////////////////////////////////////////////*/

    function _enter() internal {
        if (_inFlight) revert Reentrant();
        _inFlight = true;
    }

    function _exit() internal {
        if (!_inFlight) revert NotInFlight();
        _inFlight = false;
    }

    /// @dev Spend path: native value never, not paused, static policy from the adapter (fail closed on revert)
    function _checkSpend(address to, uint256 value, bytes memory data, SafeOperation operation) internal view {
        if (value != 0) revert ValueForbidden();
        if (block.timestamp < pausedUntil) revert Paused();
        try adapter.isSafeTxAllowed(to, value, data, operation) returns (bool ok, bytes32 reason) {
            if (!ok) revert PolicyRejected(reason);
        } catch {
            revert PolicyUnavailable();
        }
    }
}
