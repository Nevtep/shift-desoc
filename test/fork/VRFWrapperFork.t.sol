// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Vm} from "forge-std/Test.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {JuryRandomness} from "contracts/modules/JuryRandomness.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {JuryStack} from "test/mocks/JuryStack.sol";
import {MockVRFWrapper} from "test/mocks/MockVRFWrapper.sol";

interface IRealWrapper {
    function typeAndVersion() external view returns (string memory);
    function s_vrfCoordinator() external view returns (address);
    function rawFulfillRandomWords(uint256 requestId, uint256[] calldata randomWords) external;
}

contract FixedRoster {
    function getEligibleVerifiers() external pure returns (address[] memory verifiers, uint256[] memory powers) {
        verifiers = new address[](10);
        powers = new uint256[](10);
        for (uint256 i; i < 10; ++i) (verifiers[i], powers[i]) = (address(uint160(0x70000 + i)), 100);
    }
}

/// @notice Opt-in: a jury requested from the real Wrapper of Base Sepolia, on a local fork. Only the proof of the
///         oracle is replaced. Runs only with FORK_BASE_SEPOLIA_RPC set; otherwise it is skipped.
contract VRFWrapperForkTest is JuryStack {
    address internal constant WRAPPER = 0x7a1BaC17Ccc5b313516C5E16fb24f7659aA5ebed;

    function testTheRealWrapperDrawsAJury() public {
        string memory rpc = vm.envOr("FORK_BASE_SEPOLIA_RPC", string(""));
        if (bytes(rpc).length == 0) vm.skip(true);
        vm.createSelectFork(rpc);
        assertEq(block.chainid, 84532);
        IRealWrapper real = IRealWrapper(WRAPPER);
        assertEq(real.typeAndVersion(), "VRFV2PlusWrapper 1.0.0");

        _deployBase();
        _deployJury(address(new FixedRoster()));
        vrf = MockVRFWrapper(WRAPPER);
        randomness = _newRandomness(am, engagements);
        engagements.setJuryRandomness(address(randomness));
        actionId = _action(2, 3);

        vm.txGasPrice(0.01 gwei);
        uint256 price = randomness.price(engagements.juryCallbackGas(10, 3));
        assertGt(price, 0);
        assertEq(engagements.juryPrice(actionId, 0.01 gwei), price);
        vm.deal(worker, 1 ether);
        uint256 balance = WRAPPER.balance;
        vm.recordLogs();
        uint256 id = _submitPaying(1 ether);
        uint256 requestId = _requestedId();
        assertEq(worker.balance, 1 ether - price);
        assertEq(WRAPPER.balance, balance + price);

        uint256[] memory words = new uint256[](1);
        words[0] = 12345;
        vm.prank(real.s_vrfCoordinator());
        real.rawFulfillRandomWords(requestId, words);
        assertEq(_jurors(id).length, 3);
        (, JuryRandomness.Status status,,) = randomness.requests(requestId);
        assertEq(uint8(status), uint8(JuryRandomness.Status.FINISHED));

        // The coordinator accepts the most gas we allow
        am.grantRole(Roles.JURY_RANDOMNESS_CALLER_ROLE, address(this), 0);
        uint256 max = randomness.MAX_CALLBACK_GAS();
        uint256 maxPrice = randomness.price(max);
        vm.deal(address(this), maxPrice);
        randomness.request{value: maxPrice}(1, max);
    }

    function _requestedId() internal returns (uint256) {
        Vm.Log[] memory logs = vm.getRecordedLogs();
        for (uint256 i; i < logs.length; ++i) {
            if (logs[i].topics[0] == Engagements.JuryRequested.selector) return uint256(logs[i].topics[3]);
        }
        revert("nothing requested");
    }
}
