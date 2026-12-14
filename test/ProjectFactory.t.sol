// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test, Vm} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ProjectFactory} from "contracts/modules/ProjectFactory.sol";
import {Errors} from "contracts/libs/Errors.sol";

contract ProjectFactoryTest is Test {
    ProjectFactory internal projectFactory;
    AccessManager internal manager;

    uint256 internal constant COMMUNITY_ID = 1;
    address internal admin = address(0xAD);
    address internal stranger = address(0xA11CE);
    address internal token1155 = address(0xBEEF);

    event ProjectCreated(uint256 indexed id, address indexed creator, string cid, address token1155, uint256 communityId);
    event ProjectDetailsSet(
        uint256 indexed id,
        string cid,
        address token1155,
        uint256 cohortId,
        uint256 goal,
        string[] links,
        ProjectFactory.ProjectStatus status
    );
    event ProjectStatusChanged(uint256 indexed id, ProjectFactory.ProjectStatus oldStatus, ProjectFactory.ProjectStatus newStatus);

    function setUp() public {
        manager = new AccessManager(admin);
        projectFactory = new ProjectFactory(address(manager), COMMUNITY_ID);
        vm.etch(token1155, hex"00");
    }

    function _links(uint256 n) internal pure returns (string[] memory l) {
        l = new string[](n);
        for (uint256 i; i < n; i++) l[i] = "ipfs://link";
    }

    function _create(ProjectFactory.ProjectStatus s) internal returns (uint256 id) {
        vm.prank(admin);
        id = projectFactory.create("ipfs://project-1", token1155, 7, 5000e6, _links(2), s);
    }

    function testDraftAndActiveCreationEmitDistinctDetails() public {
        vm.recordLogs();
        _create(ProjectFactory.ProjectStatus.Draft);
        Vm.Log[] memory draftLogs = vm.getRecordedLogs();
        vm.recordLogs();
        _create(ProjectFactory.ProjectStatus.Active);
        Vm.Log[] memory activeLogs = vm.getRecordedLogs();
        bytes32 topic = ProjectDetailsSetTopic();
        bytes memory draftData;
        bytes memory activeData;
        for (uint256 i; i < draftLogs.length; i++) if (draftLogs[i].topics[0] == topic) draftData = draftLogs[i].data;
        for (uint256 i; i < activeLogs.length; i++) if (activeLogs[i].topics[0] == topic) activeData = activeLogs[i].data;
        assertTrue(keccak256(draftData) != keccak256(activeData), "status is part of the details event");
    }

    function ProjectDetailsSetTopic() internal pure returns (bytes32) {
        return keccak256("ProjectDetailsSet(uint256,string,address,uint256,uint256,string[],uint8)");
    }

    function testAdminCreatesProjectWithExtendedFields() public {
        vm.expectEmit(true, true, false, true);
        emit ProjectCreated(1, admin, "ipfs://project-1", token1155, COMMUNITY_ID);
        vm.expectEmit(true, false, false, true);
        emit ProjectDetailsSet(1, "ipfs://project-1", token1155, 7, 5000e6, _links(2), ProjectFactory.ProjectStatus.Active);
        uint256 id = _create(ProjectFactory.ProjectStatus.Active);

        (address storedCreator, string memory cid, address storedToken, bool active, uint256 storedCommunityId,,,) =
            projectFactory.projects(id);
        assertEq(id, 1);
        assertEq(storedCreator, admin);
        assertEq(cid, "ipfs://project-1");
        assertEq(storedToken, token1155);
        assertTrue(active);
        assertEq(storedCommunityId, COMMUNITY_ID);
        assertEq(projectFactory.communityId(), COMMUNITY_ID);

        (ProjectFactory.Project memory p, string[] memory links) = projectFactory.getProject(id);
        assertEq(p.cohortId, 7);
        assertEq(p.goal, 5000e6);
        assertEq(uint8(p.status), uint8(ProjectFactory.ProjectStatus.Active));
        assertEq(links.length, 2);
    }

    function testActiveFlagMirrorsStatus() public {
        uint256 id = _create(ProjectFactory.ProjectStatus.Draft);
        (, , , bool active,,,,) = projectFactory.projects(id);
        assertFalse(active);

        vm.prank(admin);
        projectFactory.setProjectStatus(id, ProjectFactory.ProjectStatus.Active);
        (, , , active,,,,) = projectFactory.projects(id);
        assertTrue(active);

        vm.prank(admin);
        projectFactory.setProjectStatus(id, ProjectFactory.ProjectStatus.Completed);
        (, , , active,,,,) = projectFactory.projects(id);
        assertFalse(active);
    }

    function testStrangerCannotWrite() public {
        uint256 id = _create(ProjectFactory.ProjectStatus.Draft);
        bytes memory unauthorized = abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, stranger);

        vm.startPrank(stranger);
        vm.expectRevert(unauthorized);
        projectFactory.create("ipfs://x", token1155, 0, 0, _links(0), ProjectFactory.ProjectStatus.Draft);
        vm.expectRevert(unauthorized);
        projectFactory.updateProject(id, "ipfs://y", token1155, 0, 0, _links(0));
        vm.expectRevert(unauthorized);
        projectFactory.setProjectStatus(id, ProjectFactory.ProjectStatus.Active);
        vm.stopPrank();
    }

    function testStatusTransitions() public {
        ProjectFactory.ProjectStatus D = ProjectFactory.ProjectStatus.Draft;
        ProjectFactory.ProjectStatus A = ProjectFactory.ProjectStatus.Active;
        ProjectFactory.ProjectStatus C = ProjectFactory.ProjectStatus.Completed;
        ProjectFactory.ProjectStatus X = ProjectFactory.ProjectStatus.Cancelled;
        bytes memory bad = abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid status transition");

        uint256 id = _create(D);
        vm.startPrank(admin);
        vm.expectRevert(bad);
        projectFactory.setProjectStatus(id, C); // Draft -> Completed
        vm.expectRevert(bad);
        projectFactory.setProjectStatus(id, D); // Draft -> Draft
        vm.expectEmit(true, false, false, true);
        emit ProjectStatusChanged(id, D, A);
        projectFactory.setProjectStatus(id, A);
        vm.expectRevert(bad);
        projectFactory.setProjectStatus(id, D); // Active -> Draft
        projectFactory.setProjectStatus(id, C);
        vm.expectRevert(bad);
        projectFactory.setProjectStatus(id, X); // Completed is terminal
        vm.stopPrank();

        uint256 id2 = _create(D);
        vm.startPrank(admin);
        projectFactory.setProjectStatus(id2, X);
        vm.expectRevert(bad);
        projectFactory.setProjectStatus(id2, A); // Cancelled is terminal
        vm.stopPrank();

        uint256 id3 = _create(A);
        vm.prank(admin);
        projectFactory.setProjectStatus(id3, X); // Active -> Cancelled
    }

    function testCreateRejectsBadInitialStatusAndInputs() public {
        vm.startPrank(admin);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Invalid initial status"));
        projectFactory.create("c", token1155, 0, 0, _links(0), ProjectFactory.ProjectStatus.Completed);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Missing cid"));
        projectFactory.create("", token1155, 0, 0, _links(0), ProjectFactory.ProjectStatus.Draft);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Too many links"));
        projectFactory.create("c", token1155, 0, 0, _links(9), ProjectFactory.ProjectStatus.Draft);
        string[] memory long_ = new string[](1);
        long_[0] = string(new bytes(257));
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Link too long"));
        projectFactory.create("c", token1155, 0, 0, long_, ProjectFactory.ProjectStatus.Draft);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Collection has no code"));
        projectFactory.create("c", address(0xDEAD), 0, 0, _links(0), ProjectFactory.ProjectStatus.Draft);
        // zero collection is allowed
        projectFactory.create("c", address(0), 0, 0, _links(0), ProjectFactory.ProjectStatus.Draft);
        vm.stopPrank();
    }

    function testUpdateOnlyDraftOrActiveAndReplacesLinks() public {
        uint256 id = _create(ProjectFactory.ProjectStatus.Active);
        vm.prank(admin);
        projectFactory.updateProject(id, "ipfs://v2", address(0), 9, 1e6, _links(1));
        (ProjectFactory.Project memory p, string[] memory links) = projectFactory.getProject(id);
        assertEq(p.cid, "ipfs://v2");
        assertEq(p.cohortId, 9);
        assertEq(links.length, 1);

        vm.startPrank(admin);
        projectFactory.setProjectStatus(id, ProjectFactory.ProjectStatus.Completed);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Project closed"));
        projectFactory.updateProject(id, "ipfs://v3", address(0), 9, 1e6, _links(1));
        vm.stopPrank();
    }

    function testUnknownProjectReverts() public {
        vm.startPrank(admin);
        bytes memory unknown = abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown project");
        vm.expectRevert(unknown);
        projectFactory.setProjectStatus(1, ProjectFactory.ProjectStatus.Active);
        vm.expectRevert(unknown);
        projectFactory.updateProject(1, "c", address(0), 0, 0, _links(0));
        vm.stopPrank();
        vm.expectRevert(unknown);
        projectFactory.getProject(1);
    }

    function testRevertWhenCommunityIdOrManagerIsInvalid() public {
        vm.expectRevert(bytes("invalid community"));
        new ProjectFactory(address(manager), 0);
        vm.expectRevert();
        new ProjectFactory(address(0), 1);
    }
}
