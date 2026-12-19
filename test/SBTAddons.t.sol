// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {AccessManager} from "@openzeppelin/contracts/access/manager/AccessManager.sol";
import {IAccessManaged} from "@openzeppelin/contracts/access/manager/IAccessManaged.sol";
import {ERC165} from "@openzeppelin/contracts/utils/introspection/ERC165.sol";
import {IERC165} from "@openzeppelin/contracts/utils/introspection/IERC165.sol";
import {Errors} from "../contracts/libs/Errors.sol";
import {Roles} from "../contracts/libs/Roles.sol";
import {Types} from "../contracts/libs/Types.sol";
import {SBTAddons} from "../contracts/modules/SBTAddons.sol";
import {ValuableActionSBT} from "../contracts/modules/ValuableActionSBT.sol";
import {IShiftAddon} from "../contracts/modules/interfaces/IShiftAddon.sol";

abstract contract BaseAddon is ERC165, IShiftAddon {
    function supportsInterface(bytes4 id) public view virtual override(ERC165, IERC165) returns (bool) {
        return id == type(IShiftAddon).interfaceId || super.supportsInterface(id);
    }
}

/// @dev Reads the SBT from inside the notice, as a real add-on does
contract RecordingAddon is BaseAddon {
    uint256 public issued;
    uint256 public ended;
    uint256 public lastToken;
    address public lastSubject;
    uint8 public lastKind;
    bytes32 public lastAction;
    uint64 public lastEndedAt;
    uint256 public gasSeen;

    function onTokenIssued(uint256 tokenId, address subject) external {
        gasSeen = gasleft();
        issued++;
        _record(tokenId, subject);
    }

    function onTokenEnded(uint256 tokenId, address subject) external {
        ended++;
        _record(tokenId, subject);
    }

    function _record(uint256 tokenId, address subject) private {
        ValuableActionSBT.TokenData memory data = ValuableActionSBT(msg.sender).getTokenData(tokenId);
        lastToken = tokenId;
        lastSubject = subject;
        lastKind = uint8(data.kind);
        lastAction = data.actionTypeId;
        lastEndedAt = data.endedAt;
    }
}

contract RevertingAddon is BaseAddon {
    function onTokenIssued(uint256, address) external pure {
        revert("no");
    }

    function onTokenEnded(uint256, address) external pure {
        revert("no");
    }
}

contract GasBurner is BaseAddon {
    function onTokenIssued(uint256, address) external pure {
        while (true) {}
    }

    function onTokenEnded(uint256, address) external pure {
        while (true) {}
    }
}

/// @dev Returns or reverts with as much data as its gas can pay for
contract PayloadBomb is BaseAddon {
    function onTokenIssued(uint256, address) external pure {
        assembly {
            return(0, 200000)
        }
    }

    function onTokenEnded(uint256, address) external pure {
        assembly {
            revert(0, 200000)
        }
    }
}

contract SBTAddonsTest is Test {
    bytes32 private constant ACTION = keccak256("action");
    uint8 private constant CLOSED = 1;

    AccessManager private accessManager;
    ValuableActionSBT private sbt;
    address private owner = makeAddr("owner");
    address private manager = makeAddr("manager");
    address private alice = makeAddr("alice");

    event AddonAdded(address indexed addon);
    event AddonRemoved(address indexed addon);
    event AddonCallFailed(address indexed addon, uint256 indexed tokenId, bytes4 notice);

    function setUp() public {
        accessManager = new AccessManager(owner);
        sbt = new ValuableActionSBT(address(accessManager), 1);
        bytes4[] memory selectors = new bytes4[](6);
        selectors[0] = sbt.mintEngagement.selector;
        selectors[1] = sbt.mintPosition.selector;
        selectors[2] = sbt.mintInvestment.selector;
        selectors[3] = sbt.mintRoleFromPosition.selector;
        selectors[4] = sbt.setEndedAt.selector;
        selectors[5] = sbt.closePositionToken.selector;
        vm.startPrank(owner);
        accessManager.setTargetFunctionRole(address(sbt), selectors, Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);
        accessManager.grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, manager, 0);
        vm.stopPrank();
    }

    function _add(address addon) private {
        vm.prank(owner);
        sbt.addAddon(addon);
    }

    function _recorder() private returns (RecordingAddon addon) {
        addon = new RecordingAddon();
        _add(address(addon));
    }

    function _work() private returns (uint256) {
        vm.prank(manager);
        return sbt.mintEngagement(alice, Types.EngagementSubtype.WORK, ACTION, "");
    }

    // ============ S2, S6: registration ============

    function testOnlyGovernanceAddsAndRemoves() public {
        address addon = address(new RecordingAddon());
        bytes memory denied = abi.encodeWithSelector(IAccessManaged.AccessManagedUnauthorized.selector, manager);
        vm.startPrank(manager);
        vm.expectRevert(denied);
        sbt.addAddon(addon);
        vm.expectRevert(denied);
        sbt.removeAddon(addon);
        vm.stopPrank();

        vm.expectEmit(address(sbt));
        emit AddonAdded(addon);
        _add(addon);
        assertEq(sbt.addons().length, 1);
        assertEq(sbt.addons()[0], addon);

        vm.expectEmit(address(sbt));
        emit AddonRemoved(addon);
        vm.prank(owner);
        sbt.removeAddon(addon);
        assertEq(sbt.addons().length, 0);
    }

    function testRejectsWhatIsNotAnAddon() public {
        bytes memory notAddon = abi.encodeWithSelector(Errors.InvalidInput.selector, "Not an add-on");
        vm.startPrank(owner);
        vm.expectRevert(notAddon);
        sbt.addAddon(address(0));
        vm.expectRevert(notAddon);
        sbt.addAddon(alice);
        vm.expectRevert(notAddon);
        sbt.addAddon(address(sbt));
        vm.stopPrank();
    }

    function testNoDuplicatesNoUnknownAndAMaximum() public {
        address first = address(_recorder());
        vm.startPrank(owner);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Already added"));
        sbt.addAddon(first);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Unknown add-on"));
        sbt.removeAddon(alice);
        for (uint256 i = 1; i < sbt.MAX_ADDONS(); i++) {
            sbt.addAddon(address(new RecordingAddon()));
        }
        address extra = address(new RecordingAddon());
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Too many add-ons"));
        sbt.addAddon(extra);

        // Removing one makes room, and the others stay
        address[] memory before = sbt.addons();
        sbt.removeAddon(first);
        sbt.addAddon(extra);
        vm.stopPrank();
        address[] memory list = sbt.addons();
        assertEq(list.length, sbt.MAX_ADDONS());
        for (uint256 i = 1; i < before.length; i++) {
            assertTrue(_has(list, before[i]));
        }
        assertTrue(_has(list, extra));
        assertFalse(_has(list, first));
    }

    function _has(address[] memory list, address item) private pure returns (bool) {
        for (uint256 i = 0; i < list.length; i++) {
            if (list[i] == item) return true;
        }
        return false;
    }

    // ============ S1, S3: notices ============

    function testEveryKindOfIssuanceGivesOneNotice() public {
        RecordingAddon addon = _recorder();
        uint256 token = _work();
        assertEq(addon.issued(), 1);
        assertEq(addon.lastToken(), token);
        assertEq(addon.lastSubject(), alice);
        assertEq(addon.lastKind(), uint8(ValuableActionSBT.TokenKind.WORK));
        assertEq(addon.lastAction(), ACTION);

        vm.startPrank(manager);
        sbt.mintEngagement(alice, Types.EngagementSubtype.CREDENTIAL, ACTION, "");
        assertEq(addon.lastKind(), uint8(ValuableActionSBT.TokenKind.CREDENTIAL));
        sbt.mintPosition(alice, ACTION, 5, "");
        assertEq(addon.lastKind(), uint8(ValuableActionSBT.TokenKind.POSITION));
        sbt.mintInvestment(alice, 1, 5, "");
        assertEq(addon.lastKind(), uint8(ValuableActionSBT.TokenKind.INVESTMENT));
        sbt.mintRoleFromPosition(alice, ACTION, 5, 1, 2, CLOSED, "");
        assertEq(addon.lastKind(), uint8(ValuableActionSBT.TokenKind.ROLE));
        vm.stopPrank();
        assertEq(addon.issued(), 5);
        assertEq(addon.ended(), 0);
    }

    function testEndingGivesOneNoticeWithTheDateStored() public {
        RecordingAddon addon = _recorder();
        vm.warp(1000);
        vm.startPrank(manager);
        uint256 credential = sbt.mintEngagement(alice, Types.EngagementSubtype.CREDENTIAL, ACTION, "");
        sbt.setEndedAt(credential, 1000);
        assertEq(addon.ended(), 1);
        assertEq(addon.lastToken(), credential);
        assertEq(addon.lastSubject(), alice);
        assertEq(addon.lastEndedAt(), 1000);

        // Correcting the date of an ended token is not a second ending
        sbt.setEndedAt(credential, 900);
        assertEq(addon.ended(), 1);

        uint256 position = sbt.mintPosition(alice, ACTION, 5, "");
        sbt.closePositionToken(position, CLOSED);
        vm.stopPrank();
        assertEq(addon.ended(), 2);
        assertEq(addon.lastToken(), position);
        assertEq(addon.lastEndedAt(), 1000);
    }

    function testRemovedAddonHearsNothing() public {
        RecordingAddon addon = _recorder();
        vm.prank(owner);
        sbt.removeAddon(address(addon));
        _work();
        assertEq(addon.issued(), 0);
    }

    // ============ S4: an add-on never blocks ============

    function testABadAddonNeverStopsIssuanceOrTheNextAddon() public {
        address[3] memory bad = [address(new RevertingAddon()), address(new GasBurner()), address(new PayloadBomb())];
        for (uint256 i = 0; i < bad.length; i++) {
            _add(bad[i]);
        }
        RecordingAddon last = _recorder();

        vm.expectEmit(address(sbt));
        emit AddonCallFailed(bad[0], 1, IShiftAddon.onTokenIssued.selector);
        vm.expectEmit(address(sbt));
        emit AddonCallFailed(bad[1], 1, IShiftAddon.onTokenIssued.selector);
        vm.prank(manager);
        uint256 position = sbt.mintPosition(alice, ACTION, 5, "");
        assertEq(sbt.ownerOf(position), alice);
        assertEq(last.issued(), 1);

        for (uint256 i = 0; i < bad.length; i++) {
            vm.expectEmit(address(sbt));
            emit AddonCallFailed(bad[i], position, IShiftAddon.onTokenEnded.selector);
        }
        vm.prank(manager);
        sbt.closePositionToken(position, CLOSED);
        assertGt(sbt.getTokenData(position).endedAt, 0);
        assertEq(last.ended(), 1);
    }

    /// @dev A call to an address without code succeeds, so it needs its own check to be reported
    function testAnAddonThatLostItsCodeIsReportedAndBlocksNothing() public {
        RecordingAddon gone = _recorder();
        RecordingAddon last = _recorder();
        vm.etch(address(gone), "");

        vm.expectEmit(address(sbt));
        emit AddonCallFailed(address(gone), 1, IShiftAddon.onTokenIssued.selector);
        vm.prank(manager);
        uint256 position = sbt.mintPosition(alice, ACTION, 5, "");
        assertEq(sbt.ownerOf(position), alice);

        vm.expectEmit(address(sbt));
        emit AddonCallFailed(address(gone), position, IShiftAddon.onTokenEnded.selector);
        vm.prank(manager);
        sbt.closePositionToken(position, CLOSED);
        assertGt(sbt.getTokenData(position).endedAt, 0);
        assertEq(last.issued(), 1);
        assertEq(last.ended(), 1);

        vm.prank(owner);
        sbt.removeAddon(address(gone));
        assertEq(sbt.addons().length, 1);
    }

    function testWorstCaseAddsABoundedCost() public {
        for (uint256 i = 0; i < sbt.MAX_ADDONS(); i++) {
            _add(address(new GasBurner()));
        }
        uint256 before = gasleft();
        _work();
        assertLt(before - gasleft(), sbt.MAX_ADDONS() * sbt.ADDON_GAS() + 400_000);
    }

    /// @dev A failed round ends every SBT an investor holds in it, in one withdrawal. EIP-7825 caps a transaction at 2^24 gas
    function testFifteenEndingsWithTheWorstAddonsFitInOneTransaction() public {
        uint256[] memory tokens = new uint256[](15);
        vm.startPrank(manager);
        for (uint256 i = 0; i < tokens.length; i++) {
            tokens[i] = sbt.mintInvestment(alice, 1, 5, "");
        }
        vm.stopPrank();
        for (uint256 i = 0; i < sbt.MAX_ADDONS(); i++) {
            _add(address(new GasBurner()));
        }
        uint256 before = gasleft();
        vm.startPrank(manager);
        for (uint256 i = 0; i < tokens.length; i++) {
            sbt.setEndedAt(tokens[i], 1);
        }
        vm.stopPrank();
        assertLt(before - gasleft(), 2 ** 24);
    }

    // ============ S5: nobody can starve an add-on ============

    function testLittleGasRevertsInsteadOfSilencingTheAddon() public {
        RecordingAddon addon = _recorder();
        uint256 snapshot = vm.snapshotState();
        for (uint256 gasLimit = 150_000; gasLimit < 800_000; gasLimit += 10_000) {
            vm.prank(manager);
            (bool ok,) = address(sbt).call{gas: gasLimit}(
                abi.encodeCall(sbt.mintEngagement, (alice, Types.EngagementSubtype.WORK, ACTION, ""))
            );
            if (ok) {
                assertEq(addon.issued(), 1);
                assertGt(addon.gasSeen(), sbt.ADDON_GAS() - 5_000);
            } else {
                assertEq(sbt.nextTokenId(), 1);
            }
            vm.revertToState(snapshot);
        }
        vm.prank(manager);
        vm.expectRevert(SBTAddons.NotEnoughGasForAddons.selector);
        sbt.mintEngagement{gas: 350_000}(alice, Types.EngagementSubtype.WORK, ACTION, "");
    }
}
