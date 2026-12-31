// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {ISafe} from "../interfaces/ISafe.sol";

/// @title SafeHandoffHelper
/// @notice Stateless delegatecall target that hands a community Safe from its admin owners to the Timelock.
/// @dev Runs in the Safe's context (`address(this)` is the Safe) through ONE guarded delegatecall in admin state.
///      The Timelock is added as owner FIRST, then every other owner is removed and the threshold ends at 1.
///      Each step re-reads the owner list, so a partially handed-off Safe converges when the call is repeated.
///      No storage of its own; one deployment per chain. Independent audit required before any mainnet deployment.
contract SafeHandoffHelper {
    address internal constant SENTINEL_OWNERS = address(0x1);

    error ZeroTimelock();
    error NotInSafeContext();

    /// @notice Ends with owners == [timelock] and threshold == 1
    function completeHandoff(address timelock) external {
        if (timelock == address(0) || timelock == SENTINEL_OWNERS) revert ZeroTimelock();
        ISafe safe = ISafe(address(this));
        // a direct call on the helper itself has no Safe behind it
        if (!_looksLikeSafe(address(this))) revert NotInSafeContext();

        if (!safe.isOwner(timelock)) {
            // keep the current threshold: the Timelock never makes a single admin more powerful
            safe.addOwnerWithThreshold(timelock, safe.getThreshold());
        }

        address[] memory owners = safe.getOwners();
        while (owners.length > 1) {
            (address prev, address other) = _firstOtherOwner(owners, timelock);
            uint256 remaining = owners.length - 1;
            uint256 threshold = safe.getThreshold();
            safe.removeOwner(prev, other, threshold > remaining ? remaining : threshold);
            // the removal changes the list and its order
            owners = safe.getOwners();
        }
        if (safe.getThreshold() != 1) safe.changeThreshold(1);
    }

    function _firstOtherOwner(address[] memory owners, address timelock)
        internal
        pure
        returns (address prev, address other)
    {
        for (uint256 i; i < owners.length; ++i) {
            if (owners[i] != timelock) {
                return (i == 0 ? SENTINEL_OWNERS : owners[i - 1], owners[i]);
            }
        }
        revert ZeroTimelock(); // unreachable: the Timelock is an owner and length > 1
    }

    function _looksLikeSafe(address target) internal view returns (bool ok) {
        (ok,) = target.staticcall(abi.encodeCall(ISafe.getThreshold, ()));
    }
}
