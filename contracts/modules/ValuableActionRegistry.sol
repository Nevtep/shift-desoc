// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Types} from "../libs/Types.sol";
import {Errors} from "../libs/Errors.sol";
import {CommunityRegistry} from "./CommunityRegistry.sol";
import {IValuableActionSBT} from "../core/interfaces/IValuableActionSBT.sol";
import {IParamController} from "./interfaces/IParamController.sol";

interface IMemberCredential {
    function isMember(address account) external view returns (bool);
}

/// @title ValuableActionRegistry
/// @notice Registry for configurable valuable actions with verification parameters
/// @dev Manages work verification rules for the Engagements system with enhanced governance integration
contract ValuableActionRegistry is AccessManaged {

    /// @notice Emitted when a new valuable action is created
    event ValuableActionCreated(uint256 indexed id, Types.ValuableAction valuableAction, address indexed creator);
    
    /// @notice Emitted when a valuable action is updated
    event ValuableActionUpdated(uint256 indexed id, Types.ValuableAction valuableAction, address indexed updater);
    
    /// @notice Emitted when a valuable action is activated after governance approval
    event ValuableActionActivated(uint256 indexed id, uint256 indexed proposalId);
    
    /// @notice Emitted when a valuable action is deactivated
    event ValuableActionDeactivated(uint256 indexed id, address indexed deactivator);
    
    /// @notice Emitted when a pending valuable action is cancelled by its proposer or, after expiry, by anyone
    event ValuableActionPendingCancelled(uint256 indexed id, address indexed caller);

    /// @notice Emitted when governance rejects a pending valuable action
    event ValuableActionPendingRejected(uint256 indexed id, address indexed caller);

    /// @notice Emitted when moderator status is changed
    event ModeratorUpdated(address indexed account, bool isModerator, address indexed updater);

    /// @notice Emitted when an engagement SBT is issued
    event EngagementIssued(address indexed to, uint256 indexed tokenId, Types.EngagementSubtype subtype, bytes32 indexed actionTypeId);

    /// @notice Emitted when a position SBT is issued
    event PositionIssued(address indexed to, uint256 indexed tokenId, bytes32 indexed positionTypeId, uint32 points);

    /// @notice Emitted when an investment SBT is issued
    event InvestmentIssued(address indexed to, uint256 indexed tokenId, uint256 indexed cohortId, uint128 weight);

    /// @notice Emitted when a role record is issued from a closed position
    event RoleIssued(address indexed to, uint256 indexed tokenId, bytes32 indexed roleTypeId, uint32 points, uint64 issuedAt, uint64 endedAt, uint8 closeOutcome);

    /// @notice Counter for valuable action IDs
    uint256 public lastId;

    /// @notice Immutable community scope for this registry instance
    uint256 public immutable communityId;
    
    /// @notice Mapping from valuable action ID to configuration
    mapping(uint256 => Types.ValuableAction) public valuableActionsById;

    /// @notice Community affiliation by action is constant in single-community mode
    /// @dev Exposed through `communityByActionId(uint256)` for ABI compatibility.
    
    /// @notice Mapping from address to moderator status
    mapping(address => bool) public isModerator;
    
    /// @notice Mapping to track active/inactive valuable actions
    mapping(uint256 => bool) public isActive;
    
    /// @notice Mapping to track pending valuable actions awaiting governance activation (by proposal ref)
    mapping(uint256 => bytes32) public pendingValuableActions; // valuableActionId => proposalRef

    /// @notice Default pending actions allowed per proposer when ParamController has no value
    uint256 public constant DEFAULT_PENDING_CAP = 3;

    /// @notice Default pending lifetime when ParamController has no value
    uint256 public constant DEFAULT_PENDING_EXPIRY = 30 days;

    /// @notice ParamController keys (keccak256 of the name, same convention as ParamController constants)
    bytes32 public constant PENDING_CAP_KEY = keccak256("VALUABLE_ACTION_PENDING_CAP");
    bytes32 public constant PENDING_EXPIRY_KEY = keccak256("VALUABLE_ACTION_PENDING_EXPIRY");

    /// @notice Member who proposed a pending action (address(0) for authority-proposed actions)
    mapping(uint256 => address) public pendingProposer;

    /// @notice Pending expiry timestamp (0 means the pending action never expires)
    mapping(uint256 => uint64) public pendingExpiresAt;

    /// @notice Pending actions currently held per member proposer
    mapping(address => uint256) public pendingCountByProposer;

    /// @notice Track proposal refs already used to prevent reuse
    mapping(bytes32 => bool) public proposalRefUsed;

    /// @notice Global allowlist for modules that can call issuance functions
    mapping(address => bool) public isIssuanceModule;

    /// @notice Optional allowlist narrowing for this community instance
    mapping(address => bool) internal _isCommunityIssuanceModule;

    /// @notice Toggle to enforce local narrowing
    bool internal _communityNarrowingEnabled;

    /// @notice Pause switch for issuance
    bool public issuancePaused;

    /// @notice ValuableActionSBT contract used for minting typed SBTs
    address public valuableActionSBT;
    
    /// @notice CommunityRegistry for resolving per-community module addresses
    CommunityRegistry public immutable communityRegistry;
    
    /// @notice System for founder verification (single-community bootstrap security)
    mapping(address => bool) internal _founderWhitelist;
    address[] internal _communityFounders;

    /// @notice Ensure issuance is not paused and SBT set
    modifier issuanceEnabled() {
        if (issuancePaused) revert Errors.InvalidInput("Issuance paused");
        if (valuableActionSBT == address(0)) revert Errors.ZeroAddress();
        _;
    }

    /// @notice Initialize the registry
    /// @param manager AccessManager authority
    /// @param _communityRegistry CommunityRegistry contract address
    /// @param initialModerator Address to seed as initial moderator
    /// @param _communityId Immutable community scope for this registry instance
    constructor(address manager, address _communityRegistry, address initialModerator, uint256 _communityId) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_communityRegistry == address(0)) revert Errors.ZeroAddress();
        if (initialModerator == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");
        communityRegistry = CommunityRegistry(_communityRegistry);
        communityId = _communityId;
        
        // Seed first moderator so updates can be performed via AccessManager.execute
        isModerator[initialModerator] = true;
        emit ModeratorUpdated(initialModerator, true, msg.sender);
    }

    /// @notice Set the ValuableActionSBT contract address
    /// @param sbt Address of the SBT contract
    function setValuableActionSBT(address sbt) external restricted {
        if (sbt == address(0)) revert Errors.ZeroAddress();
        valuableActionSBT = sbt;
    }

    /// @notice Set issuance pause state
    /// @param paused Whether issuance should be paused
    function setIssuancePaused(bool paused) external restricted {
        issuancePaused = paused;
    }

    /// @notice Allow or disallow a module globally for issuance
    /// @param module Module address
    /// @param allowed Whether the module is allowed
    function setIssuanceModule(address module, bool allowed) external restricted {
        if (module == address(0)) revert Errors.ZeroAddress();
        isIssuanceModule[module] = allowed;
    }

    /// @notice Toggle community-level narrowing for issuance modules
    /// @param enabled Whether narrowing is enabled
    function setCommunityNarrowing(bool enabled) external restricted {
        _communityNarrowingEnabled = enabled;
    }

    /// @notice Allow or disallow a module for a specific community (only applies if narrowing is enabled)
    /// @param module Module address
    /// @param allowed Whether the module is allowed
    function setCommunityIssuanceModule(address module, bool allowed) external restricted {
        if (module == address(0)) revert Errors.ZeroAddress();
        _isCommunityIssuanceModule[module] = allowed;
    }

    /// @notice Set moderator status for an address
    /// @param who Address to set moderator status for
    /// @param status Whether the address should be a moderator
    function setModerator(address who, bool status) external restricted {
        if (who == address(0)) revert Errors.ZeroAddress();
        
        isModerator[who] = status;
        emit ModeratorUpdated(who, status, msg.sender);
    }

    /// @notice Add founder to whitelist for community bootstrap
    /// @param founder Address to add as founder
    function addFounder(address founder) external restricted {
        if (founder == address(0)) revert Errors.ZeroAddress();
        
        if (!_founderWhitelist[founder]) {
            _founderWhitelist[founder] = true;
            _communityFounders.push(founder);
        }
    }

    /// @notice Propose a valuable action as a community member; it stays pending until governance activates it
    /// @dev Caller must hold the member SBT (`CredentialManager.isMember`); the MembershipToken
    ///      (governance power) is not read. Spam is bounded by a per-proposer pending cap and a
    ///      pending expiry, both read from ParamController (defaults apply when unset). No deposit.
    ///      The proposal ref is derived on-chain as `keccak256(abi.encode(block.chainid, address(this), id))`
    ///      (read it back with `pendingValuableActions(id)` for `activateFromGovernance`), so no member can
    ///      pre-empt another proposer or an authority/bootstrap ref.
    /// @param params Valuable action configuration
    /// @return valuableActionId The ID of the created valuable action
    function proposeValuableAction(
        Types.ValuableAction calldata params
    ) external returns (uint256 valuableActionId) {
        CommunityRegistry.ModuleAddresses memory modules = _requireConfigured();
        if (!IMemberCredential(modules.credentialManager).isMember(msg.sender)) {
            revert Errors.NotAuthorized(msg.sender);
        }

        IParamController controller = IParamController(modules.paramController);
        uint256 cap = controller.getUint256(communityId, PENDING_CAP_KEY);
        if (cap == 0) cap = DEFAULT_PENDING_CAP;
        if (pendingCountByProposer[msg.sender] >= cap) revert Errors.InvalidInput("Pending cap reached");
        uint256 lifetime = controller.getUint256(communityId, PENDING_EXPIRY_KEY);
        if (lifetime == 0) lifetime = DEFAULT_PENDING_EXPIRY;

        valuableActionId = _propose(params, bytes32(0));
        pendingProposer[valuableActionId] = msg.sender;
        pendingExpiresAt[valuableActionId] = uint64(block.timestamp + lifetime);
        pendingCountByProposer[msg.sender]++;
    }

    /// @notice Propose a valuable action through the authority path (admin, bootstrap or governance)
    /// @dev Restricted. No member check, no proposer cap and no expiry; used when the authority itself proposes.
    function proposeValuableActionByAuthority(
        Types.ValuableAction calldata params,
        bytes32 proposalRef
    ) external restricted returns (uint256 valuableActionId) {
        _requireConfigured();
        if (proposalRef == bytes32(0)) revert Errors.InvalidInput("Missing proposal ref");
        valuableActionId = _propose(params, proposalRef);
    }

    /// @notice Cancel a pending valuable action
    /// @dev The proposer can cancel at any time; anyone can once the pending action has expired.
    /// @param valuableActionId ID of the pending valuable action
    function cancelPendingValuableAction(uint256 valuableActionId) external {
        if (pendingValuableActions[valuableActionId] == bytes32(0)) revert Errors.InvalidInput("Not pending");
        uint64 expiresAt = pendingExpiresAt[valuableActionId];
        bool expired = expiresAt != 0 && block.timestamp >= expiresAt;
        if (msg.sender != pendingProposer[valuableActionId] && !expired) revert Errors.NotAuthorized(msg.sender);

        _clearPending(valuableActionId);
        emit ValuableActionPendingCancelled(valuableActionId, msg.sender);
    }

    /// @notice Reject a pending valuable action (governance or admin)
    /// @param valuableActionId ID of the pending valuable action
    function rejectPendingValuableAction(uint256 valuableActionId) external restricted {
        if (pendingValuableActions[valuableActionId] == bytes32(0)) revert Errors.InvalidInput("Not pending");

        _clearPending(valuableActionId);
        emit ValuableActionPendingRejected(valuableActionId, msg.sender);
    }

    /// @notice Activate valuable action after governance approval
    /// @param valuableActionId ID of the valuable action
    /// @param proposalRef Reference used when the action was proposed
    function activateFromGovernance(uint256 valuableActionId, bytes32 proposalRef) external restricted {
        if (!_exists(valuableActionId)) revert Errors.InvalidValuableAction(valuableActionId);
        if (proposalRef == bytes32(0)) revert Errors.InvalidInput("Missing proposal ref");
        if (pendingValuableActions[valuableActionId] != proposalRef) {
            revert Errors.InvalidInput("Proposal ref mismatch");
        }
        uint64 expiresAt = pendingExpiresAt[valuableActionId];
        if (expiresAt != 0 && block.timestamp >= expiresAt) revert Errors.InvalidInput("Pending action expired");

        isActive[valuableActionId] = true;
        _clearPending(valuableActionId);

        emit ValuableActionActivated(valuableActionId, uint256(bytes32(proposalRef)));
    }

    /// @notice Update an existing valuable action
    /// @param id ID of the valuable action to update
    /// @param params New configuration for the valuable action
    function update(uint256 id, Types.ValuableAction calldata params) external restricted {
        if (!_exists(id)) revert Errors.InvalidValuableAction(id);
        if (!isActive[id]) revert Errors.InvalidValuableAction(id);
        
        _validateValuableAction(params);
        
        valuableActionsById[id] = params;
        emit ValuableActionUpdated(id, params, msg.sender);
    }

    /// @notice Deactivate a valuable action (cannot be used for new claims)
    /// @param id ID of the valuable action to deactivate
    function deactivate(uint256 id) external restricted {
        if (!_exists(id)) revert Errors.InvalidValuableAction(id);
        if (!isActive[id]) revert Errors.InvalidValuableAction(id);
        
        isActive[id] = false;
        emit ValuableActionDeactivated(id, msg.sender);
    }

    /// @notice Issue the engagement SBT for a verified engagement (called by Engagements)
    /// @dev Same guards as issueEngagement (issuancePaused, SBT set) so the pause switch also covers
    ///      verified engagements; kept separate so the Engagements role does not reach authority issuance.
    function issueVerifiedEngagement(
        address to,
        Types.EngagementSubtype subtype,
        bytes32 actionTypeId,
        bytes calldata metadata
    ) external restricted issuanceEnabled returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (actionTypeId == bytes32(0)) revert Errors.InvalidInput("Missing actionTypeId");

        tokenId = IValuableActionSBT(valuableActionSBT).mintEngagement(to, subtype, actionTypeId, metadata);
        emit EngagementIssued(to, tokenId, subtype, actionTypeId);
    }

    /// @notice Issue an engagement SBT (WORK/ROLE/CREDENTIAL)
    /// @param to Recipient address
    /// @param subtype Engagement subtype
    /// @param actionTypeId Identifier for the engagement action definition
    /// @param metadata Arbitrary metadata payload (schema defined by metadataSchemaId)
    function issueEngagement(
        address to,
        Types.EngagementSubtype subtype,
        bytes32 actionTypeId,
        bytes calldata metadata
    ) external restricted issuanceEnabled returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (actionTypeId == bytes32(0)) revert Errors.InvalidInput("Missing actionTypeId");

        tokenId = IValuableActionSBT(valuableActionSBT).mintEngagement(to, subtype, actionTypeId, metadata);
        emit EngagementIssued(to, tokenId, subtype, actionTypeId);
    }

    /// @notice Issue a position SBT
    /// @param to Recipient address
    /// @param positionTypeId Role/position type identifier
    /// @param points Points weight for revenue routing
    /// @param metadata Arbitrary metadata payload (schema defined by manager)
    function issuePosition(
        address to,
        bytes32 positionTypeId,
        uint32 points,
        bytes calldata metadata
    ) external restricted issuanceEnabled returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (positionTypeId == bytes32(0)) revert Errors.InvalidInput("Missing positionTypeId");
        if (points == 0) revert Errors.InvalidInput("Points cannot be zero");

        tokenId = IValuableActionSBT(valuableActionSBT).mintPosition(to, positionTypeId, points, metadata);
        emit PositionIssued(to, tokenId, positionTypeId, points);
    }

    /// @notice Issue an investment SBT
    /// @param to Recipient address
    /// @param cohortId Cohort identifier
    /// @param weight Weight used for revenue share in cohort
    /// @param metadata Arbitrary metadata payload (schema defined by manager)
    function issueInvestment(
        address to,
        uint256 cohortId,
        uint128 weight,
        bytes calldata metadata
    ) external restricted issuanceEnabled returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (cohortId == 0) revert Errors.InvalidInput("Missing cohortId");
        if (weight == 0) revert Errors.InvalidInput("Weight cannot be zero");

        tokenId = IValuableActionSBT(valuableActionSBT).mintInvestment(to, cohortId, weight, metadata);
        emit InvestmentIssued(to, tokenId, cohortId, weight);
    }

    /// @notice Close a position token and stamp outcome
    function closePositionToken(
        uint256 positionTokenId,
        uint8 outcome
    ) external restricted issuanceEnabled {
        IValuableActionSBT.TokenData memory data = IValuableActionSBT(valuableActionSBT).getTokenData(positionTokenId);
        if (data.kind != IValuableActionSBT.TokenKind.POSITION) revert Errors.InvalidInput("Not a position token");
        if (data.communityId != communityId) revert Errors.InvalidInput("Community mismatch");
        if (data.endedAt != 0) revert Errors.InvalidInput("Position already closed");

        IValuableActionSBT(valuableActionSBT).closePositionToken(positionTokenId, outcome);
    }

    /// @notice Issue a role record derived from a closed position
    function issueRoleFromPosition(
        address to,
        bytes32 roleTypeId,
        uint32 points,
        uint64 issuedAt,
        uint64 endedAt,
        uint8 closeOutcome,
        bytes calldata metadata
    ) external restricted issuanceEnabled returns (uint256 tokenId) {
        if (to == address(0)) revert Errors.ZeroAddress();
        if (roleTypeId == bytes32(0)) revert Errors.InvalidInput("Missing roleTypeId");
        if (issuedAt == 0) revert Errors.InvalidInput("Missing issuedAt");
        if (endedAt < issuedAt) revert Errors.InvalidInput("endedAt before issuedAt");

        tokenId = IValuableActionSBT(valuableActionSBT).mintRoleFromPosition(
            to,
            roleTypeId,
            points,
            issuedAt,
            endedAt,
            closeOutcome,
            metadata
        );

        emit RoleIssued(to, tokenId, roleTypeId, points, issuedAt, endedAt, closeOutcome);
    }

    /// @notice Get valuable action configuration
    /// @param id Valuable action ID
    /// @return action The valuable action configuration
    function getValuableAction(uint256 id) external view returns (Types.ValuableAction memory action) {
        if (!_exists(id)) revert Errors.InvalidValuableAction(id);
        return valuableActionsById[id];
    }

    /// @notice Check if a valuable action exists and is active
    /// @param id Valuable action ID
    /// @return Whether the valuable action is active
    function isValuableActionActive(uint256 id) external view returns (bool) {
        return _exists(id) && isActive[id];
    }

    /// @notice Get all active valuable action IDs
    /// @return ids Array of active valuable action IDs
    function getActiveValuableActions() external view returns (uint256[] memory ids) {
        uint256 activeCount = 0;
        
        // Count active actions
        for (uint256 i = 1; i <= lastId; i++) {
            if (isActive[i]) activeCount++;
        }
        
        // Build array of active IDs
        ids = new uint256[](activeCount);
        uint256 index = 0;
        for (uint256 i = 1; i <= lastId; i++) {
            if (isActive[i]) {
                ids[index++] = i;
            }
        }
    }

    /// @notice Get founders for this community-scoped registry
    /// @return founders Array of founder addresses
    function getCommunityFounders() external view returns (address[] memory founders) {
        return _communityFounders;
    }

    function founderWhitelist(address founder) external view returns (bool) {
        return _founderWhitelist[founder];
    }

    function isCommunityIssuanceModule(address module) external view returns (bool) {
        return _isCommunityIssuanceModule[module];
    }

    function communityNarrowingEnabled() external view returns (bool) {
        return _communityNarrowingEnabled;
    }

    function communityByActionId(uint256 valuableActionId) external view returns (uint256) {
        if (!_exists(valuableActionId)) revert Errors.InvalidValuableAction(valuableActionId);
        return communityId;
    }

    function _requireConfigured() internal view returns (CommunityRegistry.ModuleAddresses memory modules) {
        modules = communityRegistry.getCommunityModules(communityId);
        if (modules.timelock == address(0) || modules.governor == address(0)) {
            revert Errors.InvalidInput("Community not configured");
        }
        if (modules.valuableActionRegistry != address(this)) {
            revert Errors.InvalidInput("Registry mismatch");
        }
    }

    /// @dev A zero `proposalRef` means "derive it from the new id" (member path); the authority path passes its own.
    function _propose(Types.ValuableAction calldata params, bytes32 proposalRef) internal returns (uint256 id) {
        bool derive = proposalRef == bytes32(0);
        if (!derive && proposalRefUsed[proposalRef]) revert Errors.InvalidInput("Proposal ref already used");

        _validateValuableAction(params);

        id = ++lastId;
        if (derive) proposalRef = keccak256(abi.encode(block.chainid, address(this), id));
        if (derive && proposalRefUsed[proposalRef]) revert Errors.InvalidInput("Proposal ref already used");
        valuableActionsById[id] = params;
        pendingValuableActions[id] = proposalRef;
        proposalRefUsed[proposalRef] = true;

        emit ValuableActionCreated(id, params, msg.sender);
    }

    /// @dev Remove pending state and free the proposer's slot (the proposal ref stays used)
    function _clearPending(uint256 id) internal {
        address proposer = pendingProposer[id];
        if (proposer != address(0)) {
            pendingCountByProposer[proposer]--;
            delete pendingProposer[id];
        }
        delete pendingExpiresAt[id];
        delete pendingValuableActions[id];
    }

    /// @dev Validate valuable action configuration
    /// @param params Valuable action to validate
    function _validateValuableAction(Types.ValuableAction calldata params) internal pure {
        // Validate basic parameters
        if (params.membershipTokenReward == 0) revert Errors.InvalidInput("MembershipToken reward cannot be zero");
        if (params.jurorsMin == 0) revert Errors.InvalidInput("Minimum jurors cannot be zero");
        if (params.panelSize == 0) revert Errors.InvalidInput("Panel size cannot be zero");
        if (params.jurorsMin > params.panelSize) {
            revert Errors.InvalidInput("Minimum jurors cannot exceed panel size");
        }
        if (params.verifyWindow == 0) revert Errors.InvalidInput("Verify window cannot be zero");
        if (params.slashVerifierBps > 10000) {
            revert Errors.InvalidInput("Slash rate cannot exceed 100%");
        }
        if (bytes(params.evidenceSpecCID).length == 0) {
            revert Errors.InvalidInput("Evidence spec CID cannot be empty");
        }
        if (params.cooldownPeriod == 0) revert Errors.InvalidInput("Cooldown period cannot be zero");
    }

    /// @dev Check if a valuable action exists
    /// @param id Valuable action ID
    /// @return Whether the valuable action exists
    function _exists(uint256 id) internal view returns (bool) {
        return id > 0 && id <= lastId;
    }
}