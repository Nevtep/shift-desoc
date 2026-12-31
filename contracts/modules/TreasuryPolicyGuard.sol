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
    error HandoffInvalid();
    error NotAnnounced();
    error AlreadyAnnounced();
    error AdminOpTooEarly(uint256 eta);
    error AdminOpExpired(uint256 eta);
    error NotTimelockSender();
    error ModuleNotAllowed(address module);
    error ZeroGuard();
    error InvariantViolated(bytes32 what);
    error NotPaused();
    error ModuleEnabled(address module);
    error RepauseCooldown(uint256 availableAt);
    error CapExceeded(address token, uint256 outflow, uint256 max);
    error WindowCapExceeded(address token, uint256 windowSpent, uint256 windowCap);

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/

    event TimelockBound(uint256 indexed communityId, address indexed timelock);
    event AdminOpAnnounced(uint256 indexed communityId, bytes32 indexed opHash, uint256 eta);
    event AdminOpCancelled(uint256 indexed communityId, bytes32 indexed opHash);
    event AdminOpExecuted(uint256 indexed communityId, bytes32 indexed opHash);
    event AllowedModuleSet(uint256 indexed communityId, address indexed module, bool allowed);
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
    /// @notice Delay between announcing an admin operation and executing it (both states); unset = 2 days
    bytes32 public constant KEY_ADMIN_DELAY = keccak256("TREASURY_ADMIN_DELAY");
    uint256 public constant DEFAULT_ADMIN_DELAY = 2 days;
    /// @notice An announced operation can be executed from `eta` until `eta + ADMIN_GRACE`
    uint256 public constant ADMIN_GRACE = 14 days;
    /// @dev SafeHandoffHelper.completeHandoff(address)
    bytes4 internal constant HANDOFF_SELECTOR = bytes4(keccak256("completeHandoff(address)"));
    uint256 public constant DEFAULT_PAUSE_SECONDS = 7 days;
    uint256 public constant DEFAULT_REPAUSE_COOLDOWN = 3 days;
    /// @dev Parameter bounds: a zero or absurd value can neither disable the delay nor overflow/brick the guard
    uint256 public constant MIN_TIMING = 1 hours;
    uint256 public constant MAX_ADMIN_DELAY = 30 days;
    uint256 public constant MAX_PAUSE = 14 days;
    uint256 public constant MAX_COOLDOWN = 30 days;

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
    /// @notice Runtime code hash the helper must have (pinned at construction, re-checked before the delegatecall)
    bytes32 public immutable handoffHelperCodehash;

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

    /// @notice Announced admin operations: opHash => eta (0 = none)
    mapping(bytes32 => uint256) public adminOpEta;
    mapping(address => bool) public allowedModules;

    // post-invariant snapshot of the Safe configuration taken before every transaction
    bytes32 internal _preOwners;
    bytes32 internal _preFallback;
    bytes32 internal _preGuard;
    bytes32 internal _preModuleGuard;
    /// @dev announced op being executed; consumed in the after-hook only when the Safe call succeeded
    bytes32 internal _pendingOp;
    /// @dev aspects the current transaction is allowed to change (announced op / handoff)
    uint8 internal _mask;
    uint8 internal constant M_OWNERS = 1;
    uint8 internal constant M_GUARD = 2;
    uint8 internal constant M_MODULE_GUARD = 4;
    uint8 internal constant M_FALLBACK = 8;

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
        address _handoffHelper,
        bytes32 _handoffHelperCodehash
    ) AccessManaged(_authority) {
        if (_safe == address(0) || _authority == address(0) || _adapter == address(0)) revert Errors.ZeroAddress();
        if (_paramController == address(0) || _handoffHelper == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        safe = _safe;
        communityId = _communityId;
        adapter = TreasuryAdapter(_adapter);
        paramController = _paramController;
        // the delegatecall target is a trust root: it must carry the audited code before the guard exists
        if (_handoffHelper.codehash != _handoffHelperCodehash || _handoffHelperCodehash == bytes32(0)) {
            revert HandoffInvalid();
        }
        handoffHelper = _handoffHelper;
        handoffHelperCodehash = _handoffHelperCodehash;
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
        // must be the community Timelock recorded in the registry (once-only, so a wrong value cannot be fixed)
        if (adapter.communityRegistry().getCommunityModules(communityId).timelock != _timelock) {
            revert Errors.InvalidInput("timelock is not the registry timelock");
        }
        timelock = _timelock;
        emit TimelockBound(communityId, _timelock);
    }

    /// @notice Announce an admin operation on the Safe (self-call). Executable after the delay, within the grace.
    function announceAdminOp(bytes32 opHash) external restricted {
        uint256 current = adminOpEta[opHash];
        if (current != 0 && block.timestamp <= current + ADMIN_GRACE) revert AlreadyAnnounced();
        uint256 eta = block.timestamp + _paramClamped(KEY_ADMIN_DELAY, DEFAULT_ADMIN_DELAY, MIN_TIMING, MAX_ADMIN_DELAY);
        adminOpEta[opHash] = eta;
        emit AdminOpAnnounced(communityId, opHash, eta);
    }

    function cancelAdminOp(bytes32 opHash) external restricted {
        if (adminOpEta[opHash] == 0) revert NotAnnounced();
        delete adminOpEta[opHash];
        emit AdminOpCancelled(communityId, opHash);
    }

    /// @notice Allow-list a module; it still needs an announced `enableModule` on the Safe
    function setAllowedModule(address module, bool allowed) external restricted {
        if (module == address(0)) revert Errors.ZeroAddress();
        // de-listing an enabled module would fail the post-invariant of every spend
        if (!allowed && ISafe(safe).isModuleEnabled(module)) revert ModuleEnabled(module);
        allowedModules[module] = allowed;
        emit AllowedModuleSet(communityId, module, allowed);
    }

    /// @notice Hash to announce for a Safe self-call
    function adminOpHash(address to, uint256 value, bytes memory data, SafeOperation operation)
        public
        pure
        returns (bytes32)
    {
        return keccak256(abi.encode(to, value, data, operation));
    }

    /// @notice Freeze outflows. TREASURY_GUARDIAN: subject to the re-pause cooldown. ADMIN: any time.
    function pause() external {
        if (!_hasRole(0, msg.sender)) {
            if (!_hasRole(Roles.TREASURY_GUARDIAN_ROLE, msg.sender)) revert Errors.NotAuthorized(msg.sender);
            if (block.timestamp < repauseAvailableAt) revert RepauseCooldown(repauseAvailableAt);
        }
        uint256 until = block.timestamp + _paramClamped(KEY_PAUSE_SECONDS, DEFAULT_PAUSE_SECONDS, MIN_TIMING, MAX_PAUSE);
        // a pause never shortens an active one (an ADMIN pause cannot be used to cut a longer pause short)
        if (until < pausedUntil) until = pausedUntil;
        pausedUntil = until;
        repauseAvailableAt = until + _paramClamped(KEY_REPAUSE_COOLDOWN, DEFAULT_REPAUSE_COOLDOWN, MIN_TIMING, MAX_COOLDOWN);
        emit TreasuryPaused(communityId, msg.sender, until);
    }

    /// @notice Lift a pause early (ADMIN only; the guardian can never unpause)
    function unpause() external restricted {
        if (block.timestamp >= pausedUntil) revert NotPaused();
        pausedUntil = block.timestamp;
        repauseAvailableAt = block.timestamp + _paramClamped(KEY_REPAUSE_COOLDOWN, DEFAULT_REPAUSE_COOLDOWN, MIN_TIMING, MAX_COOLDOWN);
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
        address msgSender
    ) external override onlySafe {
        _enter();
        if (gasPrice != 0) revert GasRefundForbidden();
        _takeSnapshot();

        if (operation == SafeOperation.DelegateCall) {
            // the only delegatecall is the stateless handoff helper, and only before the Timelock owns the Safe
            if (to != handoffHelper || isGovernanceState()) revert DelegateCallForbidden();
            if (to.codehash != handoffHelperCodehash) revert HandoffInvalid();
            // exactly `completeHandoff(<bound timelock>)`: the helper can only ever hand the Safe to the Timelock
            if (
                value != 0 || timelock == address(0) || data.length != 36
                    || bytes4(data) != HANDOFF_SELECTOR || _firstAddressArg(data) != timelock
            ) revert HandoffInvalid();
            _mask = M_OWNERS;
            return;
        }
        if (to == safe) {
            _checkAdminOp(to, value, data, operation, msgSender);
            return;
        }
        _mask = 0;
        _checkSpend(to, value, data, operation);
    }

    function checkAfterExecution(bytes32, bool success) external override onlySafe {
        _exit();
        _checkInvariants();
        bytes32 op = _pendingOp;
        if (op != bytes32(0)) {
            _pendingOp = bytes32(0);
            if (success) {
                delete adminOpEta[op];
                emit AdminOpExecuted(communityId, op);
            }
        }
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
        _takeSnapshot();
        _mask = 0;
        // a module that is not (or no longer) allow-listed can never spend, whatever the Safe still has enabled
        if (!allowedModules[module]) revert ModuleNotAllowed(module);
        if (operation == SafeOperation.DelegateCall) revert DelegateCallForbidden();
        if (to == safe) revert SelfCallForbidden();
        _checkSpend(to, value, data, operation);
        return keccak256(abi.encode(to, value, data, operation, module));
    }

    function checkAfterModuleExecution(bytes32, bool success) external override onlySafe {
        _exit();
        _checkInvariants();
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

    /// @dev Admin ops (self-calls): only the nine Safe configuration selectors, only announced, only after the
    ///      delay and within the grace. Reads NO external contract besides the Safe itself (never bricks recovery).
    function _checkAdminOp(address to, uint256 value, bytes memory data, SafeOperation operation, address msgSender)
        internal
    {
        if (value != 0) revert ValueForbidden();
        if (data.length < 4) revert SelfCallForbidden();
        bytes4 sel = bytes4(data);
        uint8 mask;
        if (sel == ISafe.setGuard.selector) mask = M_GUARD;
        else if (sel == ISafe.setModuleGuard.selector) mask = M_MODULE_GUARD;
        else if (sel == ISafe.setFallbackHandler.selector) mask = M_FALLBACK;
        else if (
            sel == ISafe.swapOwner.selector || sel == ISafe.removeOwner.selector
                || sel == ISafe.addOwnerWithThreshold.selector || sel == ISafe.changeThreshold.selector
        ) mask = M_OWNERS;
        else if (sel != ISafe.enableModule.selector && sel != ISafe.disableModule.selector) revert SelfCallForbidden();

        bytes32 h = adminOpHash(to, value, data, operation);
        uint256 eta = adminOpEta[h];
        if (eta == 0) revert NotAnnounced();
        if (block.timestamp < eta) revert AdminOpTooEarly(eta);
        if (block.timestamp > eta + ADMIN_GRACE) revert AdminOpExpired(eta);
        _pendingOp = h;
        if (isGovernanceState() && msgSender != timelock) revert NotTimelockSender();

        if (sel == ISafe.enableModule.selector || sel == ISafe.setGuard.selector || sel == ISafe.setModuleGuard.selector)
        {
            address arg = _firstAddressArg(data);
            if (sel == ISafe.enableModule.selector) {
                if (!allowedModules[arg]) revert ModuleNotAllowed(arg);
            } else if (arg == address(0)) {
                revert ZeroGuard();
            }
        }
        _mask = mask;
    }

    function _firstAddressArg(bytes memory data) internal pure returns (address arg) {
        if (data.length < 36) revert SelfCallForbidden();
        assembly {
            arg := and(mload(add(data, 36)), 0xffffffffffffffffffffffffffffffffffffffff)
        }
    }

    function _takeSnapshot() internal {
        ISafe s = ISafe(safe);
        _preOwners = keccak256(abi.encode(s.getOwners(), s.getThreshold()));
        _preFallback = bytes32(s.getStorageAt(uint256(SafeSlots.FALLBACK_HANDLER), 1));
        _preGuard = bytes32(s.getStorageAt(uint256(SafeSlots.GUARD), 1));
        _preModuleGuard = bytes32(s.getStorageAt(uint256(SafeSlots.MODULE_GUARD), 1));
    }

    /// @dev Post-invariants read only the Safe: configuration unchanged unless an announced op allowed it,
    ///      and every enabled module is allow-listed.
    function _checkInvariants() internal view {
        ISafe s = ISafe(safe);
        uint8 mask = _mask;
        if (mask & M_OWNERS == 0 && keccak256(abi.encode(s.getOwners(), s.getThreshold())) != _preOwners) {
            revert InvariantViolated("OWNERS");
        }
        if (mask & M_FALLBACK == 0 && bytes32(s.getStorageAt(uint256(SafeSlots.FALLBACK_HANDLER), 1)) != _preFallback) {
            revert InvariantViolated("FALLBACK");
        }
        if (mask & M_GUARD == 0 && bytes32(s.getStorageAt(uint256(SafeSlots.GUARD), 1)) != _preGuard) {
            revert InvariantViolated("GUARD");
        }
        if (
            mask & M_MODULE_GUARD == 0
                && bytes32(s.getStorageAt(uint256(SafeSlots.MODULE_GUARD), 1)) != _preModuleGuard
        ) revert InvariantViolated("MODULE_GUARD");

        address cursor = address(1);
        for (uint256 page; page < 16; ++page) {
            (address[] memory mods, address next) = s.getModulesPaginated(cursor, 32);
            for (uint256 i; i < mods.length; ++i) {
                if (!allowedModules[mods[i]]) revert InvariantViolated("MODULES");
            }
            if (next == address(1) || next == address(0)) return;
            cursor = next;
        }
        // more modules than the scan can cover: fail closed instead of trusting the unscanned tail
        revert InvariantViolated("MODULES_UNSCANNED");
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

    /// @dev Like `_paramOr`, clamped to [min, max]
    function _paramClamped(bytes32 key, uint256 fallbackValue, uint256 min, uint256 max) internal view returns (uint256 v) {
        v = _paramOr(key, fallbackValue);
        if (v < min) v = min;
        else if (v > max) v = max;
    }

    function _param(bytes32 key) internal view returns (uint256) {
        return IGuardParams(paramController).getUint256(communityId, key);
    }
}
