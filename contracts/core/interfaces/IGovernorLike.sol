// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

interface IGovernorLike {
    function propose(
        address[] memory t, 
        uint256[] memory v, 
        bytes[] memory c, 
        string memory d
    ) external returns (uint256);
    
    function proposeMultiChoice(
        address[][] calldata t,
        uint256[][] calldata v,
        bytes[][] calldata c,
        string calldata d
    ) external returns (uint256);
}
