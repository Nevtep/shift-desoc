// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "../libs/Errors.sol";
import {ISafe, SafeSlots} from "../interfaces/ISafe.sol";
import {ISafeTransactionGuard, ISafeModuleGuard, ISafeERC165, SafeOperation} from "../interfaces/ISafeGuards.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {IAccessManager} from "@openzeppelin/contracts/access/manager/IAccessManager.sol";
import {TreasuryAdapter} from "./TreasuryAdapter.sol";
import {Roles} from "../libs/Roles.sol";

interface IGuardParams {
    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256);
}

/// @title TreasuryPolicyGuard
/// @notice Safe v1.5.0 transaction guard AND module guard for one community treasury.
/// @dev The static policy (tokens, destinations, registered calls) is read from `TreasuryAdapter.isSafeTxAllowed`.
///      Spend limits are optional and OFF by default. Independent audit required before any mainnet deployment.
contract TreasuryPolicyGuard is ISafeTransactionGuard, ISafeModuleGuard, AccessManaged {
    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/

    error NotSafe();
    error Reentrant();
    error NotInFlight();
    error TimelockAlreadyBound();
    error GasRefundForbidden();
    error DelegateCallForbidden();
    error SelfCallForbidden();
    error ValueForbidden();
    error Paused();
    error PolicyRejected(bytes32 reason);
    error PolicyUnavailable();
    error NotPaused();
    error RepauseCooldown(uint256 availableAt);
    error CapExceeded(address token, uint256 outflow, uint256 max);
    error WindowCapExceeded(address token, uint256 windowSpent, uint256 windowCap);

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event TimelockBound(uint256 indexed communityId, address indexed timelock);
    event TreasuryPaused(uint256 indexed communityId, address indexed by, uint256 until);
    event TreasuryUnpaused(uint256 indexed communityId, address indexed by);
    event SpendExecuted(
        uint256 indexed communityId, address indexed token, uint256 amount, uint256 windowSpent, uint256 windowCap
    );

    /*//////////////////////////////////////////////////////////////
                    PARAMETERS (ParamController keys)
    //////////////////////////////////////////////////////////////*/

    /// @notice Fixed window length in seconds; unset (0) = 30 days
    bytes32 public constant KEY_WINDOW_SECONDS = keccak256("TREASURY_WINDOW_SECONDS");
    /// @notice Window cap as bps of the window-start balance; unset (0) = window limit OFF (D4)
    bytes32 public constant KEY_WINDOW_BPS = keccak256("TREASURY_WINDOW_BPS");
    uint256 public constant DEFAULT_WINDOW_SECONDS = 30 days;
    /// @notice Pause length; unset = 7 days
    bytes32 public constant KEY_PAUSE_SECONDS = keccak256("TREASURY_PAUSE_SECONDS");
    /// @notice Guardian re-pause cooldown after a pause ended or was lifted; unset = 3 days
    bytes32 public constant KEY_REPAUSE_COOLDOWN = keccak256("TREASURY_REPAUSE_COOLDOWN");
    uint256 public constant DEFAULT_PAUSE_SECONDS = 7 days;
    uint256 public constant DEFAULT_REPAUSE_COOLDOWN = 3 days;

    /// @notice Per-token absolute window cap key; value 0 = no absolute cap (window limit OFF unless bps > 0)
    function windowAbsKey(address token) public pure returns (bytes32) {
        return keccak256(abi.encode("TREASURY_WINDOW_ABS", token));
    }

    /*//////////////////////////////////////////////////////////////
                               IMMUTABLES
    //////////////////////////////////////////////////////////////*/

    address public immutable safe;
    uint256 public immutable communityId;
    TreasuryAdapter public immutable adapter;
    address public immutable paramController;
    /// @notice Stateless SafeHandoffHelper: the only delegatecall target, admin state only
    address public immutable handoffHelper;

    /*//////////////////////////////////////////////////////////////
                                 STORAGE
    //////////////////////////////////////////////////////////////*/

    /// @notice Community Timelock, bound once; zero means "admin state"
    address public timelock;
    /// @notice Outflows are blocked while `block.timestamp < pausedUntil`
    uint256 public pausedUntil;
    /// @notice Earliest instant a TREASURY_GUARDIAN may pause again (ADMIN ignores it)
    uint256 public repauseAvailableAt;
    /// @dev Shared by the transaction and module paths and both after-hooks
    bool internal _inFlight;

    struct Window {
        uint256 start;
        uint256 cap;
        uint256 spent;
    }

    struct Snap {
        address token;
        uint256 pre;
    }

    mapping(address => Window) internal _windows;
    /// @dev pre-execution balances of the tokens with an ACTIVE limit only (empty when every limit is off)
    Snap[] internal _snaps;
    address internal _approveToken;
    uint256 internal _approveAmount;

    /*//////////////////////////////////////////////////////////////
                              CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/

    constructor(
        address _safe,
        uint256 _communityId,
        address _authority,
        address _adapter,
        address _paramController,
        address _handoffHelper
    ) AccessManaged(_authority) {
        if (_safe == address(0) || _authority == address(0) || _adapter == address(0)) revert Errors.ZeroAddress();
        if (_paramController == address(0) || _handoffHelper == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        safe = _safe;
        communityId = _communityId;
        adapter = TreasuryAdapter(_adapter);
        paramController = _paramController;
        handoffHelper = _handoffHelper;
    }

    modifier onlySafe() {
        if (msg.sender != safe) revert NotSafe();
        _;
    }

    /*//////////////////////////////////////////////////////////////
                           ADMIN (ACCESS MANAGER)
    //////////////////////////////////////////////////////////////*/

    /// @notice Bind the community Timelock (once). Governance state requires owners == [timelock].
    function bindTimelock(address _timelock) external restricted {
        if (_timelock == address(0)) revert Errors.ZeroAddress();
        if (timelock != address(0)) revert TimelockAlreadyBound();
        timelock = _timelock;
        emit TimelockBound(communityId, _timelock);
    }

    /// @notice Freeze outflows. TREASURY_GUARDIAN: subject to the re-pause cooldown. ADMIN: any time.
    function pause() external {
        if (!_hasRole(0, msg.sender)) {
            if (!_hasRole(Roles.TREASURY_GUARDIAN_ROLE, msg.sender)) revert Errors.NotAuthorized(msg.sender);
            if (block.timestamp < repauseAvailableAt) revert RepauseCooldown(repauseAvailableAt);
        }
        uint256 until = block.timestamp + _paramOr(KEY_PAUSE_SECONDS, DEFAULT_PAUSE_SECONDS);
        pausedUntil = until;
        repauseAvailableAt = until + _paramOr(KEY_REPAUSE_COOLDOWN, DEFAULT_REPAUSE_COOLDOWN);
        emit TreasuryPaused(communityId, msg.sender, until);
    }

    /// @notice Lift a pause early (ADMIN only; the guardian can never unpause)
    function unpause() external restricted {
        if (block.timestamp >= pausedUntil) revert NotPaused();
        pausedUntil = block.timestamp;
        repauseAvailableAt = block.timestamp + _paramOr(KEY_REPAUSE_COOLDOWN, DEFAULT_REPAUSE_COOLDOWN);
        emit TreasuryUnpaused(communityId, msg.sender);
    }

    /*//////////////////////////////////////////////////////////////
                                 VIEWS
    //////////////////////////////////////////////////////////////*/

    /// @notice Governance state iff the Safe's only owner is the bound Timelock with threshold 1 (derived, no flag)
    function isGovernanceState() public view returns (bool) {
        address tl = timelock;
        if (tl == address(0)) return false;
        address[] memory owners = ISafe(safe).getOwners();
        return owners.length == 1 && owners[0] == tl && ISafe(safe).getThreshold() == 1;
    }

    /// @notice Window status for one token; `active == false` when no window limit applies (limits are optional)
    function windowStatus(address token)
        external
        view
        returns (bool active, uint256 windowStart, uint256 windowCap, uint256 windowSpent)
    {
        (active,) = _windowActive(token);
        Window memory w = _windows[token];
        return (active, w.start, w.cap, w.spent);
    }

    function isPaused() public view returns (bool) {
        return block.timestamp < pausedUntil;
    }

    function supportsInterface(bytes4 interfaceId) external pure override(ISafeERC165) returns (bool) {
        return interfaceId == type(ISafeTransactionGuard).interfaceId || interfaceId == type(ISafeModuleGuard).interfaceId
            || interfaceId == 0x01ffc9a7;
    }

    /*//////////////////////////////////////////////////////////////
                           TRANSACTION GUARD
    //////////////////////////////////////////////////////////////*/

    function checkTransaction(
        address to,
        uint256 value,
        bytes memory data,
        SafeOperation operation,
        uint256,
        uint256,
        uint256 gasPrice,
        address,
        address payable,
        bytes memory,
        address
    ) external override onlySafe {
        _enter();
        if (gasPrice != 0) revert GasRefundForbidden();

        if (operation == SafeOperation.DelegateCall) {
            // the only delegatecall is the stateless handoff helper, and only before the Timelock owns the Safe
            if (to != handoffHelper || isGovernanceState()) revert DelegateCallForbidden();
            return;
        }
        if (to == safe) revert SelfCallForbidden();
        _checkSpend(to, value, data, operation);
    }

    function checkAfterExecution(bytes32, bool success) external override onlySafe {
        _exit();
        _afterSpend(success);
    }

    /*//////////////////////////////////////////////////////////////
                              MODULE GUARD
    //////////////////////////////////////////////////////////////*/

    function checkModuleTransaction(address to, uint256 value, bytes memory data, SafeOperation operation, address module)
        external
        override
        onlySafe
        returns (bytes32)
    {
        _enter();
        if (operation == SafeOperation.DelegateCall) revert DelegateCallForbidden();
        if (to == safe) revert SelfCallForbidden();
        _checkSpend(to, value, data, operation);
        return keccak256(abi.encode(to, value, data, operation, module));
    }

    function checkAfterModuleExecution(bytes32, bool success) external override onlySafe {
        _exit();
        _afterSpend(success);
    }

    /*//////////////////////////////////////////////////////////////
                               INTERNALS
    //////////////////////////////////////////////////////////////*/

    function _enter() internal {
        if (_inFlight) revert Reentrant();
        _inFlight = true;
    }

    function _exit() internal {
        if (!_inFlight) revert NotInFlight();
        _inFlight = false;
    }

    /// @dev Spend path: native value never, not paused, static policy from the adapter (fail closed on revert),
    ///      then snapshots ONLY for tokens with an active limit (none when every limit is off).
    function _checkSpend(address to, uint256 value, bytes memory data, SafeOperation operation) internal {
        if (value != 0) revert ValueForbidden();
        if (block.timestamp < pausedUntil) revert Paused();
        try adapter.isSafeTxAllowed(to, value, data, operation) returns (bool ok, bytes32 reason) {
            if (!ok) revert PolicyRejected(reason);
        } catch {
            revert PolicyUnavailable();
        }
        _snapshot();
        if (data.length == 68 && bytes4(data) == IERC20.approve.selector) {
            uint256 amount;
            assembly {
                amount := mload(add(data, 68)) // 32 (length) + 4 (selector) + 32 (spender) -> amount word
            }
            _approveToken = to;
            _approveAmount = amount;
        }
    }

    function _snapshot() internal {
        address[] memory tokens;
        try adapter.allowedTokens() returns (address[] memory list) {
            tokens = list;
        } catch {
            revert PolicyUnavailable();
        }
        if (tokens.length == 0) return;
        uint256 bps = _param(KEY_WINDOW_BPS);
        for (uint256 i; i < tokens.length; ++i) {
            address t = tokens[i];
            bool active = adapter.capBps(t) > 0 || bps > 0 || _param(windowAbsKey(t)) > 0;
            if (active) _snaps.push(Snap({token: t, pre: IERC20(t).balanceOf(safe)}));
        }
    }

    function _afterSpend(bool success) internal {
        uint256 n = _snaps.length;
        address approveToken = _approveToken;
        uint256 approveAmount = _approveAmount;
        if (approveToken != address(0)) {
            delete _approveToken;
            delete _approveAmount;
        }
        if (n == 0) return;
        Snap[] memory snaps = _snaps;
        delete _snaps;
        if (!success) return;
        for (uint256 i; i < n; ++i) {
            uint256 post = IERC20(snaps[i].token).balanceOf(safe);
            uint256 outflow = snaps[i].pre > post ? snaps[i].pre - post : 0;
            uint256 charge = snaps[i].token == approveToken ? outflow + approveAmount : outflow;
            _account(snaps[i].token, snaps[i].pre, outflow, charge);
        }
    }

    function _account(address token, uint256 pre, uint256 outflow, uint256 charge) internal {
        uint256 capBps = adapter.capBps(token);
        if (capBps > 0) {
            uint256 max = (capBps * pre) / 10_000;
            if (outflow > max) revert CapExceeded(token, outflow, max);
        }
        (bool windowOn, uint256 abs) = _windowActive(token);
        if (!windowOn) {
            if (outflow > 0) emit SpendExecuted(communityId, token, outflow, 0, 0);
            return;
        }
        if (charge == 0) return;
        Window storage w = _windows[token];
        if (w.start == 0 || block.timestamp >= w.start + _windowSeconds()) {
            uint256 bps = _param(KEY_WINDOW_BPS);
            if (bps > 10_000) bps = 10_000;
            w.start = block.timestamp;
            w.spent = 0;
            w.cap = abs > 0 ? abs : (pre * bps) / 10_000;
        }
        w.spent += charge;
        if (w.spent > w.cap) revert WindowCapExceeded(token, w.spent, w.cap);
        emit SpendExecuted(communityId, token, charge, w.spent, w.cap);
    }

    function _windowActive(address token) internal view returns (bool active, uint256 abs) {
        abs = _param(windowAbsKey(token));
        active = abs > 0 || _param(KEY_WINDOW_BPS) > 0;
    }

    function _windowSeconds() internal view returns (uint256 v) {
        v = _param(KEY_WINDOW_SECONDS);
        if (v == 0) v = DEFAULT_WINDOW_SECONDS;
    }

    function _hasRole(uint64 roleId, address account) internal view returns (bool) {
        (bool member, uint32 delay) = IAccessManager(authority()).hasRole(roleId, account);
        return member && delay == 0;
    }

    /// @dev Never reverts: pause timing must work even if the ParamController is unavailable
    function _paramOr(bytes32 key, uint256 fallbackValue) internal view returns (uint256) {
        try IGuardParams(paramController).getUint256(communityId, key) returns (uint256 v) {
            return v == 0 ? fallbackValue : v;
        } catch {
            return fallbackValue;
        }
    }

    function _param(bytes32 key) internal view returns (uint256) {
        return IGuardParams(paramController).getUint256(communityId, key);
    }
}
