// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {EIP712} from "@openzeppelin/contracts/utils/cryptography/EIP712.sol";
import {Nonces} from "@openzeppelin/contracts/utils/Nonces.sol";
import {SignatureChecker} from "@openzeppelin/contracts/utils/cryptography/SignatureChecker.sol";
import {CompatibilityFallbackHandler} from
    "@safe-global/safe-smart-account/contracts/handler/CompatibilityFallbackHandler.sol";
import {ISafe as SafeISafe} from "@safe-global/safe-smart-account/contracts/interfaces/ISafe.sol";
import {SafeHarness} from "./SafeHarness.sol";

/// @dev Like USDC (FiatTokenV2_2): `permit(..., bytes signature)` validates contract signers through EIP-1271.
contract PermitToken is ERC20, EIP712, Nonces {
    constructor() ERC20("Permit", "PRM") EIP712("Permit", "1") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }

    function DOMAIN_SEPARATOR() external view returns (bytes32) {
        return _domainSeparatorV4();
    }

    function permit(address owner, address spender, uint256 value, uint256 deadline, bytes calldata signature) external {
        require(block.timestamp <= deadline, "expired");
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                owner,
                spender,
                value,
                _useNonce(owner),
                deadline
            )
        );
        require(SignatureChecker.isValidSignatureNow(owner, _hashTypedDataV4(structHash), signature), "bad sig");
        _approve(owner, spender, value);
    }
}

/// @notice SHI-244 review finding 1: signature-based approvals (ERC-2612 permit through EIP-1271) never pass through
///         `execTransaction`, so a guard cannot see them. The treasury Safe must therefore expose NO EIP-1271.
contract TreasuryGuard1271Test is Test {
    SafeHarness harness;
    PermitToken token;
    address owner;
    uint256 ownerKey;
    address attacker = makeAddr("attacker");

    function setUp() public {
        harness = new SafeHarness();
        token = new PermitToken();
        (owner, ownerKey) = makeAddrAndKey("owner");
    }

    function _permitDigest(address safe, uint256 amount, uint256 deadline) internal view returns (bytes32) {
        bytes32 structHash = keccak256(
            abi.encode(
                keccak256("Permit(address owner,address spender,uint256 value,uint256 nonce,uint256 deadline)"),
                safe,
                attacker,
                amount,
                token.nonces(safe),
                deadline
            )
        );
        return keccak256(abi.encodePacked("\x19\x01", token.DOMAIN_SEPARATOR(), structHash));
    }

    function _signedPermit(address safe, address handler, uint256 amount) internal view returns (bytes memory sig) {
        bytes32 digest = _permitDigest(safe, amount, type(uint256).max);
        bytes32 messageHash = CompatibilityFallbackHandler(handler).getMessageHashForSafe(
            SafeISafe(payable(safe)), abi.encode(digest)
        );
        (uint8 v, bytes32 r, bytes32 s) = vm.sign(ownerKey, messageHash);
        sig = abi.encodePacked(r, s, v);
    }

    function _owners() internal view returns (address[] memory o) {
        o = new address[](1);
        o[0] = owner;
    }

    /// @dev Evidence: with the CompatibilityFallbackHandler an owner signature drains through permit, no guard involved.
    function testCompatibilityHandlerWouldAllowPermitDrain() public {
        address safe = harness.createSafeWith(_owners(), 1, 1, address(harness.fallbackHandler()));
        token.mint(safe, 100 ether);
        bytes memory sig = _signedPermit(safe, address(harness.fallbackHandler()), 100 ether);
        token.permit(safe, attacker, 100 ether, type(uint256).max, sig);
        assertEq(token.allowance(safe, attacker), 100 ether, "approval created without execTransaction");
    }

    /// @dev The treasury Safe uses the token-callback-only handler: the same signature is useless.
    function testTreasurySafeHasNoEip1271AndPermitFails() public {
        address safe = harness.createSafe(_owners(), 1, 2);
        token.mint(safe, 100 ether);
        bytes memory sig = _signedPermit(safe, address(harness.fallbackHandler()), 100 ether);
        vm.expectRevert();
        token.permit(safe, attacker, 100 ether, type(uint256).max, sig);
        assertEq(token.allowance(safe, attacker), 0);
    }

    function testTreasurySafeStillAcceptsTokenCallbacks() public {
        address safe = harness.createSafe(_owners(), 1, 3);
        (bool ok, bytes memory ret) =
            safe.call(abi.encodeWithSignature("onERC721Received(address,address,uint256,bytes)", owner, owner, 1, ""));
        assertTrue(ok);
        assertEq(bytes4(ret), bytes4(0x150b7a02));
    }
}
