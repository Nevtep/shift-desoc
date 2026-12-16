// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {SafeCast} from "@openzeppelin/contracts/utils/math/SafeCast.sol";

import {Errors} from "contracts/libs/Errors.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {IRationCredit} from "contracts/modules/interfaces/IRationCredit.sol";
import {IRationPoolSource} from "contracts/modules/interfaces/IRationPoolSource.sol";
import {IRationWeights} from "contracts/modules/interfaces/IRationWeights.sol";

/// @title RationCredit
/// @notice Non-transferable, unbacked, expiring credit (6 decimals) that each period splits a pool
///         among workers by ration-weight points. It is not a token transfer surface on purpose:
///         there is no transfer, approve or allowance.
/// @dev Period `p` starts at its boundary; weights and stock are read as of that timestamp
///      (inclusive), so claims and the pool lock require `block.timestamp > start`.
///      Credits are stamped with their period and live in a ring of RING slots per account, so
///      every loop is bounded by MAX_CARRYOVER + 1 and expiry never needs a holder iteration.
contract RationCredit is IRationCredit, AccessManaged {
    /*//////////////////////////////////////////////////////////////
                                 TYPES
    //////////////////////////////////////////////////////////////*/
    struct Schedule {
        uint48 anchor;
        uint32 length;
        uint64 firstPeriod;
    }

    struct Period {
        uint128 pool;
        uint16 ratioBps;
        uint8 carryover;
        bool locked;
    }

    struct Lot {
        uint64 stamp;
        uint64 expiry; // last period in which it can be spent
        uint128 amount;
    }

    struct Part {
        uint64 stamp;
        uint128 amount;
    }

    struct Receipt {
        address owner;
        Part[] parts; // oldest stamp first
    }

    struct MemberClaim {
        uint64 period;
        uint96 weight;
        uint96 totalWeight;
    }

    /*//////////////////////////////////////////////////////////////
                                 EVENTS
    //////////////////////////////////////////////////////////////*/
    event RationEnabledSet(bool enabled);
    event PeriodScheduleSet(uint64 indexed firstPeriod, uint48 anchor, uint32 length);
    event PoolSourceSet(address indexed source);
    event PeriodLocked(uint64 indexed period, uint128 pool, uint16 ratioBps, uint8 carryover);
    event Claimed(
        address indexed member,
        uint64 indexed period,
        uint256 amount,
        uint256 weight,
        uint256 totalWeight,
        uint256[] tokenIds
    );
    /// @notice One per period stamp consumed by a spend
    event Spent(uint256 indexed receiptId, address indexed member, uint64 stamp, uint256 amount);
    /// @notice One per period stamp returned; `expired` means nothing was re-credited
    event Refunded(
        uint256 indexed receiptId,
        address indexed member,
        uint64 stamp,
        uint256 amount,
        bool expired
    );
    /// @notice Expired credits burned when their slot was touched
    event Expired(address indexed member, uint64 stamp, uint256 amount);

    /*//////////////////////////////////////////////////////////////
                                 ERRORS
    //////////////////////////////////////////////////////////////*/
    error RationDisabled();
    error PeriodNotStarted();
    error PoolSourceNotSet();
    error NothingToClaim();
    error TokenNotActive(uint256 tokenId);
    error TokenAlreadyClaimed(uint256 tokenId);

    /*//////////////////////////////////////////////////////////////
                                CONSTANTS
    //////////////////////////////////////////////////////////////*/
    string public constant name = "Shift Ration Credit";
    string public constant symbol = "RATION";
    uint8 public constant decimals = 6;
    uint256 public constant MAX_CARRYOVER = 12;
    uint256 private constant RING = MAX_CARRYOVER + 1;
    uint32 public constant MIN_PERIOD_LENGTH = 1 days;
    uint32 public constant MAX_PERIOD_LENGTH = 366 days;

    ParamController public immutable paramController;
    IRationWeights public immutable weights;
    ValuableActionSBT public immutable sbt;
    uint256 public immutable communityId;

    /*//////////////////////////////////////////////////////////////
                                 STORAGE
    //////////////////////////////////////////////////////////////*/
    bool public rationEnabled;
    IRationPoolSource public poolSource;
    uint256 public nextReceiptId = 1;

    Schedule[] private _schedule;
    mapping(uint64 => Period) private _periods;
    mapping(uint256 => uint64) private _claimedUpTo; // tokenId => last claimed period + 1
    mapping(address => MemberClaim) private _memberClaim;
    mapping(address => uint256) private _liveSlots; // bit i set when slot i holds credits
    mapping(address => mapping(uint256 => Lot)) private _lots;
    mapping(uint256 => Receipt) private _receipts;

    constructor(address manager, address params, address weights_, uint256 communityId_)
        AccessManaged(manager)
    {
        if (manager == address(0) || params == address(0) || weights_ == address(0)) {
            revert Errors.ZeroAddress();
        }
        if (communityId_ == 0) revert Errors.InvalidInput("Invalid communityId");
        paramController = ParamController(params);
        weights = IRationWeights(weights_);
        sbt = ValuableActionSBT(IRationWeights(weights_).sbt());
        communityId = communityId_;
    }

    /*//////////////////////////////////////////////////////////////
                                 CONFIG
    //////////////////////////////////////////////////////////////*/
    function setPoolSource(address source) external restricted {
        if (source == address(0)) revert Errors.ZeroAddress();
        poolSource = IRationPoolSource(source);
        emit PoolSourceSet(source);
    }

    /// @notice Turn ration on for the first time; period 0 starts now
    function activate(uint32 periodLength) external restricted {
        if (_schedule.length != 0) revert Errors.InvalidInput("Already activated");
        _checkLength(periodLength);
        _schedule.push(Schedule(uint48(block.timestamp), periodLength, 0));
        rationEnabled = true;
        emit PeriodScheduleSet(0, uint48(block.timestamp), periodLength);
        emit RationEnabledSet(true);
    }

    /// @notice Pause or resume claims and spends after activation; periods keep running on time
    function setEnabled(bool enabled) external restricted {
        if (_schedule.length == 0) revert Errors.InvalidInput("Not activated");
        rationEnabled = enabled;
        emit RationEnabledSet(enabled);
    }

    /// @notice Change the period length from the next boundary on
    function setPeriodLength(uint32 periodLength) external restricted {
        _checkLength(periodLength);
        (uint64 index,, uint48 end) = currentPeriod();
        if (_schedule[_schedule.length - 1].anchor > block.timestamp) _schedule.pop();
        _schedule.push(Schedule(end, periodLength, index + 1));
        emit PeriodScheduleSet(index + 1, end, periodLength);
    }

    /*//////////////////////////////////////////////////////////////
                                PERIODS
    //////////////////////////////////////////////////////////////*/
    /// @notice Current period and its [start, end) bounds; reverts before activation
    function currentPeriod() public view returns (uint64 index, uint48 start, uint48 end) {
        uint256 i = _schedule.length;
        if (i == 0) revert RationDisabled();
        Schedule memory s = _schedule[--i];
        // at most one entry (the last) can still be in the future
        if (s.anchor > block.timestamp) s = _schedule[i - 1];
        uint256 elapsed = (block.timestamp - s.anchor) / s.length;
        index = s.firstPeriod + uint64(elapsed);
        start = s.anchor + uint48(elapsed * s.length);
        end = start + s.length;
    }

    function periodInfo(uint64 period)
        external
        view
        returns (uint128 pool, uint16 ratioBps, uint8 carryover, bool locked)
    {
        Period storage p = _periods[period];
        return (p.pool, p.ratioBps, p.carryover, p.locked);
    }

    /// @notice Lock the current period's pool, ratio and carryover (permissionless, first touch wins)
    function lockCurrentPeriod() external returns (uint64 period, uint128 pool) {
        if (!rationEnabled) revert RationDisabled();
        uint48 start;
        (period, start,) = currentPeriod();
        if (block.timestamp <= start) revert PeriodNotStarted();
        pool = _lock(period, start).pool;
    }

    function _lock(uint64 period, uint48 start) private returns (Period memory p) {
        p = _periods[period];
        if (p.locked) return p;
        if (address(poolSource) == address(0)) revert PoolSourceNotSet();

        uint256 ratio = paramController.getUint256(communityId, paramController.RATION_RATIO_BPS());
        uint256 carry =
            paramController.getUint256(communityId, paramController.RATION_CARRYOVER_PERIODS());
        uint256 pool = poolSource.eligibleStockValueAt(start) * ratio / 10_000;

        p = Period(
            SafeCast.toUint128(pool),
            SafeCast.toUint16(ratio),
            uint8(carry > MAX_CARRYOVER ? MAX_CARRYOVER : carry),
            true
        );
        _periods[period] = p;
        emit PeriodLocked(period, p.pool, p.ratioBps, p.carryover);
    }

    /*//////////////////////////////////////////////////////////////
                                 CLAIM
    //////////////////////////////////////////////////////////////*/
    /// @notice Claim the current period's share for your own position and credential tokens
    /// @dev Each token claims once per period. Tokens must be active at the period start.
    function claim(uint256[] calldata tokenIds) external returns (uint256 amount) {
        if (!rationEnabled) revert RationDisabled();
        (uint64 period, uint48 start,) = currentPeriod();
        if (block.timestamp <= start) revert PeriodNotStarted();
        Period memory p = _lock(period, start);

        uint256 weight;
        for (uint256 i; i < tokenIds.length; i++) {
            weight += _useToken(tokenIds[i], period, start);
        }

        uint256 total = weights.totalWeightAt(start);
        if (total != 0) amount = uint256(p.pool) * weight / total;
        if (amount == 0) revert NothingToClaim();

        MemberClaim storage m = _memberClaim[msg.sender];
        if (m.period != period) {
            m.period = period;
            m.weight = 0;
        }
        m.weight += SafeCast.toUint96(weight);
        m.totalWeight = SafeCast.toUint96(total);

        _credit(msg.sender, period, period + p.carryover, uint128(amount), period);
        emit Claimed(msg.sender, period, amount, weight, total, tokenIds);
    }

    function _useToken(uint256 tokenId, uint64 period, uint48 start) private returns (uint256) {
        address owner = sbt.ownerOf(tokenId);
        if (owner != msg.sender) revert Errors.NotOwner(msg.sender, owner);
        ValuableActionSBT.TokenData memory data = sbt.getTokenData(tokenId);
        if (data.issuedAt > start || (data.endedAt != 0 && data.endedAt <= start)) {
            revert TokenNotActive(tokenId);
        }
        if (_claimedUpTo[tokenId] > period) revert TokenAlreadyClaimed(tokenId);
        _claimedUpTo[tokenId] = period + 1;

        if (data.kind == ValuableActionSBT.TokenKind.POSITION) return data.points;
        if (data.kind == ValuableActionSBT.TokenKind.CREDENTIAL) {
            return weights.coursePointsAt(data.actionTypeId, start);
        }
        return 0;
    }

    /// @notice The member's weight and the community total in their most recent claim period
    function lastClaim(address account)
        external
        view
        returns (uint64 period, uint96 weight, uint96 totalWeight)
    {
        MemberClaim storage m = _memberClaim[account];
        return (m.period, m.weight, m.totalWeight);
    }

    /*//////////////////////////////////////////////////////////////
                             SPEND / REFUND
    //////////////////////////////////////////////////////////////*/
    function spend(address from, uint256 amount) external restricted returns (uint256 receiptId) {
        if (!rationEnabled) revert RationDisabled();
        if (amount == 0) revert Errors.InvalidTokenAmount(amount);
        (uint64 period, uint48 start,) = currentPeriod();
        // The first ration purchase also locks the pool; in the boundary block it is not final yet
        if (block.timestamp > start) _lock(period, start);

        receiptId = nextReceiptId++;
        Receipt storage receipt = _receipts[receiptId];
        receipt.owner = from;

        uint256 mask = _liveSlots[from];
        uint256 left = amount;
        for (
            uint64 stamp = period > MAX_CARRYOVER ? period - uint64(MAX_CARRYOVER) : 0;
            left != 0 && stamp <= period;
            stamp++
        ) {
            uint256 slot = stamp % RING;
            if (mask & (1 << slot) == 0) continue;
            Lot storage lot = _lots[from][slot];
            if (lot.stamp != stamp) continue;
            uint128 held = lot.amount;
            if (lot.expiry < period) {
                mask &= ~(1 << slot);
                emit Expired(from, stamp, held);
                continue;
            }
            uint128 used = left < held ? uint128(left) : held;
            if (used == held) mask &= ~(1 << slot);
            else lot.amount = held - used;
            left -= used;
            receipt.parts.push(Part(stamp, used));
            emit Spent(receiptId, from, stamp, used);
        }
        if (left != 0) revert Errors.InsufficientBalance(from, amount, amount - left);
        _liveSlots[from] = mask;
    }

    function refund(uint256 receiptId, uint256 amount)
        external
        restricted
        returns (uint256 credited)
    {
        Receipt storage receipt = _receipts[receiptId];
        address owner = receipt.owner;
        (uint64 period,,) = currentPeriod();

        uint256 left = amount;
        while (left != 0 && receipt.parts.length != 0) {
            // newest stamp first, so a partial refund returns the longest-lived credits
            Part storage part = receipt.parts[receipt.parts.length - 1];
            uint64 stamp = part.stamp;
            uint128 held = part.amount;
            uint128 back = left < held ? uint128(left) : held;
            if (back == held) receipt.parts.pop();
            else part.amount = held - back;
            left -= back;

            uint64 expiry = stamp + _periods[stamp].carryover;
            bool expired = expiry < period;
            if (!expired) {
                _credit(owner, stamp, expiry, back, period);
                credited += back;
            }
            emit Refunded(receiptId, owner, stamp, back, expired);
        }
        if (left != 0) revert Errors.InvalidInput("Refund exceeds receipt");
    }

    function receiptRemaining(uint256 receiptId) external view returns (uint256 remaining) {
        Part[] storage parts = _receipts[receiptId].parts;
        for (uint256 i; i < parts.length; i++) {
            remaining += parts[i].amount;
        }
    }

    /*//////////////////////////////////////////////////////////////
                                BALANCES
    //////////////////////////////////////////////////////////////*/
    /// @notice Spendable (not expired) credits
    function balanceOf(address account) external view returns (uint256 balance) {
        if (_schedule.length == 0) return 0;
        (uint64 period,,) = currentPeriod();
        uint256 mask = _liveSlots[account];
        for (uint256 slot; mask != 0; (slot, mask) = (slot + 1, mask >> 1)) {
            if (mask & 1 == 0) continue;
            Lot storage lot = _lots[account][slot];
            if (lot.expiry >= period) balance += lot.amount;
        }
    }

    /// @dev `stamp` is alive (expiry >= period). A different stamp in the same slot is at least RING
    ///      periods older, hence expired.
    function _credit(address account, uint64 stamp, uint64 expiry, uint128 amount, uint64 period)
        private
    {
        uint256 slot = stamp % RING;
        uint256 mask = _liveSlots[account];
        Lot storage lot = _lots[account][slot];
        if (mask & (1 << slot) != 0) {
            if (lot.stamp == stamp) {
                lot.amount += amount;
                return;
            }
            if (lot.expiry < period) emit Expired(account, lot.stamp, lot.amount);
        } else {
            _liveSlots[account] = mask | (1 << slot);
        }
        _lots[account][slot] = Lot(stamp, expiry, amount);
    }

    function _checkLength(uint32 periodLength) private pure {
        if (periodLength < MIN_PERIOD_LENGTH || periodLength > MAX_PERIOD_LENGTH) {
            revert Errors.InvalidInput("Invalid period length");
        }
    }
}
