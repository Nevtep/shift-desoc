// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";

/// @title ParamController
/// @notice Manages community parameters including verification settings and fee schedules
/// @dev Provides governance-controlled parameter management for community-specific configurations
contract ParamController {
    /// @notice Batch bootstrap config passed from CommunityRegistry during one-tx community creation
    struct BootstrapConfig {
        uint256 verifierPanelSize;
        uint256 verifierMin;
        uint256 maxPanelsPerEpoch;
        bool useVPTWeighting;
        uint256 maxWeightPerVerifier;
        uint256 cooldownAfterFraud;
        uint256 debateWindow;
        uint256 voteWindow;
        uint256 executionDelay;
        uint16 investorShareCapBps;
        uint16 workShareBps;
    }

    /// @notice Fee period structure for time-based fee changes
    struct FeePeriod { 
        uint64 start; 
        uint64 end; 
        uint32 bps; 
    }
    
    /// @notice Community registry reference (set once post-deploy)
    ICommunityRegistry public communityRegistry;

    /// @notice Bootstrap authority for this local deployment unit
    address public immutable systemAdmin;

    /// @notice Tracks whether registry has been wired
    bool public registrySet;
    
    /// @notice Fee schedule storage
    mapping(uint256 => FeePeriod[]) internal _periods;
    
    /// @notice Parameter storage by community and key
    mapping(uint256 => mapping(bytes32 => uint256)) public uintParams;
    mapping(uint256 => mapping(bytes32 => bool)) public boolParams;
    mapping(uint256 => mapping(bytes32 => address[])) public addressArrayParams;
    
    /// @notice Parameter keys for governance system
    bytes32 public constant DEBATE_WINDOW = keccak256("DEBATE_WINDOW");
    bytes32 public constant VOTE_WINDOW = keccak256("VOTE_WINDOW");
    bytes32 public constant EXECUTION_DELAY = keccak256("EXECUTION_DELAY");
    
    
    /// @notice Parameter keys for economic system
    /// @notice Maximum total share of each sale committed to investor cohorts (bps)
    bytes32 public constant INVESTOR_SHARE_CAP_BPS = keccak256("INVESTOR_SHARE_CAP_BPS");
    /// @notice Part of what investors do not take that goes to positions; the rest is the treasury's (bps)
    bytes32 public constant WORK_SHARE_BPS = keccak256("WORK_SHARE_BPS");
    /// @notice How long investors may object to a new Marketplace currency while a cohort is owed
    bytes32 public constant CURRENCY_OBJECTION_WINDOW = keccak256("CURRENCY_OBJECTION_WINDOW");
    bytes32 public constant FEE_ON_WITHDRAW = keccak256("FEE_ON_WITHDRAW");
    bytes32 public constant BACKING_ASSETS = keccak256("BACKING_ASSETS");
    
    /// @notice Parameter keys for cohort system
    bytes32 public constant MAX_INVESTOR_COHORTS_ACTIVE = keccak256("MAX_INVESTOR_COHORTS_ACTIVE");
    
    /// @notice Parameter keys for verifier system
    /// @notice Membership token holdings cap keys (SHI-285)
    bytes32 public constant MAX_VOTING_SHARE_BPS = keccak256("MAX_VOTING_SHARE_BPS");
    bytes32 public constant CAP_MIN_MEMBERS = keccak256("CAP_MIN_MEMBERS");

    bytes32 public constant VERIFIER_PANEL_SIZE = keccak256("VERIFIER_PANEL_SIZE");
    bytes32 public constant VERIFIER_MIN = keccak256("VERIFIER_MIN");
    bytes32 public constant MAX_PANELS_PER_EPOCH = keccak256("MAX_PANELS_PER_EPOCH");
    bytes32 public constant USE_VPT_WEIGHTING = keccak256("USE_VPT_WEIGHTING");
    bytes32 public constant MAX_WEIGHT_PER_VERIFIER = keccak256("MAX_WEIGHT_PER_VERIFIER");
    bytes32 public constant COOLDOWN_AFTER_FRAUD = keccak256("COOLDOWN_AFTER_FRAUD");

    // Valuable action keys (0 or unset falls back to the ValuableActionRegistry defaults: 3 pending, 30 days)
    bytes32 public constant VALUABLE_ACTION_PENDING_CAP = keccak256("VALUABLE_ACTION_PENDING_CAP");
    bytes32 public constant VALUABLE_ACTION_PENDING_EXPIRY = keccak256("VALUABLE_ACTION_PENDING_EXPIRY");
    
    /// @notice Seconds the community store has to mark an order delivered (0 or unset = the Marketplace default)
    bytes32 public constant STORE_DELIVERY_PERIOD = keccak256("STORE_DELIVERY_PERIOD");

    /// @notice Seconds a buyer has to claim an order (0 or unset = the Marketplace default)
    bytes32 public constant STORE_CLAIM_WINDOW = keccak256("STORE_CLAIM_WINDOW");
    /// @notice Seconds each side has to answer a claim (0 or unset = the Marketplace default)
    bytes32 public constant STORE_CLAIM_ANSWER_PERIOD = keccak256("STORE_CLAIM_ANSWER_PERIOD");

    /// @notice Seconds the side that lost the jury of a work offer has to go to the arbitrator (0 = the WorkOffers default)
    bytes32 public constant WORK_OFFER_REVIEW_PERIOD = keccak256("WORK_OFFER_REVIEW_PERIOD");

    /// @notice Events
    event FeeScheduled(uint256 indexed communityId, FeePeriod p);
    event UintParamSet(uint256 indexed communityId, bytes32 indexed key, uint256 value);
    event BoolParamSet(uint256 indexed communityId, bytes32 indexed key, bool value);
    event AddressArrayParamSet(uint256 indexed communityId, bytes32 indexed key, address[] value);
    event CommunityRegistrySet(address registry);
    
    /// @notice Constructor
    /// @param _systemAdmin Address allowed to set the registry once
    constructor(address _systemAdmin) {
        if (_systemAdmin == address(0)) revert Errors.ZeroAddress();
        systemAdmin = _systemAdmin;
    }

    /// @notice Set the community registry (one-time wiring)
    /// @param registry CommunityRegistry address
    function setCommunityRegistry(address registry) external {
        if (msg.sender != systemAdmin) revert Errors.NotAuthorized(msg.sender);
        if (registry == address(0)) revert Errors.ZeroAddress();
        if (registrySet) revert Errors.InvalidInput("Registry already set");

        communityRegistry = ICommunityRegistry(registry);
        registrySet = true;
        emit CommunityRegistrySet(registry);
    }

    /// @notice Restrict writes to local timelock after wiring; bootstrap authority is temporary pre-handoff
    modifier onlyAuthorized(uint256 communityId) {
        if (!registrySet) revert Errors.InvalidInput("Registry not set");
        address timelock = communityRegistry.getTimelock(communityId);

        if (timelock == address(0)) {
            // Bootstrap path: only the deployment bootstrap authority for this local unit.
            // Community admin membership is still required to avoid bypassing registry scoping.
            if (msg.sender != systemAdmin || !communityRegistry.communityAdmins(communityId, msg.sender)) {
                revert Errors.NotAuthorized(msg.sender);
            }
        } else {
            if (msg.sender != timelock) revert Errors.NotAuthorized(msg.sender);
        }
        _;
    }

    /// @notice Restrict to the registry for initialization helpers
    modifier onlyCommunityRegistry() {
        if (msg.sender != address(communityRegistry)) revert Errors.NotAuthorized(msg.sender);
        _;
    }
    
    /// @notice Schedule a fee change for a community
    /// @param communityId Community identifier
    /// @param p Fee period configuration
    function scheduleFeeChange(uint256 communityId, FeePeriod calldata p) external onlyAuthorized(communityId) {
        if (p.start >= p.end) revert Errors.InvalidInput("Invalid time period");
        if (p.bps > 10000) revert Errors.InvalidInput("Fee too high");
        
        _periods[communityId].push(p);
        emit FeeScheduled(communityId, p);
    }
    
    /// @notice Get current fee basis points for a community
    /// @param communityId Community identifier
    /// @return Current fee in basis points
    function currentFeeBps(uint256 communityId) external view returns (uint32) {
        uint64 ts = uint64(block.timestamp);
        FeePeriod[] storage arr = _periods[communityId];
        
        for (uint256 i = 0; i < arr.length; i++) {
            if (ts >= arr[i].start && ts <= arr[i].end) {
                return arr[i].bps;
            }
        }
        return 0;
    }
    
    /// @notice Set uint256 parameter for a community
    /// @param communityId Community identifier
    /// @param key Parameter key
    /// @param value Parameter value
    function setUint256(uint256 communityId, bytes32 key, uint256 value) external onlyAuthorized(communityId) {
        // The holdings-cap keys keep the same bounds as setHoldingCapParams (0 resets to the token's fail-safe default)
        if (key == MAX_VOTING_SHARE_BPS) {
            if (value != 0) {
                if (value < 2500 || value > 4999) revert Errors.InvalidInput("Cap share out of range");
                _requireCapSatisfiable(value, _effectiveMinMembers(communityId));
            }
        } else if (key == CAP_MIN_MEMBERS) {
            if (value != 0) {
                if (value > type(uint32).max) revert Errors.InvalidInput("Cap min members out of range");
                _requireCapSatisfiable(_effectiveShareBps(communityId), value);
            }
        } else if (key == STORE_CLAIM_WINDOW || key == STORE_CLAIM_ANSWER_PERIOD) {
            // the upper bound keeps escrow from being locked behind an endless deadline
            if (value != 0 && (value < 1 days || value > 30 days)) {
                revert Errors.InvalidInput("Claim deadline out of range");
            }
        } else if (key == STORE_DELIVERY_PERIOD) {
            if (value != 0 && (value < 1 days || value > 90 days)) {
                revert Errors.InvalidInput("Delivery period out of range");
            }
        } else if (key == WORK_OFFER_REVIEW_PERIOD) {
            // the upper bound keeps the worker's payment from waiting forever
            if (value != 0 && (value < 1 days || value > 30 days)) {
                revert Errors.InvalidInput("Review period out of range");
            }
        }
        uintParams[communityId][key] = value;
        emit UintParamSet(communityId, key, value);
    }
    
    /// @notice Set bool parameter for a community
    /// @param communityId Community identifier
    /// @param key Parameter key
    /// @param value Parameter value
    function setBool(uint256 communityId, bytes32 key, bool value) external onlyAuthorized(communityId) {
        boolParams[communityId][key] = value;
        emit BoolParamSet(communityId, key, value);
    }
    
    /// @notice Get uint256 parameter for a community
    /// @param communityId Community identifier
    /// @param key Parameter key
    /// @return Parameter value (0 if not set)
    function getUint256(uint256 communityId, bytes32 key) external view returns (uint256) {
        return uintParams[communityId][key];
    }
    
    /// @notice Get bool parameter for a community
    /// @param communityId Community identifier
    /// @param key Parameter key
    /// @return Parameter value (false if not set)
    function getBool(uint256 communityId, bytes32 key) external view returns (bool) {
        return boolParams[communityId][key];
    }
    
    /// @notice Set address array parameter for a community
    /// @param communityId Community identifier
    /// @param key Parameter key
    /// @param value Parameter value
    function setAddressArray(uint256 communityId, bytes32 key, address[] calldata value) external onlyAuthorized(communityId) {
        addressArrayParams[communityId][key] = value;
        emit AddressArrayParamSet(communityId, key, value);
    }
    
    /// @notice Get address array parameter for a community
    /// @param communityId Community identifier
    /// @param key Parameter key
    /// @return Parameter value (empty array if not set)
    function getAddressArray(uint256 communityId, bytes32 key) external view returns (address[] memory) {
        return addressArrayParams[communityId][key];
    }
    
    /// @notice Set multiple verifier parameters at once
    /// @param communityId Community identifier
    /// @param verifierPanelSize Number of verifiers to select for panels
    /// @param verifierMin Minimum approvals needed from panel
    /// @param maxPanelsPerEpoch Maximum concurrent verification panels
    /// @param useVPTWeighting Whether to use VPT amounts as selection weights
    /// @param maxWeightPerVerifier Maximum weight any single verifier can have
    /// @param cooldownAfterFraud Cooldown period after fraud detection (seconds)
    function setVerifierParams(
        uint256 communityId,
        uint256 verifierPanelSize,
        uint256 verifierMin,
        uint256 maxPanelsPerEpoch,
        bool useVPTWeighting,
        uint256 maxWeightPerVerifier,
        uint256 cooldownAfterFraud
    ) external onlyAuthorized(communityId) {
        if (verifierMin > verifierPanelSize) revert Errors.InvalidInput("Min cannot exceed panel size");
        if (verifierPanelSize == 0) revert Errors.InvalidInput("Panel size cannot be zero");
        
        uintParams[communityId][VERIFIER_PANEL_SIZE] = verifierPanelSize;
        uintParams[communityId][VERIFIER_MIN] = verifierMin;
        uintParams[communityId][MAX_PANELS_PER_EPOCH] = maxPanelsPerEpoch;
        uintParams[communityId][MAX_WEIGHT_PER_VERIFIER] = maxWeightPerVerifier;
        uintParams[communityId][COOLDOWN_AFTER_FRAUD] = cooldownAfterFraud;
        boolParams[communityId][USE_VPT_WEIGHTING] = useVPTWeighting;
        
        emit UintParamSet(communityId, VERIFIER_PANEL_SIZE, verifierPanelSize);
        emit UintParamSet(communityId, VERIFIER_MIN, verifierMin);
        emit UintParamSet(communityId, MAX_PANELS_PER_EPOCH, maxPanelsPerEpoch);
        emit UintParamSet(communityId, MAX_WEIGHT_PER_VERIFIER, maxWeightPerVerifier);
        emit UintParamSet(communityId, COOLDOWN_AFTER_FRAUD, cooldownAfterFraud);
        emit BoolParamSet(communityId, USE_VPT_WEIGHTING, useVPTWeighting);
    }
    
    /// @notice Get all verifier parameters for a community
    /// @param communityId Community identifier
    /// @return verifierPanelSize Number of verifiers to select for panels
    /// @return verifierMin Minimum approvals needed from panel
    /// @return maxPanelsPerEpoch Maximum concurrent verification panels
    /// @return useVPTWeighting Whether to use VPT amounts as selection weights
    /// @return maxWeightPerVerifier Maximum weight any single verifier can have
    /// @return cooldownAfterFraud Cooldown period after fraud detection (seconds)
    function getVerifierParams(uint256 communityId) external view returns (
        uint256 verifierPanelSize,
        uint256 verifierMin,
        uint256 maxPanelsPerEpoch,
        bool useVPTWeighting,
        uint256 maxWeightPerVerifier,
        uint256 cooldownAfterFraud
    ) {
        verifierPanelSize = uintParams[communityId][VERIFIER_PANEL_SIZE];
        verifierMin = uintParams[communityId][VERIFIER_MIN];
        maxPanelsPerEpoch = uintParams[communityId][MAX_PANELS_PER_EPOCH];
        useVPTWeighting = boolParams[communityId][USE_VPT_WEIGHTING];
        maxWeightPerVerifier = uintParams[communityId][MAX_WEIGHT_PER_VERIFIER];
        cooldownAfterFraud = uintParams[communityId][COOLDOWN_AFTER_FRAUD];
    }
    
    /// @notice Set governance parameters for a community
    /// @param communityId Community identifier
    /// @param debateWindow Time for proposal debate (seconds)
    /// @param voteWindow Time for voting (seconds)
    /// @param executionDelay Time before execution (seconds)
    function setGovernanceParams(
        uint256 communityId,
        uint256 debateWindow,
        uint256 voteWindow,
        uint256 executionDelay
    ) external onlyAuthorized(communityId) {
        uintParams[communityId][DEBATE_WINDOW] = debateWindow;
        uintParams[communityId][VOTE_WINDOW] = voteWindow;
        uintParams[communityId][EXECUTION_DELAY] = executionDelay;
        
        emit UintParamSet(communityId, DEBATE_WINDOW, debateWindow);
        emit UintParamSet(communityId, VOTE_WINDOW, voteWindow);
        emit UintParamSet(communityId, EXECUTION_DELAY, executionDelay);
    }
    
    /// @notice Get governance parameters for a community
    /// @param communityId Community identifier
    /// @return debateWindow Time for proposal debate (seconds)
    /// @return voteWindow Time for voting (seconds)
    /// @return executionDelay Time before execution (seconds)
    function getGovernanceParams(uint256 communityId) external view returns (
        uint256 debateWindow,
        uint256 voteWindow,
        uint256 executionDelay
    ) {
        debateWindow = uintParams[communityId][DEBATE_WINDOW];
        voteWindow = uintParams[communityId][VOTE_WINDOW];
        executionDelay = uintParams[communityId][EXECUTION_DELAY];
    }
    
    

    

    
    /// @notice Set the membership holdings cap policy
    /// @param maxShareBps Max share of total supply one holder may acquire (2500..4999 bps)
    /// @param minMembers Holder count from which the cap applies (bootstrap rule), at least 1
    function setHoldingCapParams(uint256 communityId, uint16 maxShareBps, uint32 minMembers)
        external
        onlyAuthorized(communityId)
    {
        if (maxShareBps < 2500 || maxShareBps > 4999) revert Errors.InvalidInput("Cap share out of range");
        if (minMembers == 0) revert Errors.InvalidInput("Cap min members is zero");
        _requireCapSatisfiable(maxShareBps, minMembers);

        uintParams[communityId][MAX_VOTING_SHARE_BPS] = maxShareBps;
        uintParams[communityId][CAP_MIN_MEMBERS] = minMembers;

        emit UintParamSet(communityId, MAX_VOTING_SHARE_BPS, maxShareBps);
        emit UintParamSet(communityId, CAP_MIN_MEMBERS, minMembers);
    }

    /// @dev With fewer than 1/maxShare holders no distribution can satisfy the cap, which would brick mints and transfers
    function _requireCapSatisfiable(uint256 maxShareBps, uint256 minMembers) internal pure {
        if (minMembers * maxShareBps < 10_000) revert Errors.InvalidInput("Cap unsatisfiable");
    }

    /// @dev Effective values mirror the token's fail-safe defaults (3333 bps / 4 members when unset)
    function _effectiveShareBps(uint256 communityId) internal view returns (uint256 v) {
        v = uintParams[communityId][MAX_VOTING_SHARE_BPS];
        if (v == 0) v = 3333;
    }

    function _effectiveMinMembers(uint256 communityId) internal view returns (uint256 v) {
        v = uintParams[communityId][CAP_MIN_MEMBERS];
        if (v == 0) v = 4;
    }

    /// @notice Get the membership holdings cap policy (0 values mean "not initialized")
    function getHoldingCapParams(uint256 communityId) external view returns (uint16 maxShareBps, uint32 minMembers) {
        maxShareBps = uint16(uintParams[communityId][MAX_VOTING_SHARE_BPS]);
        minMembers = uint32(uintParams[communityId][CAP_MIN_MEMBERS]);
    }

    /// @notice Set the investor cap and the work/treasury split of what investors do not take
    /// @dev Lowering the cap never touches cohorts that already exist
    function setRevenuePolicy(uint256 communityId, uint16 investorShareCapBps, uint16 workShareBps)
        external
        onlyAuthorized(communityId)
    {
        _setRevenuePolicy(communityId, investorShareCapBps, workShareBps);
    }

    /// @notice Investor cap and work share (bps)
    function getRevenuePolicy(uint256 communityId)
        external
        view
        returns (uint16 investorShareCapBps, uint16 workShareBps)
    {
        investorShareCapBps = uint16(uintParams[communityId][INVESTOR_SHARE_CAP_BPS]);
        workShareBps = uint16(uintParams[communityId][WORK_SHARE_BPS]);
    }

    /// @notice How long investors may object to a new Marketplace currency (1 to 30 days)
    function setCurrencyObjectionWindow(uint256 communityId, uint256 window) external onlyAuthorized(communityId) {
        if (window < 1 days || window > 30 days) revert Errors.InvalidInput("Window out of range");
        uintParams[communityId][CURRENCY_OBJECTION_WINDOW] = window;
        emit UintParamSet(communityId, CURRENCY_OBJECTION_WINDOW, window);
    }

    /// @notice Set the maximum number of cohorts raising or collecting at the same time
    function setCohortParams(uint256 communityId, uint256 maxActiveCohortsLimit) external onlyAuthorized(communityId) {
        if (maxActiveCohortsLimit == 0) {
            revert Errors.InvalidInput("Max cohorts must be greater than 0");
        }
        uintParams[communityId][MAX_INVESTOR_COHORTS_ACTIVE] = maxActiveCohortsLimit;
        emit UintParamSet(communityId, MAX_INVESTOR_COHORTS_ACTIVE, maxActiveCohortsLimit);
    }

    /// @notice Maximum number of cohorts raising or collecting at the same time (0 = no limit)
    function getCohortParams(uint256 communityId) external view returns (uint256 maxActiveCohorts) {
        maxActiveCohorts = uintParams[communityId][MAX_INVESTOR_COHORTS_ACTIVE];
    }

    function _setRevenuePolicy(uint256 communityId, uint16 investorShareCapBps, uint16 workShareBps) internal {
        if (investorShareCapBps > 10000 || workShareBps > 10000) revert Errors.InvalidInput("Bps > 100%");
        uintParams[communityId][INVESTOR_SHARE_CAP_BPS] = investorShareCapBps;
        uintParams[communityId][WORK_SHARE_BPS] = workShareBps;
        emit UintParamSet(communityId, INVESTOR_SHARE_CAP_BPS, investorShareCapBps);
        emit UintParamSet(communityId, WORK_SHARE_BPS, workShareBps);
    }

    function _setDefaultCurrencyWindow(uint256 communityId) internal {
        uintParams[communityId][CURRENCY_OBJECTION_WINDOW] = 7 days;
        emit UintParamSet(communityId, CURRENCY_OBJECTION_WINDOW, 7 days);
    }

    /// @notice Initialize default parameters during community bootstrap (registry-only)
    /// @param communityId Community identifier
    /// @param deployerAdmin Expected community admin performing bootstrap
    function initializeDefaultParameters(uint256 communityId, address deployerAdmin) external onlyCommunityRegistry {
        address timelock = communityRegistry.getTimelock(communityId);
        if (timelock != address(0)) revert Errors.InvalidInput("Timelock already set");
        if (!communityRegistry.communityAdmins(communityId, deployerAdmin)) revert Errors.NotAuthorized(deployerAdmin);

        // Set default governance parameters (7 day debate, 3 day vote, 2 day execution delay)
        uintParams[communityId][DEBATE_WINDOW] = 7 days;
        uintParams[communityId][VOTE_WINDOW] = 3 days;
        uintParams[communityId][EXECUTION_DELAY] = 2 days;

        emit UintParamSet(communityId, DEBATE_WINDOW, 7 days);
        emit UintParamSet(communityId, VOTE_WINDOW, 3 days);
        emit UintParamSet(communityId, EXECUTION_DELAY, 2 days);

        // Default revenue policy: investors may take up to half of each sale; the rest is split 50/50
        _setRevenuePolicy(communityId, 5000, 5000);
        _setDefaultCurrencyWindow(communityId);

        // Default membership holdings cap (33.33% once at least 4 members hold tokens)
        uintParams[communityId][MAX_VOTING_SHARE_BPS] = 3333;
        uintParams[communityId][CAP_MIN_MEMBERS] = 4;
        emit UintParamSet(communityId, MAX_VOTING_SHARE_BPS, 3333);
        emit UintParamSet(communityId, CAP_MIN_MEMBERS, 4);

        // Default backing assets empty
        address[] memory emptyAssets = new address[](0);
        addressArrayParams[communityId][BACKING_ASSETS] = emptyAssets;
        emit AddressArrayParamSet(communityId, BACKING_ASSETS, emptyAssets);
    }

    /// @notice Batch bootstrap community parameters in one call (registry-only)
    /// @param communityId Community identifier
    /// @param deployerAdmin Expected bootstrap admin for this community
    /// @param config Full bootstrap parameter bundle
    function bootstrapConfigureFromRegistry(
        uint256 communityId,
        address deployerAdmin,
        BootstrapConfig calldata config
    ) external onlyCommunityRegistry {
        address timelock = communityRegistry.getTimelock(communityId);
        if (timelock != address(0)) revert Errors.InvalidInput("Timelock already set");
        if (!communityRegistry.communityAdmins(communityId, deployerAdmin)) revert Errors.NotAuthorized(deployerAdmin);

        if (config.verifierMin > config.verifierPanelSize) revert Errors.InvalidInput("Min cannot exceed panel size");
        if (config.verifierPanelSize == 0) revert Errors.InvalidInput("Panel size cannot be zero");
        uintParams[communityId][VERIFIER_PANEL_SIZE] = config.verifierPanelSize;
        uintParams[communityId][VERIFIER_MIN] = config.verifierMin;
        uintParams[communityId][MAX_PANELS_PER_EPOCH] = config.maxPanelsPerEpoch;
        uintParams[communityId][MAX_WEIGHT_PER_VERIFIER] = config.maxWeightPerVerifier;
        uintParams[communityId][COOLDOWN_AFTER_FRAUD] = config.cooldownAfterFraud;
        boolParams[communityId][USE_VPT_WEIGHTING] = config.useVPTWeighting;

        emit UintParamSet(communityId, VERIFIER_PANEL_SIZE, config.verifierPanelSize);
        emit UintParamSet(communityId, VERIFIER_MIN, config.verifierMin);
        emit UintParamSet(communityId, MAX_PANELS_PER_EPOCH, config.maxPanelsPerEpoch);
        emit UintParamSet(communityId, MAX_WEIGHT_PER_VERIFIER, config.maxWeightPerVerifier);
        emit UintParamSet(communityId, COOLDOWN_AFTER_FRAUD, config.cooldownAfterFraud);
        emit BoolParamSet(communityId, USE_VPT_WEIGHTING, config.useVPTWeighting);

        uintParams[communityId][DEBATE_WINDOW] = config.debateWindow;
        uintParams[communityId][VOTE_WINDOW] = config.voteWindow;
        uintParams[communityId][EXECUTION_DELAY] = config.executionDelay;

        emit UintParamSet(communityId, DEBATE_WINDOW, config.debateWindow);
        emit UintParamSet(communityId, VOTE_WINDOW, config.voteWindow);
        emit UintParamSet(communityId, EXECUTION_DELAY, config.executionDelay);

        _setRevenuePolicy(communityId, config.investorShareCapBps, config.workShareBps);
        _setDefaultCurrencyWindow(communityId);

        // Default membership holdings cap (33.33% once at least 4 members hold tokens)
        uintParams[communityId][MAX_VOTING_SHARE_BPS] = 3333;
        uintParams[communityId][CAP_MIN_MEMBERS] = 4;
        emit UintParamSet(communityId, MAX_VOTING_SHARE_BPS, 3333);
        emit UintParamSet(communityId, CAP_MIN_MEMBERS, 4);
    }
}
