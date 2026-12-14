// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {Errors} from "../libs/Errors.sol";
import {CommunityRegistry} from "./CommunityRegistry.sol";
import {ISafe} from "../interfaces/ISafe.sol";
import {SafeOperation} from "../interfaces/ISafeGuards.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title TreasuryAdapter
/// @notice Policy + Safe transaction builder for community treasuries
/// @dev Does not custody funds or execute transfers; returns Safe-ready payloads only
contract TreasuryAdapter is AccessManaged, Pausable {

    uint256 public immutable communityId;

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event PolicyUpdated(uint256 indexed communityId, bytes32 indexed kind, address indexed target, uint256 value);
    event GuardSet(uint256 indexed communityId, address indexed guard);

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    error TxValidationFailed(bytes32 reason);

    /*//////////////////////////////////////////////////////////////
                               CONSTANTS
    //////////////////////////////////////////////////////////////*/

    bytes32 public constant REASON_OK = bytes32("OK");
    bytes32 public constant REASON_TREASURY_NOT_SET = bytes32("TREASURY_NOT_SET");
    bytes32 public constant REASON_TOKEN_NOT_ALLOWED = bytes32("TOKEN_NOT_ALLOWED");
    bytes32 public constant REASON_DEST_NOT_ALLOWED = bytes32("DEST_NOT_ALLOWED");
    bytes32 public constant REASON_ADAPTER_NOT_ALLOWED = bytes32("ADAPTER_NOT_ALLOWED");
    bytes32 public constant REASON_CAP_NOT_SET = bytes32("CAP_NOT_SET");
    bytes32 public constant REASON_AMOUNT_EXCEEDS_CAP = bytes32("AMOUNT_EXCEEDS_CAP");
    bytes32 public constant REASON_VALUE_NOT_ZERO = bytes32("VALUE_NOT_ZERO");
    bytes32 public constant REASON_OP_NOT_CALL = bytes32("OP_NOT_CALL");
    bytes32 public constant REASON_BAD_CALLDATA = bytes32("BAD_CALLDATA");
    bytes32 public constant REASON_CALL_NOT_ALLOWED = bytes32("CALL_NOT_ALLOWED");
    bytes32 public constant REASON_ROUTER_TO_NOT_SAFE = bytes32("ROUTER_TO_NOT_SAFE");

    /// @dev increaseAllowance(address,uint256): rejected via setCallAllowed (permit-style approvals never allowed)
    bytes4 internal constant INCREASE_ALLOWANCE = bytes4(keccak256("increaseAllowance(address,uint256)"));
    /// @dev RevenueRouter.withdrawTreasury(address,uint256,address)
    bytes4 internal constant WITHDRAW_TREASURY = bytes4(keccak256("withdrawTreasury(address,uint256,address)"));

    /*//////////////////////////////////////////////////////////////
                               STORAGE
    //////////////////////////////////////////////////////////////*/

    CommunityRegistry public immutable communityRegistry;

    mapping(address => bool) internal _tokenAllowed;
    mapping(address => bool) internal _destinationAllowed;
    mapping(address => bool) internal _vaultAdapterAllowed;
    /// @dev Advisory per-tx cap in bps of the vault balance; 0 = no per-tx cap (limits are optional, off by default).
    mapping(address => uint16) internal _capBps;

    /// @notice Maximum number of simultaneously allowed tokens (bounds the guard's accounting loop)
    uint256 public constant MAX_ALLOWED_TOKENS = 16;

    /// @notice TreasuryPolicyGuard of this community's Safe (set once, discovery for indexers)
    address public guard;

    address[] internal _allowedTokens;
    mapping(address => uint256) internal _tokenIndex; // 1-based index in _allowedTokens, 0 = absent
    mapping(address => mapping(bytes4 => bool)) internal _callAllowed;
    mapping(address => uint256) internal _callTargetCount; // allowed selectors per target

    /*//////////////////////////////////////////////////////////////
                              CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/

    constructor(address manager, address _communityRegistry, uint256 _communityId) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_communityRegistry == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        communityRegistry = CommunityRegistry(_communityRegistry);
        communityId = _communityId;
    }

    /*//////////////////////////////////////////////////////////////
                             ADMIN ACTIONS
    //////////////////////////////////////////////////////////////*/

    function setTokenAllowed(address token, bool allowed) external restricted {
        if (token == address(0)) revert Errors.ZeroAddress();
        _tokenAllowed[token] = allowed;
        _syncTokenList(token, allowed);
        emit PolicyUpdated(communityId, bytes32("TOKEN"), token, allowed ? 1 : 0);
    }

    function setDestinationAllowed(address target, bool allowed) external restricted {
        if (target == address(0)) revert Errors.ZeroAddress();
        _destinationAllowed[target] = allowed;
        emit PolicyUpdated(communityId, bytes32("DEST"), target, allowed ? 1 : 0);
    }

    function setVaultAdapterAllowed(address adapter, bool allowed) external restricted {
        if (adapter == address(0)) revert Errors.ZeroAddress();
        _vaultAdapterAllowed[adapter] = allowed;
        emit PolicyUpdated(communityId, bytes32("ADAPTER"), adapter, allowed ? 1 : 0);
    }

    function setCapBps(address token, uint16 capBpsValue) external restricted {
        if (token == address(0)) revert Errors.ZeroAddress();
        if (capBpsValue > 10_000) revert Errors.InvalidInput("cap too high");
        _capBps[token] = capBpsValue;
        emit PolicyUpdated(communityId, bytes32("CAP_BPS"), token, capBpsValue);
    }

    /// @notice Register (or clear) an exact `(target, selector)` call the Safe may execute (value 0, Call).
    /// @dev Every allowlisted target is trusted with whatever funds it can pull from the Safe.
    function setCallAllowed(address target, bytes4 selector, bool allowed) external restricted {
        if (target == address(0)) revert Errors.ZeroAddress();
        if (allowed) {
            if (_isForbiddenTarget(target, communityRegistry.getCommunityModules(communityId))) {
                revert Errors.InvalidInput("forbidden target");
            }
            if (
                selector == IERC20.transfer.selector || selector == IERC20.transferFrom.selector
                    || selector == IERC20.approve.selector || selector == INCREASE_ALLOWANCE
            ) revert Errors.InvalidInput("selector has a dedicated shape");
            // an allowed token may only be called through its explicit redeem path (no mint/burn/permit/hooks)
            if (_tokenAllowed[target] && selector != IRedeemLike.redeem.selector) {
                revert Errors.InvalidInput("token call must be redeem");
            }
        }
        if (_callAllowed[target][selector] != allowed) {
            _callAllowed[target][selector] = allowed;
            if (allowed) ++_callTargetCount[target];
            else --_callTargetCount[target];
        }
        emit PolicyUpdated(communityId, bytes32("CALL"), target, (uint256(uint32(selector)) << 1) | (allowed ? 1 : 0));
    }

    /// @notice Register the community's TreasuryPolicyGuard (once)
    function setGuard(address newGuard) external restricted {
        if (newGuard == address(0)) revert Errors.ZeroAddress();
        if (guard != address(0)) revert Errors.InvalidInput("guard already set");
        guard = newGuard;
        emit GuardSet(communityId, newGuard);
    }

    /*//////////////////////////////////////////////////////////////
                          VIEW HELPERS
    //////////////////////////////////////////////////////////////*/

    function maxSpendPerTx(address token) public view returns (uint256) {
        address treasuryVault = _getTreasuryVault();
        uint16 cap = _capBps[token];
        if (treasuryVault == address(0) || cap == 0) return 0;
        uint256 balance = IERC20(token).balanceOf(treasuryVault);
        return (balance * cap) / 10_000;
    }

    /// @notice Advisory validation of a payload built through this adapter. Nothing forces a Safe to use the
    ///         builders: spending is enforced by TreasuryPolicyGuard (SHI-244). `capBps == 0` means no per-tx cap
    ///         (limits are optional and off by default); `REASON_CAP_NOT_SET` is kept in the ABI but never returned.
    function validateSpend(address token, address to, uint256 amount) public view returns (bool ok, bytes32 reason) {
        if (paused()) return (false, "PAUSED");
        address treasuryVault = _getTreasuryVault();
        if (treasuryVault == address(0)) return (false, REASON_TREASURY_NOT_SET);
        if (!_tokenAllowed[token]) return (false, REASON_TOKEN_NOT_ALLOWED);
        if (!_destinationAllowed[to]) return (false, REASON_DEST_NOT_ALLOWED);
        if (_capBps[token] != 0 && amount > maxSpendPerTx(token)) return (false, REASON_AMOUNT_EXCEEDS_CAP);
        return (true, REASON_OK);
    }

    /// @notice Tokens currently allowed (at most MAX_ALLOWED_TOKENS)
    function allowedTokens() external view returns (address[] memory) {
        return _allowedTokens;
    }

    function callAllowed(address target, bytes4 selector) external view returns (bool) {
        return _callAllowed[target][selector];
    }

    /// @notice Static policy for a Safe transaction, read by TreasuryPolicyGuard and by the Manager simulation.
    /// @dev capBps == 0 means "per-tx limit off" here (validateSpend keeps CAP_NOT_SET). Allows exactly:
    ///      ERC20 transfer to an allowed destination, ERC20 approve to an allowed target,
    ///      RevenueRouter.withdrawTreasury to the Safe, and calls registered by setCallAllowed.
    function isSafeTxAllowed(address to, uint256 value, bytes calldata data, SafeOperation operation)
        public
        view
        returns (bool ok, bytes32 reason)
    {
        CommunityRegistry.ModuleAddresses memory modules = communityRegistry.getCommunityModules(communityId);
        address vault = modules.treasuryVault;
        if (vault == address(0)) return (false, REASON_TREASURY_NOT_SET);
        if (value != 0) return (false, REASON_VALUE_NOT_ZERO);
        if (operation != SafeOperation.Call) return (false, REASON_OP_NOT_CALL);
        if (data.length < 4) return (false, REASON_BAD_CALLDATA);

        bytes4 sel = bytes4(data[:4]);
        if (sel == IERC20.transfer.selector) return _checkTransfer(to, data);
        if (sel == IERC20.approve.selector) return _checkApprove(to, data);
        if (_isForbiddenTarget(to, modules) || !_callAllowed[to][sel]) return (false, REASON_CALL_NOT_ALLOWED);
        if (sel == WITHDRAW_TREASURY) {
            if (data.length != 100) return (false, REASON_BAD_CALLDATA);
            uint256 receiver = uint256(bytes32(data[68:100]));
            if (receiver != uint256(uint160(vault))) return (false, REASON_ROUTER_TO_NOT_SAFE);
        }
        return (true, REASON_OK);
    }

    /*//////////////////////////////////////////////////////////////
                          TX BUILDERS
    //////////////////////////////////////////////////////////////*/

    function buildERC20TransferTx(address token, address to, uint256 amount)
        external
        view
        whenNotPaused returns (address target, uint256 value, bytes memory data)
    {
        (bool ok, bytes32 reason) = validateSpend(token, to, amount);
        if (!ok) revert TxValidationFailed(reason);
        target = token;
        value = 0;
        data = abi.encodeCall(IERC20.transfer, (to, amount));
    }

    /// @notice Calldata for `CommunityToken.redeem(tokenAmount)` to be executed by the Safe (reserve-only token).
    function buildCommunityTokenRedeemTx(uint256 tokenAmount)
        external
        view
        returns (address target, uint256 value, bytes memory data)
    {
        CommunityRegistry.ModuleAddresses memory m = communityRegistry.getCommunityModules(communityId);
        if (m.treasuryVault == address(0)) revert TxValidationFailed(REASON_TREASURY_NOT_SET);
        if (m.communityToken == address(0) || !_tokenAllowed[m.communityToken]) {
            revert TxValidationFailed(REASON_TOKEN_NOT_ALLOWED);
        }
        target = m.communityToken;
        value = 0;
        data = abi.encodeCall(IRedeemLike.redeem, (tokenAmount));
    }

    /// @notice Calldata for `RevenueRouter.withdrawTreasury(token, amount, vault)`; `to` is fixed to the Safe.
    function buildRouterTreasuryWithdrawTx(address router, address token, uint256 amount)
        external
        view
        returns (address target, uint256 value, bytes memory data)
    {
        address vault = _getTreasuryVault();
        if (vault == address(0)) revert TxValidationFailed(REASON_TREASURY_NOT_SET);
        if (!_tokenAllowed[token]) revert TxValidationFailed(REASON_TOKEN_NOT_ALLOWED);
        if (!_destinationAllowed[router]) revert TxValidationFailed(REASON_DEST_NOT_ALLOWED);
        target = router;
        value = 0;
        data = abi.encodeCall(IRouterWithdrawLike.withdrawTreasury, (token, amount, vault));
    }

    /// @notice Safe `execTransaction` payload for the Timelock (sole owner, threshold 1, pre-validated signature)
    function buildSafeExecTx(address to, uint256 value, bytes calldata data)
        external
        view
        returns (address target, uint256 v, bytes memory out)
    {
        address timelock = communityRegistry.getCommunityModules(communityId).timelock;
        if (timelock == address(0)) revert Errors.ZeroAddress();
        return _buildSafeExecTx(timelock, to, value, data);
    }

    /// @notice Same as `buildSafeExecTx` for an explicit owner (admin-managed state signs with an admin owner)
    function buildSafeExecTxFor(address owner, address to, uint256 value, bytes calldata data)
        external
        view
        returns (address target, uint256 v, bytes memory out)
    {
        if (owner == address(0)) revert Errors.ZeroAddress();
        return _buildSafeExecTx(owner, to, value, data);
    }

    /// @notice Build calldata to add or top-up a bounty in RequestHub (no funds move here)
    function buildSetRequestBountyTx(address requestHub, uint256 requestId, address token, uint256 amount)
        external
        view
        whenNotPaused returns (address target, uint256 value, bytes memory data)
    {
        if (!_tokenAllowed[token]) revert TxValidationFailed(REASON_TOKEN_NOT_ALLOWED);
        if (!_destinationAllowed[requestHub]) revert TxValidationFailed(REASON_DEST_NOT_ALLOWED);
        if (_getTreasuryVault() == address(0)) revert TxValidationFailed(REASON_TREASURY_NOT_SET);
        target = requestHub;
        value = 0;
        data = abi.encodeCall(RequestHubLike.addBounty, (requestId, token, amount));
    }

    function buildVaultDepositTx(address adapter, address token, uint256 amount, bytes calldata params)
        external
        view
        whenNotPaused returns (address target, uint256 value, bytes memory data)
    {
        _validateAdapter(adapter);
        (bool ok, bytes32 reason) = validateSpend(token, adapter, amount);
        if (!ok) revert TxValidationFailed(reason);
        target = adapter;
        value = 0;
        data = abi.encodeCall(IInvestmentVaultAdapter.deposit, (token, amount, params));
    }

    function buildVaultWithdrawTx(
        address adapter,
        address token,
        uint256 amount,
        address to,
        bytes calldata params
    ) external view whenNotPaused returns (address target, uint256 value, bytes memory data) {
        _validateAdapter(adapter);
        // destination allowlist applies to receiver of withdrawn funds
        (bool ok, bytes32 reason) = validateSpend(token, to, amount);
        if (!ok) revert TxValidationFailed(reason);
        target = adapter;
        value = 0;
        data = abi.encodeCall(IInvestmentVaultAdapter.withdraw, (token, amount, to, params));
    }

    /*//////////////////////////////////////////////////////////////
                          INTERNAL HELPERS
    //////////////////////////////////////////////////////////////*/
    function _buildSafeExecTx(address owner, address to, uint256 value, bytes calldata data)
        internal
        view
        returns (address target, uint256 v, bytes memory out)
    {
        (bool ok, bytes32 reason) = isSafeTxAllowed(to, value, data, SafeOperation.Call);
        if (!ok) revert TxValidationFailed(reason);
        target = _getTreasuryVault();
        v = 0;
        out = abi.encodeCall(
            ISafe.execTransaction,
            (
                to,
                value,
                data,
                SafeOperation.Call,
                0,
                0,
                0,
                address(0),
                payable(address(0)),
                abi.encodePacked(bytes32(uint256(uint160(owner))), bytes32(0), uint8(1))
            )
        );
    }

    function _checkTransfer(address token, bytes calldata data) internal view returns (bool, bytes32) {
        if (data.length != 68) return (false, REASON_BAD_CALLDATA);
        if (!_tokenAllowed[token]) return (false, REASON_TOKEN_NOT_ALLOWED);
        uint256 recipient = uint256(bytes32(data[4:36]));
        if (recipient >> 160 != 0) return (false, REASON_BAD_CALLDATA);
        if (!_destinationAllowed[address(uint160(recipient))]) return (false, REASON_DEST_NOT_ALLOWED);
        return _checkCap(token, uint256(bytes32(data[36:68])));
    }

    function _checkApprove(address token, bytes calldata data) internal view returns (bool, bytes32) {
        if (data.length != 68) return (false, REASON_BAD_CALLDATA);
        if (!_tokenAllowed[token]) return (false, REASON_TOKEN_NOT_ALLOWED);
        uint256 spender = uint256(bytes32(data[4:36]));
        if (spender >> 160 != 0) return (false, REASON_BAD_CALLDATA);
        address s = address(uint160(spender));
        if (!_vaultAdapterAllowed[s] && _callTargetCount[s] == 0) return (false, REASON_ADAPTER_NOT_ALLOWED);
        return _checkCap(token, uint256(bytes32(data[36:68])));
    }

    function _checkCap(address token, uint256 amount) internal view returns (bool, bytes32) {
        if (_capBps[token] != 0 && amount > maxSpendPerTx(token)) return (false, REASON_AMOUNT_EXCEEDS_CAP);
        return (true, REASON_OK);
    }

    function _isForbiddenTarget(address target, CommunityRegistry.ModuleAddresses memory m)
        internal
        view
        returns (bool)
    {
        // also forbidden from the start (before setGuard): the registry, the Governor and the guard's helper
        return target == address(0) || target == m.treasuryVault || target == guard || target == address(this)
            || target == authority() || target == m.timelock || target == m.paramController
            || target == address(communityRegistry) || target == m.governor
            || (guard != address(0) && target == TreasuryPolicyGuardLike(guard).handoffHelper());
    }

    function _syncTokenList(address token, bool allowed) internal {
        uint256 idx = _tokenIndex[token];
        if (allowed && idx == 0) {
            if (_allowedTokens.length >= MAX_ALLOWED_TOKENS) revert Errors.InvalidInput("too many tokens");
            _allowedTokens.push(token);
            _tokenIndex[token] = _allowedTokens.length;
        } else if (!allowed && idx != 0) {
            address last = _allowedTokens[_allowedTokens.length - 1];
            _allowedTokens[idx - 1] = last;
            _tokenIndex[last] = idx;
            _allowedTokens.pop();
            delete _tokenIndex[token];
        }
    }

    function _getTreasuryVault() internal view returns (address) {
        return communityRegistry.getCommunityModules(communityId).treasuryVault;
    }

    function _validateAdapter(address adapter) internal view {
        if (!_vaultAdapterAllowed[adapter]) revert TxValidationFailed(REASON_ADAPTER_NOT_ALLOWED);
    }

    function tokenAllowed(address token) external view returns (bool) {
        return _tokenAllowed[token];
    }

    function destinationAllowed(address destination) external view returns (bool) {
        return _destinationAllowed[destination];
    }

    function vaultAdapterAllowed(address adapter) external view returns (bool) {
        return _vaultAdapterAllowed[adapter];
    }

    function capBps(address token) external view returns (uint16) {
        return _capBps[token];
    }

    // ============ Circuit breaker (SHI-284) ============

    /// @notice Stop the fund-moving entry points of this module (restricted: governance, or the admin in Admin-managed mode)
    function pause() external restricted {
        _pause();
    }

    /// @notice Resume the module
    function unpause() external restricted {
        _unpause();
    }
}

interface TreasuryPolicyGuardLike {
    function handoffHelper() external view returns (address);
}

interface IRedeemLike {
    function redeem(uint256 tokenAmount) external returns (uint256);
}

interface IRouterWithdrawLike {
    function withdrawTreasury(address token, uint256 amount, address to) external;
}

interface RequestHubLike {
    function addBounty(uint256 requestId, address token, uint256 amount) external;
}

interface IInvestmentVaultAdapter {
    function deposit(address token, uint256 amount, bytes calldata params) external returns (bytes memory result);
    function withdraw(address token, uint256 amount, address to, bytes calldata params) external returns (bytes memory result);
}
