// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ERC20} from "@openzeppelin/contracts/token/ERC20/ERC20.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";

contract SafeTestToken is ERC20 {
    constructor() ERC20("Mock", "MCK") {}

    function mint(address to, uint256 amount) external {
        _mint(to, amount);
    }
}

interface IRouterLike {
    function withdrawTreasury(address token, uint256 amount, address to) external;
}

interface ITokenLike {
    function redeem(uint256 tokenAmount) external returns (uint256);
}

/// @notice SHI-244 T1: TreasuryAdapter Safe-path additions (static policy source for the guard).
contract TreasuryAdapterSafeTest is Test {
    AccessManager manager;
    TreasuryAdapter adapter;
    CommunityRegistry registry;
    ParamController pc;
    SafeTestToken token;

    uint256 communityId;
    address safe = address(0x5AFE);
    address timelock = address(0x71E10C4);
    address dest = address(0xBEEF);
    address router = address(0xA0075);
    address vaultAdapter = address(0xADA97E5);
    address communityToken = address(0xC0113);

    event PolicyUpdated(uint256 indexed communityId, bytes32 indexed kind, address indexed target, uint256 value);
    event GuardSet(uint256 indexed communityId, address indexed guard);

    function setUp() public {
        manager = new AccessManager(address(this));
        pc = new ParamController(address(this));
        registry = new CommunityRegistry(address(pc));
        communityId = registry.registerCommunity("c", "d", "ipfs://x", 0, address(manager));
        registry.setModuleAddress(communityId, keccak256("treasuryVault"), safe);
        vm.etch(timelock, hex"00");
        registry.setModuleAddress(communityId, keccak256("timelock"), timelock);
        registry.setModuleAddress(communityId, keccak256("paramController"), address(pc));
        adapter = new TreasuryAdapter(address(manager), address(registry), communityId);

        token = new SafeTestToken();
        token.mint(safe, 1_000 ether);
        adapter.setTokenAllowed(address(token), true);
        adapter.setDestinationAllowed(dest, true);
    }

    function _transfer(address to, uint256 amount) internal view returns (bytes memory) {
        return abi.encodeCall(IERC20.transfer, (to, amount));
    }

    /*//////////////////////////// allowedTokens ////////////////////////////*/

    function testAllowedTokensEnumeratesAndRemoves() public {
        SafeTestToken t2 = new SafeTestToken();
        adapter.setTokenAllowed(address(t2), true);
        address[] memory list = adapter.allowedTokens();
        assertEq(list.length, 2);
        assertEq(list[0], address(token));
        assertEq(list[1], address(t2));

        adapter.setTokenAllowed(address(token), false);
        list = adapter.allowedTokens();
        assertEq(list.length, 1);
        assertEq(list[0], address(t2));
        assertFalse(adapter.tokenAllowed(address(token)));

        // idempotent
        adapter.setTokenAllowed(address(token), false);
        adapter.setTokenAllowed(address(t2), true);
        assertEq(adapter.allowedTokens().length, 1);
    }

    function testAllowedTokensCapsAtSixteen() public {
        for (uint256 i = 1; i < 16; ++i) {
            adapter.setTokenAllowed(address(uint160(0x1000 + i)), true);
        }
        assertEq(adapter.allowedTokens().length, 16);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "too many tokens"));
        adapter.setTokenAllowed(address(0x9999), true);
        adapter.setTokenAllowed(address(0x1001), false);
        adapter.setTokenAllowed(address(0x9999), true);
        assertEq(adapter.allowedTokens().length, 16);
    }

    /*//////////////////////////// setCallAllowed ////////////////////////////*/

    function testSetCallAllowedEmitsAndIsRestricted() public {
        bytes4 sel = ITokenLike.redeem.selector;
        vm.expectEmit(true, true, true, true);
        emit PolicyUpdated(communityId, bytes32("CALL"), communityToken, (uint256(uint32(sel)) << 1) | 1);
        adapter.setCallAllowed(communityToken, sel, true);
        assertTrue(adapter.callAllowed(communityToken, sel));

        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, address(0xBAD)));
        adapter.setCallAllowed(communityToken, sel, false);

        adapter.setCallAllowed(communityToken, sel, false);
        assertFalse(adapter.callAllowed(communityToken, sel));
    }

    function testSetCallAllowedRejectsForbiddenTargets() public {
        bytes4 sel = bytes4(0x12345678);
        address[6] memory forbidden = [safe, address(adapter), address(manager), timelock, address(pc), address(0)];
        for (uint256 i; i < forbidden.length; ++i) {
            vm.expectRevert();
            adapter.setCallAllowed(forbidden[i], sel, true);
        }
        adapter.setGuard(address(0x6A4D));
        vm.expectRevert();
        adapter.setCallAllowed(address(0x6A4D), sel, true);
    }

    function testSetCallAllowedRejectsErc20Selectors() public {
        bytes4[4] memory sels = [
            IERC20.transfer.selector,
            IERC20.transferFrom.selector,
            IERC20.approve.selector,
            bytes4(keccak256("increaseAllowance(address,uint256)"))
        ];
        for (uint256 i; i < sels.length; ++i) {
            vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "selector has a dedicated shape"));
            adapter.setCallAllowed(communityToken, sels[i], true);
        }
    }

    /*//////////////////////////// isSafeTxAllowed ////////////////////////////*/

    function testTransferAllowedWhenCapOff() public view {
        // capBps == 0 means "per-tx limit off" on the Safe path (D4)
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(address(token), 0, _transfer(dest, 1_000 ether), SafeOperation.Call);
        assertTrue(ok);
        assertEq(reason, adapter.REASON_OK());
    }

    function testValidateSpendCapZeroMatchesSafePath() public view {
        // SHI-294 S4 changed validateSpend deliberately: cap 0 = no per-tx cap, same as the Safe path
        (bool ok, bytes32 reason) = adapter.validateSpend(address(token), dest, 1 ether);
        assertTrue(ok);
        assertEq(reason, adapter.REASON_OK());
    }

    function testTransferRespectsCapWhenOn() public {
        adapter.setCapBps(address(token), 1_000); // 10% of 1000 = 100
        (bool ok,) = adapter.isSafeTxAllowed(address(token), 0, _transfer(dest, 100 ether), SafeOperation.Call);
        assertTrue(ok);
        bytes32 reason;
        (ok, reason) = adapter.isSafeTxAllowed(address(token), 0, _transfer(dest, 100 ether + 1), SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, adapter.REASON_AMOUNT_EXCEEDS_CAP());
    }

    function testTransferRejections() public {
        bytes32 reason;
        bool ok;
        (ok, reason) = adapter.isSafeTxAllowed(address(token), 0, _transfer(address(0xD00D), 1), SafeOperation.Call);
        assertEq(reason, adapter.REASON_DEST_NOT_ALLOWED());
        SafeTestToken other = new SafeTestToken();
        (ok, reason) = adapter.isSafeTxAllowed(address(other), 0, _transfer(dest, 1), SafeOperation.Call);
        assertEq(reason, adapter.REASON_TOKEN_NOT_ALLOWED());
        (ok, reason) = adapter.isSafeTxAllowed(address(token), 1, _transfer(dest, 1), SafeOperation.Call);
        assertEq(reason, bytes32("VALUE_NOT_ZERO"));
        (ok, reason) = adapter.isSafeTxAllowed(address(token), 0, _transfer(dest, 1), SafeOperation.DelegateCall);
        assertEq(reason, bytes32("OP_NOT_CALL"));
        (ok, reason) = adapter.isSafeTxAllowed(address(token), 0, hex"a9059c", SafeOperation.Call);
        assertEq(reason, bytes32("BAD_CALLDATA"));
        (ok, reason) = adapter.isSafeTxAllowed(address(token), 0, abi.encodePacked(_transfer(dest, 1), hex"00"), SafeOperation.Call);
        assertEq(reason, bytes32("BAD_CALLDATA"));
        // transferFrom and NFT-like selectors are never allowed
        (ok, reason) = adapter.isSafeTxAllowed(
            address(token), 0, abi.encodeCall(IERC20.transferFrom, (safe, dest, 1)), SafeOperation.Call
        );
        assertEq(reason, bytes32("CALL_NOT_ALLOWED"));
        assertFalse(ok);
    }

    function testRejectsWhenTreasuryNotSet() public {
        uint256 id2 = registry.registerCommunity("c2", "d", "ipfs://y", 0, address(new AccessManager(address(this))));
        TreasuryAdapter a2 = new TreasuryAdapter(address(manager), address(registry), id2);
        (bool ok, bytes32 reason) = a2.isSafeTxAllowed(address(token), 0, _transfer(dest, 1), SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, a2.REASON_TREASURY_NOT_SET());
    }

    function testApproveToAllowedTargetOnly() public {
        bytes memory approveVault = abi.encodeCall(IERC20.approve, (vaultAdapter, 5 ether));
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(address(token), 0, approveVault, SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, adapter.REASON_ADAPTER_NOT_ALLOWED());

        adapter.setVaultAdapterAllowed(vaultAdapter, true);
        (ok,) = adapter.isSafeTxAllowed(address(token), 0, approveVault, SafeOperation.Call);
        assertTrue(ok);

        // target registered through setCallAllowed also qualifies
        adapter.setCallAllowed(router, IRouterLike.withdrawTreasury.selector, true);
        (ok,) = adapter.isSafeTxAllowed(
            address(token), 0, abi.encodeCall(IERC20.approve, (router, 1 ether)), SafeOperation.Call
        );
        assertTrue(ok);

        // cap on: approval amount bounded by maxSpendPerTx
        adapter.setCapBps(address(token), 100); // 10 ether
        (ok, reason) = adapter.isSafeTxAllowed(
            address(token), 0, abi.encodeCall(IERC20.approve, (vaultAdapter, 11 ether)), SafeOperation.Call
        );
        assertFalse(ok);
        assertEq(reason, adapter.REASON_AMOUNT_EXCEEDS_CAP());

        // approve on a non-allowed token and permit-style calls are rejected
        SafeTestToken other = new SafeTestToken();
        (ok, reason) = adapter.isSafeTxAllowed(
            address(other), 0, abi.encodeCall(IERC20.approve, (vaultAdapter, 1)), SafeOperation.Call
        );
        assertEq(reason, adapter.REASON_TOKEN_NOT_ALLOWED());
        (ok, reason) = adapter.isSafeTxAllowed(
            address(token), 0, abi.encodeWithSignature("increaseAllowance(address,uint256)", vaultAdapter, 1), SafeOperation.Call
        );
        assertEq(reason, bytes32("CALL_NOT_ALLOWED"));
    }

    function testRouterWithdrawOnlyToSafe() public {
        bytes4 sel = IRouterLike.withdrawTreasury.selector;
        bytes memory good = abi.encodeCall(IRouterLike.withdrawTreasury, (address(token), 5 ether, safe));
        bytes memory bad = abi.encodeCall(IRouterLike.withdrawTreasury, (address(token), 5 ether, dest));
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(router, 0, good, SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, bytes32("CALL_NOT_ALLOWED"));

        adapter.setCallAllowed(router, sel, true);
        (ok,) = adapter.isSafeTxAllowed(router, 0, good, SafeOperation.Call);
        assertTrue(ok);
        (ok, reason) = adapter.isSafeTxAllowed(router, 0, bad, SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, bytes32("ROUTER_TO_NOT_SAFE"));
    }

    function testRegisteredCallRedeemAllowedWithZeroValueOnly() public {
        bytes4 sel = ITokenLike.redeem.selector;
        bytes memory data = abi.encodeCall(ITokenLike.redeem, (3 ether));
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(communityToken, 0, data, SafeOperation.Call);
        assertFalse(ok);
        adapter.setCallAllowed(communityToken, sel, true);
        (ok,) = adapter.isSafeTxAllowed(communityToken, 0, data, SafeOperation.Call);
        assertTrue(ok);
        (ok, reason) = adapter.isSafeTxAllowed(communityToken, 1, data, SafeOperation.Call);
        assertEq(reason, bytes32("VALUE_NOT_ZERO"));
        (ok, reason) = adapter.isSafeTxAllowed(communityToken, 0, data, SafeOperation.DelegateCall);
        assertEq(reason, bytes32("OP_NOT_CALL"));
        // a different selector on the same target stays rejected
        (ok, reason) = adapter.isSafeTxAllowed(communityToken, 0, hex"deadbeef", SafeOperation.Call);
        assertEq(reason, bytes32("CALL_NOT_ALLOWED"));
    }

    /// @notice SHI-352: an allowed token only moves through transfer and approve, whatever was set first.
    function testRegisteredCallIsRefusedOnceItsTargetIsAnAllowedToken() public {
        bytes4 sel = ITokenLike.redeem.selector;
        bytes memory data = abi.encodeCall(ITokenLike.redeem, (3 ether));
        bytes memory expected = abi.encodeWithSelector(Errors.InvalidInput.selector, "token calls not allowed");

        // token first: the call cannot be registered
        vm.expectRevert(expected);
        adapter.setCallAllowed(address(token), sel, true);

        // call first: it stops working when the target becomes a token, and works again when it stops being one
        adapter.setCallAllowed(communityToken, sel, true);
        adapter.setTokenAllowed(communityToken, true);
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(communityToken, 0, data, SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, adapter.REASON_CALL_NOT_ALLOWED());
        (ok,) = adapter.isSafeTxAllowed(communityToken, 0, _transfer(dest, 1), SafeOperation.Call);
        assertTrue(ok);
        adapter.setTokenAllowed(communityToken, false);
        (ok,) = adapter.isSafeTxAllowed(communityToken, 0, data, SafeOperation.Call);
        assertTrue(ok);
    }

    function testForbiddenTargetStaysBlockedEvenIfRegisteredBeforeRewire() public {
        // register while safe is something else, then rewire the registry so target == safe: static check blocks it
        address later = address(0x1A7E4);
        bytes4 sel = bytes4(0x12345678);
        adapter.setCallAllowed(later, sel, true);
        registry.setModuleAddress(communityId, keccak256("treasuryVault"), later);
        (bool ok, bytes32 reason) = adapter.isSafeTxAllowed(later, 0, abi.encodePacked(sel), SafeOperation.Call);
        assertFalse(ok);
        assertEq(reason, bytes32("CALL_NOT_ALLOWED"));
    }

    /*//////////////////////////// builders / guard ////////////////////////////*/

    function testBuildSafeExecTxUsesTimelockPreValidatedSignature() public view {
        bytes memory inner = _transfer(dest, 10 ether);
        (address target, uint256 value, bytes memory data) = adapter.buildSafeExecTx(address(token), 0, inner);
        assertEq(target, safe);
        assertEq(value, 0);
        bytes memory sig = abi.encodePacked(bytes32(uint256(uint160(timelock))), bytes32(0), uint8(1));
        bytes memory expected = abi.encodeCall(
            ISafe.execTransaction,
            (address(token), 0, inner, SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), sig)
        );
        assertEq(data, expected);
    }

    function testBuildSafeExecTxForExplicitOwner() public view {
        address owner = address(0xA11CE);
        bytes memory inner = _transfer(dest, 10 ether);
        (address target,, bytes memory data) = adapter.buildSafeExecTxFor(owner, address(token), 0, inner);
        assertEq(target, safe);
        bytes memory sig = abi.encodePacked(bytes32(uint256(uint160(owner))), bytes32(0), uint8(1));
        assertEq(
            data,
            abi.encodeCall(
                ISafe.execTransaction,
                (address(token), 0, inner, SafeOperation.Call, 0, 0, 0, address(0), payable(address(0)), sig)
            )
        );
    }

    function testBuildSafeExecTxRevertsWithReason() public {
        vm.expectRevert(abi.encodeWithSelector(TreasuryAdapter.TxValidationFailed.selector, adapter.REASON_DEST_NOT_ALLOWED()));
        adapter.buildSafeExecTx(address(token), 0, _transfer(address(0xD00D), 1));
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        adapter.buildSafeExecTxFor(address(0), address(token), 0, _transfer(dest, 1));
    }

    function testBuildSafeExecTxRevertsWhenTimelockNotBound() public {
        // the registry no longer accepts clearing a module: use a community that never registered a timelock
        uint256 id2 = registry.registerCommunity("c2", "d", "ipfs://y", 0, address(new AccessManager(address(this))));
        registry.setModuleAddress(id2, keccak256("treasuryVault"), safe);
        TreasuryAdapter a = new TreasuryAdapter(address(manager), address(registry), id2);
        a.setTokenAllowed(address(token), true);
        a.setDestinationAllowed(dest, true);
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        a.buildSafeExecTx(address(token), 0, _transfer(dest, 1));
    }

    function testGuardSetOnceByAdmin() public {
        assertEq(adapter.guard(), address(0));
        vm.expectEmit(true, true, false, true);
        emit GuardSet(communityId, address(0x6A4D));
        adapter.setGuard(address(0x6A4D));
        assertEq(adapter.guard(), address(0x6A4D));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "guard already set"));
        adapter.setGuard(address(0x6A4E));
        TreasuryAdapter fresh = new TreasuryAdapter(address(manager), address(registry), communityId);
        vm.expectRevert(abi.encodeWithSelector(Errors.ZeroAddress.selector));
        fresh.setGuard(address(0));
        vm.prank(address(0xBAD));
        vm.expectRevert(abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, address(0xBAD)));
        adapter.setGuard(address(0x6A4F));
    }
}
