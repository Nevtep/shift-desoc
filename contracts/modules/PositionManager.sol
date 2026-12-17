// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {IERC721} from "@openzeppelin/contracts/token/ERC721/IERC721.sol";
import {Errors} from "../libs/Errors.sol";
import {ValuableActionRegistry} from "./ValuableActionRegistry.sol";
import {IValuableActionSBT} from "../core/interfaces/IValuableActionSBT.sol";
interface IRevenueRouter {
    function registerPosition(uint256 tokenId) external;
    function unregisterPosition(uint256 tokenId) external;
}

interface IMembershipTokenMinter {
    function mint(address to, uint256 amount, string calldata reason) external;
}

interface IPositionCount {
    function activePositions(bytes32 roleTypeId) external view returns (uint32);
}

/// @title PositionManager
/// @notice Manages position definitions, applications, assignments, and closures with ROLE minting on SUCCESS
contract PositionManager is AccessManaged {
    /*//////////////////////////////////////////////////////////////
                                    EVENTS
    //////////////////////////////////////////////////////////////*/
    event PositionTypeDefined(bytes32 indexed roleTypeId, uint256 indexed communityId, uint32 points, bool active);
    event PositionApplied(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId, uint256 communityId);
    event PositionAssigned(uint256 indexed appId, address indexed applicant, uint256 indexed positionTokenId);
    event PositionClosed(
        uint256 indexed positionTokenId,
        address indexed holder,
        CloseOutcome outcome,
        uint64 endedAt,
        uint256 roleTokenId
    );
    event PositionTypeCapSet(bytes32 indexed roleTypeId, uint32 cap);
    /// @notice The MembershipToken amount a holder receives when a position of this type is assigned
    event PositionTypeMembershipGrantSet(bytes32 indexed roleTypeId, uint256 amount);
    event PositionMembershipGranted(address indexed holder, bytes32 indexed roleTypeId, uint256 amount);
    /// @notice The grant could not be minted (holdings cap, supply cap); the position was still assigned
    event PositionMembershipSkipped(address indexed holder, bytes32 indexed roleTypeId, uint256 amount);
    event RevenueRouterUpdated(address indexed router);
    event PositionRejected(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId, bytes reason);
    event PositionWithdrawn(uint256 indexed appId, address indexed applicant, bytes32 indexed roleTypeId);
    /// @notice A position assigned directly, without an application
    event PositionAppointed(address indexed holder, bytes32 indexed roleTypeId, uint256 indexed positionTokenId);

    /*//////////////////////////////////////////////////////////////
                                   STRUCTS
    //////////////////////////////////////////////////////////////*/
    struct PositionType {
        bytes32 roleTypeId;
        uint32 points;
        bool active;
    }

    struct PositionApplication {
        address applicant;
        bytes32 roleTypeId;
        bytes evidence;
        uint8 status; // 1 = pending, 2 = approved, 3 = rejected, 4 = withdrawn
        uint256 positionTokenId;
    }

    enum CloseOutcome {
        SUCCESS,
        NEUTRAL,
        NEGATIVE
    }

    /*//////////////////////////////////////////////////////////////
                                   STORAGE
    //////////////////////////////////////////////////////////////*/
    uint8 private constant STATUS_PENDING = 1;
    uint8 private constant STATUS_APPROVED = 2;
    uint8 private constant STATUS_REJECTED = 3;
    uint8 private constant STATUS_WITHDRAWN = 4;

    ValuableActionRegistry public immutable valuableActionRegistry;
    IValuableActionSBT public immutable valuableActionSBT;
    uint256 public immutable communityId;
    IMembershipTokenMinter public immutable membershipToken;
    IRevenueRouter public revenueRouter;

    mapping(bytes32 => PositionType) public positionTypes;
    mapping(uint256 => PositionApplication) public applications;
    uint256 public nextAppId = 1;
    /// @notice Optional holder cap per position type (0 = no limit)
    mapping(bytes32 => uint32) public maxHolders;
    /// @notice MembershipToken minted to the holder on assignment, per position type (0 = none). Governance weight
    ///         for the people who hold the cargo; revenue weight stays in `PositionType.points`.
    mapping(bytes32 => uint256) public membershipGrant;

    /*//////////////////////////////////////////////////////////////
                                 CONSTRUCTOR
    //////////////////////////////////////////////////////////////*/
    constructor(
        address manager,
        address _valuableActionRegistry,
        address _valuableActionSBT,
        address _membershipToken,
        uint256 _communityId
    ) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        if (_valuableActionRegistry == address(0)) revert Errors.ZeroAddress();
        if (_valuableActionSBT == address(0)) revert Errors.ZeroAddress();
        if (_membershipToken == address(0)) revert Errors.ZeroAddress();
        if (_communityId == 0) revert Errors.InvalidInput("Invalid communityId");

        valuableActionRegistry = ValuableActionRegistry(_valuableActionRegistry);
        valuableActionSBT = IValuableActionSBT(_valuableActionSBT);
        membershipToken = IMembershipTokenMinter(_membershipToken);
        communityId = _communityId;
    }

    /*//////////////////////////////////////////////////////////////
                            WIRING CONTROLS
    //////////////////////////////////////////////////////////////*/
    function setRevenueRouter(address router) external restricted {
        if (router == address(0)) revert Errors.ZeroAddress();
        revenueRouter = IRevenueRouter(router);
        emit RevenueRouterUpdated(router);
    }

    /*//////////////////////////////////////////////////////////////
                            POSITION TYPE MGMT
    //////////////////////////////////////////////////////////////*/
    function definePositionType(bytes32 roleTypeId, uint32 points, bool active)
        external
        restricted
    {
        if (roleTypeId == bytes32(0)) revert Errors.InvalidInput("Missing roleTypeId");
        if (points == 0) revert Errors.InvalidInput("Points cannot be zero");

        positionTypes[roleTypeId] = PositionType({
            roleTypeId: roleTypeId,
            points: points,
            active: active
        });

        emit PositionTypeDefined(roleTypeId, communityId, points, active);
    }

    /// @notice Set the MembershipToken a holder receives when a position of this type is assigned (0 = none).
    ///         Already assigned positions keep what they received; closing a position takes nothing back.
    function setPositionTypeMembershipGrant(bytes32 roleTypeId, uint256 amount) external restricted {
        if (positionTypes[roleTypeId].roleTypeId == bytes32(0)) revert Errors.InvalidInput("Unknown roleTypeId");
        membershipGrant[roleTypeId] = amount;
        emit PositionTypeMembershipGrantSet(roleTypeId, amount);
    }

    /// @notice Limit how many open positions of a type may exist (0 = no limit). Lowering it closes none
    function setPositionTypeCap(bytes32 roleTypeId, uint32 cap) external restricted {
        if (positionTypes[roleTypeId].roleTypeId == bytes32(0)) revert Errors.InvalidInput("Unknown roleTypeId");
        maxHolders[roleTypeId] = cap;
        emit PositionTypeCapSet(roleTypeId, cap);
    }

    /// @notice Open positions of a type, read from the SBT so a position ended anywhere frees its slot
    function activeHolders(bytes32 roleTypeId) public view returns (uint32) {
        return IPositionCount(address(valuableActionSBT)).activePositions(roleTypeId);
    }

    /*//////////////////////////////////////////////////////////////
                              APPLICATION FLOW
    //////////////////////////////////////////////////////////////*/
    function applyForPosition(bytes32 roleTypeId, bytes calldata evidence) external returns (uint256 appId) {
        PositionType memory positionType = positionTypes[roleTypeId];
        if (positionType.roleTypeId == bytes32(0)) revert Errors.InvalidInput("Unknown roleTypeId");
        if (!positionType.active) revert Errors.InvalidInput("Position type inactive");

        appId = nextAppId++;
        applications[appId] = PositionApplication({
            applicant: msg.sender,
            roleTypeId: roleTypeId,
            evidence: evidence,
            status: STATUS_PENDING,
            positionTokenId: 0
        });

        emit PositionApplied(appId, msg.sender, roleTypeId, communityId);
    }

    function approveApplication(uint256 appId, bytes calldata metadata)
        external
        restricted
        returns (uint256 positionTokenId)
    {
        PositionApplication storage application = applications[appId];
        if (application.status != STATUS_PENDING) revert Errors.InvalidInput("Application not pending");
        if (application.applicant == address(0)) revert Errors.InvalidInput("Application not found");

        positionTokenId = _assign(application.applicant, application.roleTypeId, metadata);

        application.status = STATUS_APPROVED;
        application.positionTokenId = positionTokenId;

        emit PositionAssigned(appId, application.applicant, positionTokenId);
    }

    /// @notice Appoint a holder without a prior application, so types and people fit in one proposal
    function appoint(address holder, bytes32 roleTypeId, bytes calldata metadata)
        external
        restricted
        returns (uint256 positionTokenId)
    {
        if (holder == address(0)) revert Errors.ZeroAddress();
        positionTokenId = _assign(holder, roleTypeId, metadata);
        emit PositionAppointed(holder, roleTypeId, positionTokenId);
    }

    /// @dev Every assignment: active type, holder cap, position SBT, revenue points and the type's membership grant
    function _assign(address holder, bytes32 roleTypeId, bytes calldata metadata)
        internal
        returns (uint256 positionTokenId)
    {
        PositionType memory positionType = positionTypes[roleTypeId];
        if (positionType.roleTypeId == bytes32(0)) revert Errors.InvalidInput("Unknown roleTypeId");
        if (!positionType.active) revert Errors.InvalidInput("Position type inactive");

        uint32 cap = maxHolders[roleTypeId];
        if (cap != 0 && activeHolders(roleTypeId) >= cap) {
            revert Errors.InvalidInput("Position type full");
        }

        positionTokenId = valuableActionRegistry.issuePosition(holder, roleTypeId, positionType.points, metadata);

        if (address(revenueRouter) == address(0)) revert Errors.InvalidInput("RevenueRouter not set");
        revenueRouter.registerPosition(positionTokenId);

        _grantMembership(holder, roleTypeId);
    }

    /// @dev A refused mint (holdings cap, supply cap) never blocks the assignment, like engagement rewards
    function _grantMembership(address holder, bytes32 roleTypeId) internal {
        uint256 amount = membershipGrant[roleTypeId];
        if (amount == 0) return;

        try membershipToken.mint(holder, amount, "Position assigned") {
            emit PositionMembershipGranted(holder, roleTypeId, amount);
        } catch {
            emit PositionMembershipSkipped(holder, roleTypeId, amount);
        }
    }

    /// @notice Reject a pending application. Same gate as `approveApplication` (a course verifier has no power here).
    function rejectApplication(uint256 appId, bytes calldata reason) external restricted {
        PositionApplication storage application = applications[appId];
        if (application.status != STATUS_PENDING) revert Errors.InvalidInput("Application not pending");

        application.status = STATUS_REJECTED;
        emit PositionRejected(appId, application.applicant, application.roleTypeId, reason);
    }

    /// @notice Applicant withdraws their own pending application.
    function withdrawApplication(uint256 appId) external {
        PositionApplication storage application = applications[appId];
        if (msg.sender != application.applicant) revert Errors.NotAuthorized(msg.sender);
        if (application.status != STATUS_PENDING) revert Errors.InvalidInput("Application not pending");

        application.status = STATUS_WITHDRAWN;
        emit PositionWithdrawn(appId, application.applicant, application.roleTypeId);
    }

    /*//////////////////////////////////////////////////////////////
                                POSITION CLOSE
    //////////////////////////////////////////////////////////////*/
    function closePosition(uint256 positionTokenId, CloseOutcome outcome, bytes calldata evidenceOrMetadata)
        external
        restricted
        returns (uint256 roleTokenId)
    {
        IValuableActionSBT.TokenData memory data = valuableActionSBT.getTokenData(positionTokenId);
        if (data.kind != IValuableActionSBT.TokenKind.POSITION) revert Errors.InvalidInput("Not a position token");
        if (data.endedAt != 0) revert Errors.InvalidInput("Position already closed");

        address holder = IERC721(address(valuableActionSBT)).ownerOf(positionTokenId);
        uint64 endedAt = uint64(block.timestamp);

        valuableActionRegistry.closePositionToken(positionTokenId, uint8(outcome));

        if (address(revenueRouter) == address(0)) revert Errors.InvalidInput("RevenueRouter not set");
        revenueRouter.unregisterPosition(positionTokenId);

        if (outcome == CloseOutcome.SUCCESS) {
            roleTokenId = valuableActionRegistry.issueRoleFromPosition(
                holder,
                data.roleTypeId,
                data.points,
                data.issuedAt,
                endedAt,
                uint8(outcome),
                evidenceOrMetadata
            );
        }

        emit PositionClosed(positionTokenId, holder, outcome, endedAt, roleTokenId);
    }
}
