// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {ReentrancyGuard} from "@openzeppelin/contracts/utils/ReentrancyGuard.sol";
import {IERC20} from "@openzeppelin/contracts/token/ERC20/IERC20.sol";
import {SafeERC20} from "@openzeppelin/contracts/token/ERC20/utils/SafeERC20.sol";
import {Errors} from "../libs/Errors.sol";
import {Roles} from "../libs/Roles.sol";
import {IValuableActionSBT} from "../core/interfaces/IValuableActionSBT.sol";
import {IParamController} from "./interfaces/IParamController.sol";
import {ICohortRegistry} from "./interfaces/ICohortRegistry.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title RevenueRouter
/// @notice Deterministic revenue splitter with minimum guarantees and spillover, using pull-based indices
/// @dev No minting or lifecycle management; relies on external managers to register active positions
contract RevenueRouter is AccessManaged, ReentrancyGuard, Pausable {
    using SafeERC20 for IERC20;

    uint256 public constant MAX_BPS = 10_000;
    uint256 private constant INDEX_SCALE = 1e18;

    uint256 public immutable communityId;


    IParamController public paramController;
    ICohortRegistry public cohortRegistry;
    IValuableActionSBT public valuableActionSBT;

    address internal _communityTreasury;
    mapping(address => bool) internal _supportedTokens;
    mapping(address => uint256) internal _treasuryAccrual;

    // Position accounting
    mapping(uint256 => bool) public positionRegistered; // tokenId => registered
    mapping(uint256 => uint32) public positionPoints; // tokenId => points
    uint256 internal _activePositionPoints;
    /// @notice Sanctioned positions keep their points (peers gain nothing) but their share is the treasury's
    mapping(uint256 => bool) public positionSuspended;
    uint256 internal _suspendedPoints;
    mapping(address => uint256) internal _positionsIndex;
    mapping(uint256 => mapping(address => uint256)) public positionIndexPaid; // tokenId => token => index snapshot
    mapping(uint256 => mapping(address => uint256)) public positionOwed; // tokenId => token => settled, unclaimed amount

    /// @dev Every token ever supported (bounded) so registration can snapshot all indices.
    uint256 public constant MAX_LISTED_TOKENS = 16;
    address[] internal _tokenList;
    mapping(address => bool) internal _tokenListed;

    // Cohort (investment) accounting
    mapping(uint256 => mapping(address => uint256)) public cohortIndex; // cohortId => token => index
    mapping(uint256 => mapping(address => uint256)) public cohortIndexPaid; // tokenId => token => index snapshot

    event RevenueDistributed(uint256 indexed communityId, address indexed token, uint256 amount);
    event TreasuryAllocated(uint256 indexed communityId, address indexed token, uint256 amount);
    event PositionsAllocated(uint256 indexed communityId, address indexed token, uint256 amount, uint256 indexAfter);
    event CohortsAllocated(uint256 indexed communityId, address indexed token, uint256 amount);
    event TreasuryWithdrawn(uint256 indexed communityId, address indexed token, uint256 amount, address indexed to);
    event TaggedRevenueRouted(
        uint256 indexed communityId,
        address indexed token,
        uint256 cohortTag,
        uint256 toTagged,
        uint256 toOthers,
        bool applied
    );
    event SpilloverAllocated(uint256 indexed communityId, address indexed token, uint256 amount, uint8 target);

    event CommunityTreasuryUpdated(uint256 indexed communityId, address oldTreasury, address newTreasury);
    event TokenSupportUpdated(uint256 indexed communityId, address indexed token, bool supported);
    event ParamControllerUpdated(address oldController, address newController);
    event CohortRegistryUpdated(address oldRegistry, address newRegistry);
    event PositionRegistered(uint256 indexed tokenId, uint256 indexed communityId, uint32 points);
    event PositionUnregistered(uint256 indexed tokenId, uint256 indexed communityId, uint32 points);
    event PositionSuspensionSet(uint256 indexed tokenId, bool suspended);
    /// @dev The part of a TreasuryAllocated amount that suspended positions did not receive
    event SuspendedShareToTreasury(uint256 indexed communityId, address indexed token, uint256 amount);

    constructor(address manager, address _paramController, address _cohortRegistry, address _sbt, uint256 _communityId)
        AccessManaged(manager)
    {
        if (_paramController == address(0) || _cohortRegistry == address(0) || _sbt == address(0) || manager == address(0)) {
            revert Errors.ZeroAddress();
        }
        if (_communityId == 0) revert Errors.InvalidInput("Invalid community");
        paramController = IParamController(_paramController);
        cohortRegistry = ICohortRegistry(_cohortRegistry);
        valuableActionSBT = IValuableActionSBT(_sbt);
        communityId = _communityId;
    }

    /*//////////////////////////////////////////////////////////////
                                    ADMIN ACTIONS
    //////////////////////////////////////////////////////////////*/
    function setCommunityTreasury(address treasury) external restricted {
        if (treasury == address(0)) revert Errors.ZeroAddress();
        address old = _communityTreasury;
        _communityTreasury = treasury;
        emit CommunityTreasuryUpdated(communityId, old, treasury);
    }

    function setSupportedToken(address token, bool supported) external restricted {
        if (token == address(0)) revert Errors.ZeroAddress();
        if (supported && !_tokenListed[token]) {
            if (_tokenList.length >= MAX_LISTED_TOKENS) revert Errors.InvalidInput("Too many tokens");
            _tokenListed[token] = true;
            _tokenList.push(token);
        }
        _supportedTokens[token] = supported;
        emit TokenSupportUpdated(communityId, token, supported);
    }

    function setParamController(address newController) external restricted {
        if (newController == address(0)) revert Errors.ZeroAddress();
        address old = address(paramController);
        paramController = IParamController(newController);
        emit ParamControllerUpdated(old, newController);
    }

    function setCohortRegistry(address newRegistry) external restricted {
        if (newRegistry == address(0)) revert Errors.ZeroAddress();
        address old = address(cohortRegistry);
        cohortRegistry = ICohortRegistry(newRegistry);
        emit CohortRegistryUpdated(old, newRegistry);
    }

    /*//////////////////////////////////////////////////////////////
                                POSITION REGISTRATION
    //////////////////////////////////////////////////////////////*/
    function registerPosition(uint256 tokenId) external restricted {
        if (positionRegistered[tokenId]) revert Errors.InvalidInput("Already registered");
        IValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        if (data.kind != IValuableActionSBT.TokenKind.POSITION) revert Errors.InvalidInput("Not position token");
        if (data.endedAt != 0) revert Errors.InvalidInput("Position ended");
        if (data.points == 0) revert Errors.InvalidInput("Zero points");
        if (data.communityId != communityId) revert Errors.InvalidInput("Community mismatch");

        // A position earns only revenue routed after it joined: snapshot every token index.
        _snapshotPosition(tokenId);

        positionRegistered[tokenId] = true;
        positionPoints[tokenId] = data.points;
        _activePositionPoints += data.points;

        emit PositionRegistered(tokenId, communityId, data.points);
    }

    /// @notice Settle what the position earned; its share of later revenue goes to the treasury
    function suspendPosition(uint256 tokenId) external restricted {
        if (!positionRegistered[tokenId]) revert Errors.InvalidInput("Not registered");
        if (positionSuspended[tokenId]) revert Errors.InvalidInput("Already suspended");
        uint32 points = positionPoints[tokenId];
        _settlePosition(tokenId, points);
        positionSuspended[tokenId] = true;
        _suspendedPoints += points;
        emit PositionSuspensionSet(tokenId, true);
    }

    /// @notice The position earns again from now on: nothing routed during the suspension is recovered
    function resumePosition(uint256 tokenId) external restricted {
        if (!positionSuspended[tokenId]) revert Errors.InvalidInput("Not suspended");
        _snapshotPosition(tokenId);
        positionSuspended[tokenId] = false;
        _suspendedPoints -= positionPoints[tokenId];
        emit PositionSuspensionSet(tokenId, false);
    }

    function unregisterPosition(uint256 tokenId) external restricted {
        if (!positionRegistered[tokenId]) revert Errors.InvalidInput("Not registered");
        uint32 points = positionPoints[tokenId];

        // Settle what was earned while registered; nothing accrues afterwards. A suspended position was settled
        // when suspended: what was routed since is the treasury's.
        if (positionSuspended[tokenId]) {
            positionSuspended[tokenId] = false;
            _suspendedPoints -= points;
        } else {
            _settlePosition(tokenId, points);
        }

        positionRegistered[tokenId] = false;
        positionPoints[tokenId] = 0;
        if (points > 0 && _activePositionPoints >= points) {
            _activePositionPoints -= points;
        }

        emit PositionUnregistered(tokenId, communityId, points);
    }

    function _settlePosition(uint256 tokenId, uint32 points) internal {
        uint256 n = _tokenList.length;
        for (uint256 i = 0; i < n; i++) {
            address t = _tokenList[i];
            uint256 index = _positionsIndex[t];
            positionOwed[tokenId][t] += (uint256(points) * (index - positionIndexPaid[tokenId][t])) / INDEX_SCALE;
            positionIndexPaid[tokenId][t] = index;
        }
    }

    function _snapshotPosition(uint256 tokenId) internal {
        uint256 n = _tokenList.length;
        for (uint256 i = 0; i < n; i++) {
            address t = _tokenList[i];
            positionIndexPaid[tokenId][t] = _positionsIndex[t];
        }
    }

    /*//////////////////////////////////////////////////////////////
                                  REVENUE ROUTING
    //////////////////////////////////////////////////////////////*/
    /// @notice Route revenue to every active cohort (equivalent to tag 0).
    function routeRevenue(address token, uint256 amount) external restricted nonReentrant whenNotPaused {
        _routeRevenue(token, amount, 0);
    }

    /// @notice Route revenue giving `cohortTag` first claim on the investor-pool share.
    /// @dev A stale or invalid tag is treated as 0 and never reverts the sale.
    function routeRevenue(address token, uint256 amount, uint256 cohortTag) external restricted nonReentrant whenNotPaused {
        _routeRevenue(token, amount, cohortTag);
    }

    function _routeRevenue(address token, uint256 amount, uint256 cohortTag) internal {
        if (amount == 0) revert Errors.InvalidInput("Zero amount");
        if (!_supportedTokens[token]) revert Errors.InvalidInput("Unsupported token");

        IERC20(token).safeTransferFrom(msg.sender, address(this), amount);

        (uint16 minTreasuryBps, uint16 minPositionsBps, uint8 spilloverTarget, uint16 splitBps) =
            paramController.getRevenuePolicy(communityId);
        if (spilloverTarget == 2 && splitBps == 0) {
            splitBps = 5000; // default 50/50 if split target not configured
        }

        uint256 treasuryShare = (amount * minTreasuryBps) / MAX_BPS;
        uint256 positionsPool = (amount * minPositionsBps) / MAX_BPS;
        uint256 remaining = amount - treasuryShare - positionsPool;

        uint256 indexBefore = _positionsIndex[token];
        (uint256 positionsUsed, uint256 positionsUnallocated) = _accruePositions(token, positionsPool);

        uint256 cohortDistributed = _distributeToCohorts(token, remaining, cohortTag);

        uint256 spilloverPool = remaining - cohortDistributed + positionsUnallocated;
        (uint256 spillToTreasury, uint256 spillToPositionsUsed, uint256 spillPositionsUnallocated) =
            _handleSpillover(token, spilloverTarget, splitBps, spilloverPool);

        uint256 treasuryAllocated = treasuryShare + spillToTreasury;
        uint256 positionsAllocated = positionsUsed + spillToPositionsUsed;

        if (spillPositionsUnallocated > 0) {
            treasuryAllocated += spillPositionsUnallocated;
            emit SpilloverAllocated(communityId, token, spillPositionsUnallocated, 1);
        }

        // Suspended positions stay in the points total, so peers gain nothing: what they would have accrued
        // moves from the positions allocation to the treasury
        uint256 suspendedShare = (_suspendedPoints * (_positionsIndex[token] - indexBefore)) / INDEX_SCALE;
        if (suspendedShare > 0) {
            treasuryAllocated += suspendedShare;
            positionsAllocated -= suspendedShare;
            emit SuspendedShareToTreasury(communityId, token, suspendedShare);
        }

        uint256 sumAllocated = treasuryAllocated + positionsAllocated + cohortDistributed;
        uint256 remainder = amount > sumAllocated ? amount - sumAllocated : 0;
        _treasuryAccrual[token] += treasuryAllocated + remainder;

        emit TreasuryAllocated(communityId, token, treasuryAllocated + remainder);
        emit PositionsAllocated(communityId, token, positionsAllocated, _positionsIndex[token]);
        emit CohortsAllocated(communityId, token, cohortDistributed);
        emit RevenueDistributed(communityId, token, amount);
    }

    function _accruePositions(address token, uint256 amount)
        internal
        returns (uint256 used, uint256 unused)
    {
        uint256 totalPoints = _activePositionPoints;
        if (amount == 0) return (0, 0);
        if (totalPoints == 0) return (0, amount);

        uint256 deltaIndex = (amount * INDEX_SCALE) / totalPoints;
        _positionsIndex[token] += deltaIndex;
        return (amount, 0);
    }

    function _distributeToCohorts(address token, uint256 pool, uint256 cohortTag)
        internal
        returns (uint256 distributed)
    {
        if (pool == 0) return 0;
        uint256[] memory active = cohortRegistry.getActiveCohorts();

        uint256 skip = 0;
        uint256 toTagged = 0;
        bool applied = false;
        if (cohortTag != 0) {
            if (_isActiveCohort(active, cohortTag)) {
                uint256 need = cohortRegistry.getUnrecoveredAmount(cohortTag);
                if (need > 0) {
                    applied = true;
                    skip = cohortTag;
                    toTagged = _payCohort(token, cohortTag, pool < need ? pool : need);
                    distributed = toTagged;
                }
            }
        }

        uint256 toOthers = 0;
        if (pool > distributed && active.length > 0) {
            toOthers = _payProRata(token, pool - distributed, active, skip);
            distributed += toOthers;
        }

        if (cohortTag != 0) {
            emit TaggedRevenueRouted(communityId, token, cohortTag, toTagged, toOthers, applied);
        }
    }

    function _isActiveCohort(uint256[] memory active, uint256 cohortId) internal pure returns (bool) {
        for (uint256 i = 0; i < active.length; i++) {
            if (active[i] == cohortId) return true;
        }
        return false;
    }

    /// @dev Pro rata split of `pool` over `active` (minus `skip`) by the configured priority scheme.
    function _payProRata(address token, uint256 pool, uint256[] memory active, uint256 skip)
        internal
        returns (uint256 distributed)
    {
        bool weighted = _priorityWeighted();
        uint256 totalWeight = 0;
        uint256[] memory weights = new uint256[](active.length);
        for (uint256 i = 0; i < active.length; i++) {
            if (active[i] == skip) continue;
            weights[i] = cohortRegistry.getCohortWeight(active[i], weighted);
            totalWeight += weights[i];
        }
        if (totalWeight == 0) return 0;

        for (uint256 i = 0; i < active.length; i++) {
            if (weights[i] == 0) continue;
            uint256 payment = (pool * weights[i]) / totalWeight;
            distributed += _payCohort(token, active[i], payment);
        }
    }

    /// @dev Caps at the unrecovered amount (excess stays in the pool for spillover), advances the
    ///      cohort index over the invested total (the claim weights) and records the recovery.
    function _payCohort(address token, uint256 cohortId, uint256 payment) internal returns (uint256 paid) {
        uint256 unrecovered = cohortRegistry.getUnrecoveredAmount(cohortId);
        paid = payment > unrecovered ? unrecovered : payment;
        if (paid == 0) return 0;
        uint256 invested = cohortRegistry.getCohort(cohortId).investedTotal;
        cohortIndex[cohortId][token] += (paid * INDEX_SCALE) / invested;
        cohortRegistry.markRecovered(cohortId, paid);
    }

    /// @dev COHORT_PRIORITY_SCHEME: 1 = weight by unrecovered x priorityWeight; unset/0 = unrecovered only.
    function _priorityWeighted() internal view returns (bool) {
        try paramController.getCohortParams(communityId) returns (uint256, uint8 scheme) {
            return scheme == 1;
        } catch {
            return false;
        }
    }

    function _handleSpillover(
        address token,
        uint8 spilloverTarget,
        uint16 splitBps,
        uint256 amount
    ) internal returns (uint256 toTreasury, uint256 toPositionsUsed, uint256 positionsUnallocated) {
        if (amount == 0) return (0, 0, 0);

        if (spilloverTarget == 0) {
            (uint256 usedPositions, uint256 unusedPositions) = _accruePositions(token, amount);
            emit SpilloverAllocated(communityId, token, amount - unusedPositions, 0);
            return (0, usedPositions, unusedPositions);
        }
        if (spilloverTarget == 1) {
            emit SpilloverAllocated(communityId, token, amount, 1);
            return (amount, 0, 0);
        }

        // Split
        uint256 toTreasurySplit = (amount * splitBps) / MAX_BPS;
        uint256 toPositionsSplit = amount - toTreasurySplit;

        (uint256 splitUsed, uint256 splitUnused) = _accruePositions(token, toPositionsSplit);
        emit SpilloverAllocated(communityId, token, toTreasurySplit + splitUsed, 2);
        return (toTreasurySplit, splitUsed, splitUnused);
    }

    /*//////////////////////////////////////////////////////////////
                                  CLAIMS
    //////////////////////////////////////////////////////////////*/
    function claimPosition(uint256 tokenId, address token, address to) external nonReentrant whenNotPaused {
        if (to == address(0)) revert Errors.ZeroAddress();
        IValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        if (data.kind != IValuableActionSBT.TokenKind.POSITION) revert Errors.InvalidInput("Not position token");
        if (data.communityId != communityId) revert Errors.InvalidInput("Community mismatch");
        address tokenOwner = _ownerOf(tokenId);
        if (msg.sender != tokenOwner) revert Errors.NotAuthorized(msg.sender);

        uint256 accruedIndex = _positionsIndex[token];
        uint256 claimable = _positionClaimable(tokenId, token);

        positionIndexPaid[tokenId][token] = accruedIndex;
        positionOwed[tokenId][token] = 0;
        if (claimable == 0) return;

        IERC20(token).safeTransfer(to, claimable);
    }

    function claimInvestment(uint256 tokenId, address token, address to) external nonReentrant whenNotPaused {
        if (to == address(0)) revert Errors.ZeroAddress();
        IValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        if (data.kind != IValuableActionSBT.TokenKind.INVESTMENT) revert Errors.InvalidInput("Not investment token");
        uint256 cohortId = data.cohortId;
        if (cohortId == 0) revert Errors.InvalidInput("Missing cohort");

        address tokenOwner = _ownerOf(tokenId);
        if (msg.sender != tokenOwner) revert Errors.NotAuthorized(msg.sender);

        uint256 weight = cohortRegistry.getInvestmentAmountByToken(tokenId);
        if (weight == 0) revert Errors.InvalidInput("No investment weight");

        uint256 accruedIndex = cohortIndex[cohortId][token];
        uint256 paidIndex = cohortIndexPaid[tokenId][token];
        uint256 deltaIndex = accruedIndex - paidIndex;
        uint256 claimable = (weight * deltaIndex) / INDEX_SCALE;

        cohortIndexPaid[tokenId][token] = accruedIndex;
        if (claimable == 0) return;

        IERC20(token).safeTransfer(to, claimable);
    }

    function withdrawTreasury(address token, uint256 amount, address to) external nonReentrant whenNotPaused {
        if (to == address(0)) revert Errors.ZeroAddress();
        address treasury = _communityTreasury;
        if (treasury == address(0)) revert Errors.ZeroAddress();
        if (msg.sender != treasury) revert Errors.NotAuthorized(msg.sender);
        if (amount == 0) revert Errors.InvalidInput("Zero amount");
        if (_treasuryAccrual[token] < amount) {
            revert Errors.InsufficientBalance(address(this), amount, _treasuryAccrual[token]);
        }

        _treasuryAccrual[token] -= amount;
        IERC20(token).safeTransfer(to, amount);
        emit TreasuryWithdrawn(communityId, token, amount, to);
    }

    /*//////////////////////////////////////////////////////////////
                                    VIEWS
    //////////////////////////////////////////////////////////////*/
    function getClaimablePosition(uint256 tokenId, address token) external view returns (uint256) {
        IValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        if (data.kind != IValuableActionSBT.TokenKind.POSITION) return 0;
        if (data.communityId != communityId) return 0;
        return _positionClaimable(tokenId, token);
    }

    function getClaimableInvestment(uint256 tokenId, address token) external view returns (uint256) {
        IValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(tokenId);
        if (data.kind != IValuableActionSBT.TokenKind.INVESTMENT) return 0;
        uint256 cohortId = data.cohortId;
        uint256 weight = cohortRegistry.getInvestmentAmountByToken(tokenId);
        if (weight == 0) return 0;
        uint256 deltaIndex = cohortIndex[cohortId][token] - cohortIndexPaid[tokenId][token];
        return (weight * deltaIndex) / INDEX_SCALE;
    }

    /*//////////////////////////////////////////////////////////////
                                 INTERNALS
    //////////////////////////////////////////////////////////////*/
    /// @dev Settled amount plus, only while registered and not suspended, the live accrual at the registered points.
    function _positionClaimable(uint256 tokenId, address token) internal view returns (uint256 claimable) {
        claimable = positionOwed[tokenId][token];
        if (positionRegistered[tokenId] && !positionSuspended[tokenId]) {
            uint256 deltaIndex = _positionsIndex[token] - positionIndexPaid[tokenId][token];
            claimable += (uint256(positionPoints[tokenId]) * deltaIndex) / INDEX_SCALE;
        }
    }

    function _ownerOf(uint256 tokenId) internal view returns (address owner) {
        (bool ok, bytes memory res) = address(valuableActionSBT).staticcall(abi.encodeWithSignature("ownerOf(uint256)", tokenId));
        if (!ok || res.length == 0) revert Errors.InvalidInput("ownerOf failed");
        owner = abi.decode(res, (address));
    }
    function communityTreasuries() external view returns (address) {
        return _communityTreasury;
    }

    function supportedTokens(address token) external view returns (bool) {
        return _supportedTokens[token];
    }

    function treasuryAccrual(address token) external view returns (uint256) {
        return _treasuryAccrual[token];
    }

    function activePositionPoints() external view returns (uint256) {
        return _activePositionPoints;
    }

    function positionsIndex(address token) external view returns (uint256) {
        return _positionsIndex[token];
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
