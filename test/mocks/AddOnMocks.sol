// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {IValuableActionAddOn} from "../../contracts/core/interfaces/IValuableActionAddOn.sol";
import {IValuableActionSBT} from "../../contracts/core/interfaces/IValuableActionSBT.sol";

/// @dev Records every notice it receives, in order
contract CountingAddOn is IValuableActionAddOn {
    struct Notice {
        bool ended;
        uint256 tokenId;
        IValuableActionSBT.TokenKind kind;
        bytes32 actionTypeId;
        address subject;
        bytes metadata;
    }

    Notice[] public notices;
    uint256 public issuedCount;
    uint256 public endedCount;

    function noticeCount() external view returns (uint256) {
        return notices.length;
    }

    function noticeAt(uint256 i) external view returns (Notice memory) {
        return notices[i];
    }

    function onSbtIssued(
        uint256 tokenId,
        IValuableActionSBT.TokenData calldata data,
        address subject,
        bytes calldata metadata
    ) external virtual {
        issuedCount++;
        notices.push(Notice(false, tokenId, data.kind, data.actionTypeId, subject, metadata));
    }

    function onSbtEnded(uint256 tokenId, IValuableActionSBT.TokenData calldata data, address subject)
        external
        virtual
    {
        endedCount++;
        notices.push(Notice(true, tokenId, data.kind, data.actionTypeId, subject, ""));
    }

    function supportsInterface(bytes4 id) public pure virtual returns (bool) {
        return id == type(IValuableActionAddOn).interfaceId || id == type(IERC165).interfaceId;
    }
}

contract RevertingAddOn is CountingAddOn {
    function onSbtIssued(uint256, IValuableActionSBT.TokenData calldata, address, bytes calldata)
        external
        pure
        override
    {
        revert("add-on failed");
    }

    function onSbtEnded(uint256, IValuableActionSBT.TokenData calldata, address) external pure override {
        revert("add-on failed");
    }
}

/// @dev Loops until its gas is gone
contract GasBurningAddOn is CountingAddOn {
    uint256 public sink;

    function onSbtIssued(uint256, IValuableActionSBT.TokenData calldata, address, bytes calldata)
        external
        override
    {
        while (true) sink++;
    }

    function onSbtEnded(uint256, IValuableActionSBT.TokenData calldata, address) external override {
        while (true) sink++;
    }
}

/// @dev Returns far more data than the SBT ever asked for
contract ReturnBombAddOn is CountingAddOn {
    function onSbtIssued(uint256, IValuableActionSBT.TokenData calldata, address, bytes calldata)
        external
        pure
        override
    {
        assembly {
            return(0, 0x100000)
        }
    }

    function onSbtEnded(uint256, IValuableActionSBT.TokenData calldata, address) external pure override {
        assembly {
            return(0, 0x100000)
        }
    }
}

/// @dev Tries to mutate the SBT from inside a notice; it holds no SBT role so the SBT must refuse
contract ReentrantAddOn is CountingAddOn {
    address public immutable sbt;
    bool public lastAttemptSucceeded;

    constructor(address sbt_) {
        sbt = sbt_;
    }

    function onSbtIssued(uint256, IValuableActionSBT.TokenData calldata, address subject, bytes calldata)
        external
        override
    {
        (bool ok,) = sbt.call(
            abi.encodeCall(IValuableActionSBT.mintPosition, (subject, bytes32("REENTER"), 1, bytes("")))
        );
        lastAttemptSucceeded = ok;
        require(ok, "reentry refused");
    }

    function onSbtEnded(uint256, IValuableActionSBT.TokenData calldata, address) external override {
        (bool ok,) = sbt.call(abi.encodeCall(IValuableActionSBT.setEndedAt, (1, 0)));
        lastAttemptSucceeded = ok;
        require(ok, "reentry refused");
    }
}

/// @dev Reports ERC-165 support for an unrelated interface only
contract NotAnAddOn is IERC165 {
    function supportsInterface(bytes4 id) external pure returns (bool) {
        return id == type(IERC165).interfaceId;
    }
}
