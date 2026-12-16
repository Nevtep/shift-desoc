// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {IValuableActionSBT} from "../core/interfaces/IValuableActionSBT.sol";

/// @notice Position check shared by the modules that act on position holders
library Positions {
    /// @dev True if `holder` owns `tokenId` and it is an open POSITION of `roleTypeId` in `communityId`
    function holds(address sbt, uint256 tokenId, address holder, bytes32 roleTypeId, uint256 communityId)
        internal
        view
        returns (bool)
    {
        if (IERC721(sbt).ownerOf(tokenId) != holder) return false;
        IValuableActionSBT.TokenData memory data = IValuableActionSBT(sbt).getTokenData(tokenId);
        return data.kind == IValuableActionSBT.TokenKind.POSITION && data.roleTypeId == roleTypeId
            && data.communityId == communityId && data.endedAt == 0;
    }
}
