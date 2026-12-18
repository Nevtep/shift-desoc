// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {IParamController} from "contracts/modules/interfaces/IParamController.sol";
import {IInvestorApproval} from "contracts/modules/interfaces/IInvestorApproval.sol";


/// @title CohortRegistry
/// @notice Data of each investor cohort and who may write it. Moves no money.
/// @dev Revenue-based financing: a cohort buys a fixed share of sales until it recovers its return target, a target
///      and NOT a guarantee. The share is proportional to what the round raised, collected only on what was already
///      released, and reserved against the community cap (INVESTOR_SHARE_CAP_BPS) per sale: general cohorts plus the
///      cohorts of the offer's project. Only the exact router and cohort manager addresses stored here can write.
contract CohortRegistry is AccessManaged, Pausable {
    uint256 internal constant BPS = 10_000;
    /// @notice Precision of the shares `collecting` returns (basis points times this)
    uint256 public constant SHARE_SCALE = 1e18;
    /// @notice Investor approval kinds for the contracts that pay investors
    uint8 public constant KIND_ROUTER = 1;
    uint8 public constant KIND_MANAGER = 2;

    enum Status {
        NONE,
        OPEN, // Raising: the share is reserved, nothing is collected
        COLLECTING, // Closed: collects on what was released
        ENDED, // Recovered its target on everything that will ever be released
        FAILED // Below its minimum at the deadline
    }

    struct Cohort {
        uint256 projectId; // ProjectFactory project id, 0 = the whole venture
        uint16 shareBps; // Share of sales declared for a fully raised target
        uint16 targetRoiBps; // Return target over invested capital (>= 10000)
        Status status;
        bool releasesStopped; // Unreleased money goes back to investors: it no longer counts
        address manager; // Cohort manager that created it and finishes it
        bytes32 termsHash;
        uint256 targetAmount; // Nobody can invest above it
        uint256 minAmount; // Below it at the deadline the round fails
        uint256 raised;
        uint256 released; // Money already delivered to the community
        uint256 recovered; // Paid to investors so far
    }

    uint256 public immutable communityId;
    IParamController public paramController;

    /// @notice The only addresses that can record payments and investments
    address public revenueRouter;
    address public cohortManager;
    /// @notice Counts investor approvals before the two addresses above change (set once)
    address public investorApproval;

    mapping(uint256 => Cohort) internal _cohorts;
    mapping(uint256 => mapping(address => uint256)) public investedBy; // cohortId => investor => amount
    mapping(uint256 => uint256) public investmentByToken; // tokenId => amount
    mapping(uint256 => uint256) public tokenCohort; // tokenId => cohortId
    uint256[] internal _activeCohorts; // OPEN or COLLECTING
    uint256 public nextCohortId = 1;

    event CohortCreated(
        uint256 indexed communityId,
        uint256 indexed cohortId,
        uint256 indexed projectId,
        uint16 shareBps,
        uint16 targetRoiBps,
        uint256 targetAmount,
        uint256 minAmount,
        bytes32 termsHash
    );
    event InvestmentAdded(uint256 indexed cohortId, address indexed investor, uint256 amount, uint256 tokenId);
    event RoundClosed(uint256 indexed cohortId, uint256 raised, uint16 reservedBps);
    event RoundFailed(uint256 indexed cohortId, uint256 raised);
    event ShareReleased(uint256 indexed cohortId, uint256 amount, uint256 releasedTotal, uint16 collectingBps);
    event ReleasesStopped(uint256 indexed cohortId, uint256 releasedTotal);
    event CohortPaid(uint256 indexed cohortId, uint256 amount, uint256 newRecoveredTotal);
    event CohortCompleted(uint256 indexed cohortId, uint256 finalRecoveredTotal);
    event RevenueRouterUpdated(address oldRouter, address newRouter);
    event CohortManagerUpdated(address oldManager, address newManager);
    event InvestorApprovalSet(address investorApproval);
    event ParamControllerUpdated(address oldController, address newController);

    error NotRevenueRouter(address caller);
    error NotCohortManager(address caller);
    error InvestorApprovalRequired(uint8 kind, address target);
    error InvestorShareCapExceeded(uint256 reservedBps, uint256 capBps);
    error InvalidStatus(Status status);

    constructor(address manager, uint256 _communityId) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Community ID cannot be zero");
        communityId = _communityId;
    }

    /*//////////////////////////////////////////////////////////////
                         WHO MAY WRITE (investor-guarded)
    //////////////////////////////////////////////////////////////*/
    /// @notice Set once, before or with the first cohort
    function setInvestorApproval(address approval) external restricted {
        if (approval == address(0)) revert Errors.ZeroAddress();
        if (investorApproval != address(0)) revert Errors.InvalidInput("Already set");
        investorApproval = approval;
        emit InvestorApprovalSet(approval);
    }

    /// @notice Replace the router. While investors are owed it needs the approval of every owed cohort.
    function setRevenueRouter(address router) external restricted {
        if (router == address(0)) revert Errors.ZeroAddress();
        _requireInvestorApproval(KIND_ROUTER, router);
        emit RevenueRouterUpdated(revenueRouter, router);
        revenueRouter = router;
    }

    /// @notice Replace the cohort manager for new rounds. Existing cohorts finish with the manager that created them.
    function setCohortManager(address manager_) external restricted {
        if (manager_ == address(0)) revert Errors.ZeroAddress();
        _requireInvestorApproval(KIND_MANAGER, manager_);
        emit CohortManagerUpdated(cohortManager, manager_);
        cohortManager = manager_;
    }

    function setParamController(address newController) external restricted {
        if (newController == address(0)) revert Errors.ZeroAddress();
        emit ParamControllerUpdated(address(paramController), newController);
        paramController = IParamController(newController);
    }

    /// @dev The first setting is free; later ones go through the approval contract, which passes when nobody is owed
    function _requireInvestorApproval(uint8 kind, address target) internal view {
        if (nextCohortId == 1) return;
        address approval = investorApproval;
        if (approval == address(0) || !IInvestorApproval(approval).isApproved(kind, target)) {
            revert InvestorApprovalRequired(kind, target);
        }
    }

    /*//////////////////////////////////////////////////////////////
                         ROUNDS (cohort manager only)
    //////////////////////////////////////////////////////////////*/
    /// @notice Open a cohort and reserve its whole share against the community cap
    function createCohort(
        uint256 projectId,
        uint16 shareBps,
        uint16 targetRoiBps,
        uint256 targetAmount,
        uint256 minAmount,
        bytes32 termsHash
    ) external restricted whenNotPaused returns (uint256 cohortId) {
        if (msg.sender != cohortManager) revert NotCohortManager(msg.sender);
        if (shareBps == 0 || shareBps > BPS) revert Errors.InvalidInput("Invalid share");
        if (targetRoiBps < BPS) revert Errors.InvalidInput("Target ROI must be >= 100%");
        if (targetAmount == 0 || minAmount == 0 || minAmount > targetAmount) revert Errors.InvalidInput("Invalid amounts");
        if (termsHash == bytes32(0)) revert Errors.InvalidInput("Terms hash cannot be empty");
        if (address(paramController) == address(0)) revert Errors.ZeroAddress();

        uint256 maxActive = paramController.getCohortParams(communityId);
        if (maxActive != 0 && _activeCohorts.length >= maxActive) revert Errors.InvalidInput("Too many active cohorts");
        (uint16 capBps,) = paramController.getRevenuePolicy(communityId);
        uint256 reserved = _worstReservedWith(projectId, shareBps);
        if (reserved > capBps) revert InvestorShareCapExceeded(reserved, capBps);

        cohortId = nextCohortId++;
        Cohort storage c = _cohorts[cohortId];
        c.projectId = projectId;
        c.shareBps = shareBps;
        c.targetRoiBps = targetRoiBps;
        c.status = Status.OPEN;
        c.manager = msg.sender;
        c.termsHash = termsHash;
        c.targetAmount = targetAmount;
        c.minAmount = minAmount;
        _activeCohorts.push(cohortId);

        emit CohortCreated(communityId, cohortId, projectId, shareBps, targetRoiBps, targetAmount, minAmount, termsHash);
    }

    /// @notice Record an investment held in the round's escrow
    function addInvestment(uint256 cohortId, address investor, uint256 amount, uint256 tokenId)
        external
        restricted
        whenNotPaused
    {
        Cohort storage c = _managed(cohortId);
        if (c.status != Status.OPEN) revert InvalidStatus(c.status);
        if (investor == address(0)) revert Errors.ZeroAddress();
        if (amount == 0 || tokenId == 0) revert Errors.InvalidInput("Invalid investment");
        if (c.raised + amount > c.targetAmount) revert Errors.InvalidInput("Above target");

        c.raised += amount;
        investedBy[cohortId][investor] += amount;
        investmentByToken[tokenId] = amount;
        tokenCohort[tokenId] = cohortId;
        emit InvestmentAdded(cohortId, investor, amount, tokenId);
    }

    /// @notice Close the round: the share shrinks to what was raised and the rest of the reservation is freed
    function closeRound(uint256 cohortId) external restricted {
        Cohort storage c = _managed(cohortId);
        if (c.status != Status.OPEN) revert InvalidStatus(c.status);
        if (c.raised < c.minAmount) revert Errors.InvalidInput("Below minimum");
        c.status = Status.COLLECTING;
        emit RoundClosed(cohortId, c.raised, reservedBps(cohortId));
    }

    /// @notice The round failed: investors take everything back and the whole reservation is freed
    function failRound(uint256 cohortId) external restricted {
        Cohort storage c = _managed(cohortId);
        if (c.status != Status.OPEN) revert InvalidStatus(c.status);
        c.status = Status.FAILED;
        _removeActive(cohortId);
        emit RoundFailed(cohortId, c.raised);
    }

    /// @notice A tranche reached the community: the cohort collects on it from now on
    function release(uint256 cohortId, uint256 amount) external restricted {
        Cohort storage c = _managed(cohortId);
        if (c.status != Status.COLLECTING || c.releasesStopped) revert InvalidStatus(c.status);
        if (amount == 0 || c.released + amount > c.raised) revert Errors.InvalidInput("Invalid release");
        c.released += amount;
        emit ShareReleased(cohortId, amount, c.released, collectingBps(cohortId));
    }

    /// @notice What was not released goes back to investors: the cohort only counts what was released
    function stopReleases(uint256 cohortId) external restricted {
        Cohort storage c = _managed(cohortId);
        if (c.status != Status.COLLECTING || c.releasesStopped) revert InvalidStatus(c.status);
        c.releasesStopped = true;
        emit ReleasesStopped(cohortId, c.released);
        _completeIfRecovered(cohortId, c);
    }

    /// @notice Record a payment to a cohort (only the stored router)
    function markRecovered(uint256 cohortId, uint256 amount) external restricted whenNotPaused {
        if (msg.sender != revenueRouter) revert NotRevenueRouter(msg.sender);
        if (amount == 0) return;
        Cohort storage c = _cohorts[cohortId];
        if (c.status != Status.COLLECTING) revert InvalidStatus(c.status);
        if (amount > payableNow(cohortId)) revert Errors.InvalidInput("Above what is owed");
        c.recovered += amount;
        emit CohortPaid(cohortId, amount, c.recovered);
        _completeIfRecovered(cohortId, c);
    }

    function _managed(uint256 cohortId) internal view returns (Cohort storage c) {
        c = _cohorts[cohortId];
        if (c.status == Status.NONE) revert Errors.InvalidInput("Invalid cohort ID");
        if (msg.sender != c.manager) revert NotCohortManager(msg.sender);
    }

    function _completeIfRecovered(uint256 cohortId, Cohort storage c) internal {
        if (c.released == _basis(c) && c.recovered >= (_basis(c) * c.targetRoiBps) / BPS) {
            c.status = Status.ENDED;
            _removeActive(cohortId);
            emit CohortCompleted(cohortId, c.recovered);
        }
    }

    /*//////////////////////////////////////////////////////////////
                                    SHARES
    //////////////////////////////////////////////////////////////*/
    /// @dev Money that will ever reach the community: once releases stop, only what was released
    function _basis(Cohort storage c) internal view returns (uint256) {
        return c.releasesStopped ? c.released : c.raised;
    }

    /// @notice Share held against the cap: the whole share while raising, then proportional to the money kept.
    ///         Rounded up, so the exact shares `collecting` pays never add up past the cap.
    function reservedBps(uint256 cohortId) public view returns (uint16) {
        Cohort storage c = _cohorts[cohortId];
        if (c.status == Status.OPEN) return c.shareBps;
        if (c.status != Status.COLLECTING) return 0;
        return uint16((uint256(c.shareBps) * _basis(c) + c.targetAmount - 1) / c.targetAmount);
    }

    /// @notice Share collected today, proportional to what was released (whole basis points, for display; the
    ///         router uses the exact share from `collecting`)
    function collectingBps(uint256 cohortId) public view returns (uint16) {
        Cohort storage c = _cohorts[cohortId];
        if (c.status != Status.COLLECTING) return 0;
        return uint16((uint256(c.shareBps) * c.released) / c.targetAmount);
    }

    /// @notice Most the router may pay now: the return target on what was released, minus what was paid
    function payableNow(uint256 cohortId) public view returns (uint256) {
        Cohort storage c = _cohorts[cohortId];
        if (c.status != Status.COLLECTING) return 0;
        uint256 due = (c.released * c.targetRoiBps) / BPS;
        return due > c.recovered ? due - c.recovered : 0;
    }

    /// @notice Still owed to the cohort at its return target, counting money not yet released (approval weight)
    function owedTotal(uint256 cohortId) public view returns (uint256) {
        Cohort storage c = _cohorts[cohortId];
        if (c.status != Status.OPEN && c.status != Status.COLLECTING) return 0;
        uint256 due = (_basis(c) * c.targetRoiBps) / BPS;
        return due > c.recovered ? due - c.recovered : 0;
    }

    /// @notice What one investor is still owed at the return target
    function owedTo(uint256 cohortId, address investor) external view returns (uint256) {
        uint256 raised = _cohorts[cohortId].raised;
        if (raised == 0) return 0;
        return (owedTotal(cohortId) * investedBy[cohortId][investor]) / raised;
    }

    /// @notice Cohorts paid from a sale of `projectId` (0 = untagged): general cohorts plus that project's
    /// @return ids Cohorts collecting now
    /// @return shares Share each collects, in basis points times SHARE_SCALE
    /// @return caps Most each may be paid now
    /// @return raised Claim divisor of each cohort
    function collecting(uint256 projectId)
        external
        view
        returns (uint256[] memory ids, uint256[] memory shares, uint256[] memory caps, uint256[] memory raised)
    {
        uint256 n = _activeCohorts.length;
        ids = new uint256[](n);
        shares = new uint256[](n);
        caps = new uint256[](n);
        raised = new uint256[](n);
        uint256 k;
        for (uint256 i = 0; i < n; i++) {
            uint256 id = _activeCohorts[i];
            Cohort storage c = _cohorts[id];
            if (c.projectId != 0 && c.projectId != projectId) continue;
            uint256 cap = payableNow(id);
            uint256 share = (uint256(c.shareBps) * SHARE_SCALE * c.released) / c.targetAmount;
            if (cap == 0 || share == 0) continue;
            (ids[k], shares[k], caps[k], raised[k]) = (id, share, cap, c.raised);
            k++;
        }
        assembly {
            mstore(ids, k)
            mstore(shares, k)
            mstore(caps, k)
            mstore(raised, k)
        }
    }

    /// @dev Largest share any sale would owe if a cohort of `shareBps` were added for `projectId`
    function _worstReservedWith(uint256 projectId, uint16 shareBps) internal view returns (uint256 worst) {
        uint256 n = _activeCohorts.length;
        worst = _reservedFor(projectId) + shareBps;
        if (projectId != 0) return worst;
        // A general cohort adds to every project's sales: check the project with the most reserved
        for (uint256 i = 0; i < n; i++) {
            uint256 p = _cohorts[_activeCohorts[i]].projectId;
            if (p == 0) continue;
            uint256 r = _reservedFor(p) + shareBps;
            if (r > worst) worst = r;
        }
    }

    /// @dev Share reserved against a sale of `projectId`: general cohorts plus that project's
    function _reservedFor(uint256 projectId) internal view returns (uint256 total) {
        uint256 n = _activeCohorts.length;
        for (uint256 i = 0; i < n; i++) {
            uint256 id = _activeCohorts[i];
            uint256 p = _cohorts[id].projectId;
            if (p == 0 || p == projectId) total += reservedBps(id);
        }
    }

    function _removeActive(uint256 cohortId) internal {
        uint256 n = _activeCohorts.length;
        for (uint256 i = 0; i < n; i++) {
            if (_activeCohorts[i] == cohortId) {
                _activeCohorts[i] = _activeCohorts[n - 1];
                _activeCohorts.pop();
                return;
            }
        }
    }

    /*//////////////////////////////////////////////////////////////
                                    VIEWS
    //////////////////////////////////////////////////////////////*/
    function getCohort(uint256 cohortId) external view returns (Cohort memory) {
        if (_cohorts[cohortId].status == Status.NONE) revert Errors.InvalidInput("Invalid cohort ID");
        return _cohorts[cohortId];
    }

    /// @notice Cohorts raising or collecting
    function getActiveCohorts() external view returns (uint256[] memory) {
        return _activeCohorts;
    }

    /// @notice Share reserved against a sale of `projectId` (0 = untagged sale)
    function reservedFor(uint256 projectId) external view returns (uint256) {
        return _reservedFor(projectId);
    }

    function getInvestmentAmountByToken(uint256 tokenId) external view returns (uint256) {
        return investmentByToken[tokenId];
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
