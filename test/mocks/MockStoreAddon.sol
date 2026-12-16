// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {IStoreAddon} from "contracts/modules/interfaces/IStoreAddon.sol";

/// @notice Minimal add-on that exercises the Marketplace plug. It can misbehave inside the callback.
contract MockStoreAddon is IStoreAddon {
    enum Mode {
        OK,
        REVERT,
        BURN_GAS,
        REENTER,
        RELEASE
    }

    Marketplace public immutable store;
    StoreCatalog public immutable catalog;
    Mode public mode;
    bytes public reentryCall;
    bool public reentrySucceeded;

    uint256 public calls;
    uint256 public lastOrderId;
    uint8 public lastStatus;
    uint16 public lastRefundBps;

    constructor(Marketplace _store) {
        store = _store;
        catalog = StoreCatalog(address(_store.catalog()));
    }

    function setMode(Mode _mode) external {
        mode = _mode;
    }

    function setReentry(bytes calldata data) external {
        mode = Mode.REENTER;
        reentryCall = data;
    }

    function setAsideStock(uint256 offerId, uint256 units) external {
        catalog.setAsideStock(offerId, units);
    }

    function releaseStock(uint256 offerId, uint256 units) external {
        catalog.releaseStock(offerId, units);
    }

    function order(uint256 offerId, address buyer, bytes calldata params)
        external
        returns (uint256 orderId, uint256 listPrice)
    {
        return store.createAddonOrder(offerId, buyer, params);
    }

    function onOrderClosed(uint256 orderId, uint8 status, uint16 refundBps) external override {
        require(msg.sender == address(store), "not the store");
        if (mode == Mode.REVERT) revert("add-on is broken");
        if (mode == Mode.BURN_GAS) {
            while (true) {}
        }
        if (mode == Mode.REENTER) (reentrySucceeded,) = address(store).call(reentryCall);
        if (mode == Mode.RELEASE) {
            uint256 offerId = store.getOrder(orderId).offerId;
            catalog.releaseStock(offerId, catalog.setAside(offerId, address(this)));
        }
        calls++;
        lastOrderId = orderId;
        lastStatus = status;
        lastRefundBps = refundBps;
    }
}
