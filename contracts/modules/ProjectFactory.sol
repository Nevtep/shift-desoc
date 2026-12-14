// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {AccessManaged} from "@openzeppelin/contracts/access/manager/AccessManaged.sol";
import {Errors} from "../libs/Errors.sol";

/// @title ProjectFactory
/// @notice Visibility registry for community projects (investment opportunities linked to cohorts and
///         valuable-action collections). No funding, no escrow: investing goes through cohorts.
/// @dev Writes are `restricted` (AccessManager ADMIN: the admin in Admin-managed mode, the community
///      timelock in Governance-managed mode). The original five `Project` fields stay first so the leading
///      outputs of the public `projects(uint256)` getter keep their positions.
contract ProjectFactory is AccessManaged {
    enum ProjectStatus {
        Draft,
        Active,
        Completed,
        Cancelled
    }

    struct Project {
        address creator;
        string cid;
        address token1155;
        bool active;
        uint256 communityId;
        uint256 cohortId;
        uint256 goal;
        ProjectStatus status;
    }

    uint256 public constant MAX_LINKS = 8;
    uint256 public constant MAX_LINK_BYTES = 256;

    uint256 public immutable communityId;

    uint256 public lastId;
    mapping(uint256 => Project) public projects;
    mapping(uint256 => string[]) private _links;

    event ProjectCreated(uint256 indexed id, address indexed creator, string cid, address token1155, uint256 communityId);
    event ProjectDetailsSet(
        uint256 indexed id,
        string cid,
        address token1155,
        uint256 cohortId,
        uint256 goal,
        string[] links,
        ProjectStatus status
    );
    event ProjectStatusChanged(uint256 indexed id, ProjectStatus oldStatus, ProjectStatus newStatus);

    constructor(address manager, uint256 _communityId) AccessManaged(manager) {
        if (manager == address(0)) revert Errors.ZeroAddress();
        require(_communityId != 0, "invalid community");
        communityId = _communityId;
    }

    /// @notice Register a project. `cohortId == 0` means none; `token1155 == address(0)` means no collection.
    function create(
        string calldata cid,
        address token1155,
        uint256 cohortId,
        uint256 goal,
        string[] calldata links,
        ProjectStatus initialStatus
    ) external restricted returns (uint256 id) {
        if (initialStatus != ProjectStatus.Draft && initialStatus != ProjectStatus.Active) {
            revert Errors.InvalidInput("Invalid initial status");
        }
        _validate(cid, token1155, links);

        id = ++lastId;
        projects[id] = Project({
            creator: msg.sender,
            cid: cid,
            token1155: token1155,
            active: initialStatus == ProjectStatus.Active,
            communityId: communityId,
            cohortId: cohortId,
            goal: goal,
            status: initialStatus
        });
        _setLinks(id, links);

        emit ProjectCreated(id, msg.sender, cid, token1155, communityId);
        emit ProjectDetailsSet(id, cid, token1155, cohortId, goal, links, initialStatus);
    }

    /// @notice Update a Draft or Active project.
    function updateProject(
        uint256 id,
        string calldata cid,
        address token1155,
        uint256 cohortId,
        uint256 goal,
        string[] calldata links
    ) external restricted {
        Project storage p = _existing(id);
        if (p.status != ProjectStatus.Draft && p.status != ProjectStatus.Active) {
            revert Errors.InvalidInput("Project closed");
        }
        _validate(cid, token1155, links);

        p.cid = cid;
        p.token1155 = token1155;
        p.cohortId = cohortId;
        p.goal = goal;
        _setLinks(id, links);

        emit ProjectDetailsSet(id, cid, token1155, cohortId, goal, links, p.status);
    }

    /// @notice Draft -> Active | Cancelled, Active -> Completed | Cancelled; Completed and Cancelled are terminal.
    function setProjectStatus(uint256 id, ProjectStatus next) external restricted {
        Project storage p = _existing(id);
        ProjectStatus prev = p.status;
        bool ok = (prev == ProjectStatus.Draft && (next == ProjectStatus.Active || next == ProjectStatus.Cancelled))
            || (prev == ProjectStatus.Active && (next == ProjectStatus.Completed || next == ProjectStatus.Cancelled));
        if (!ok) revert Errors.InvalidInput("Invalid status transition");

        p.status = next;
        p.active = next == ProjectStatus.Active;
        emit ProjectStatusChanged(id, prev, next);
    }

    function getProject(uint256 id) external view returns (Project memory project, string[] memory links) {
        project = _existing(id);
        links = _links[id];
    }

    function _existing(uint256 id) internal view returns (Project storage p) {
        p = projects[id];
        if (p.creator == address(0)) revert Errors.InvalidInput("Unknown project");
    }

    function _validate(string calldata cid, address token1155, string[] calldata links) internal view {
        if (bytes(cid).length == 0) revert Errors.InvalidInput("Missing cid");
        if (token1155 != address(0) && token1155.code.length == 0) revert Errors.InvalidInput("Collection has no code");
        if (links.length > MAX_LINKS) revert Errors.InvalidInput("Too many links");
        for (uint256 i; i < links.length; i++) {
            if (bytes(links[i]).length > MAX_LINK_BYTES) revert Errors.InvalidInput("Link too long");
        }
    }

    function _setLinks(uint256 id, string[] calldata links) internal {
        delete _links[id];
        for (uint256 i; i < links.length; i++) {
            _links[id].push(links[i]);
        }
    }
}
