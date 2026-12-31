// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {ERC165Checker} from "@openzeppelin/contracts/utils/introspection/ERC165Checker.sol";
import {Errors} from "../libs/Errors.sol";
import {IShiftAddon} from "./interfaces/IShiftAddon.sol";

/// @title SBTAddons
/// @notice The add-ons of a community and how they are told about its SBTs
/// @dev Add-ons run inside the issuing transaction, so governance reviews each one before adding it
abstract contract SBTAddons is AccessManaged {
    uint256 public constant MAX_ADDONS = 4;
    /// @notice Gas each add-on gets per notice
    uint256 public constant ADDON_GAS = 200_000;
    /// @dev Left to make the call itself, on top of what the add-on gets
    uint256 private constant CALL_OVERHEAD = 10_000;

    address[] private _addons;

    event AddonAdded(address indexed addon);
    event AddonRemoved(address indexed addon);
    /// @notice An add-on did not process a notice; `notice` is the selector of the IShiftAddon function
    event AddonCallFailed(address indexed addon, uint256 indexed tokenId, bytes4 notice);

    /// @notice The transaction does not carry the gas an add-on is entitled to
    error NotEnoughGasForAddons();

    /// @notice Register an add-on (governance/admin only)
    function addAddon(address addon) external restricted {
        if (!ERC165Checker.supportsInterface(addon, type(IShiftAddon).interfaceId)) {
            revert Errors.InvalidInput("Not an add-on");
        }
        uint256 count = _addons.length;
        if (count == MAX_ADDONS) revert Errors.InvalidInput("Too many add-ons");
        for (uint256 i = 0; i < count; i++) {
            if (_addons[i] == addon) revert Errors.InvalidInput("Already added");
        }
        _addons.push(addon);
        emit AddonAdded(addon);
    }

    /// @notice Stop telling an add-on about SBTs (governance/admin only)
    function removeAddon(address addon) external restricted {
        uint256 count = _addons.length;
        for (uint256 i = 0; i < count; i++) {
            if (_addons[i] != addon) continue;
            _addons[i] = _addons[count - 1];
            _addons.pop();
            emit AddonRemoved(addon);
            return;
        }
        revert Errors.InvalidInput("Unknown add-on");
    }

    function addons() external view returns (address[] memory) {
        return _addons;
    }

    function _notifyIssued(uint256 tokenId, address subject) internal {
        _notify(IShiftAddon.onTokenIssued.selector, tokenId, subject);
    }

    function _notifyEnded(uint256 tokenId, address subject) internal {
        _notify(IShiftAddon.onTokenEnded.selector, tokenId, subject);
    }

    function _notify(bytes4 notice, uint256 tokenId, address subject) private {
        address[] memory list = _addons;
        if (list.length == 0) return;
        bytes memory data = abi.encodeWithSelector(notice, tokenId, subject);
        for (uint256 i = 0; i < list.length; i++) {
            address addon = list[i];
            // A call gets at most 63/64 of the gas left. Without this check the sender could starve an add-on
            if ((gasleft() * 63) / 64 < ADDON_GAS + CALL_OVERHEAD) revert NotEnoughGasForAddons();
            uint256 budget = ADDON_GAS;
            // A call to an address that lost its code succeeds without doing anything
            bool ok = addon.code.length != 0;
            if (ok) {
                // Solidity's call would copy whatever the add-on returns, at this contract's cost
                assembly ("memory-safe") {
                    ok := call(budget, addon, 0, add(data, 0x20), mload(data), 0, 0)
                }
            }
            if (!ok) emit AddonCallFailed(addon, tokenId, notice);
        }
    }
}
