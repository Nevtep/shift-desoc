// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {MockCommunityRegistry} from "test/mocks/MockCommunityRegistry.sol";

/// @dev The test contract is the system admin and the admin of the community, which has no timelock yet
contract ParamControllerGuardsTest is Test {
    uint256 internal constant ID = 1;

    ParamController internal pc;
    MockCommunityRegistry internal registry;
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        pc = new ParamController(address(this));
        registry = new MockCommunityRegistry();
        pc.setCommunityRegistry(address(registry));
        registry.setAdmin(ID, address(this), true);
    }

    function _invalid(string memory reason) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Errors.InvalidInput.selector, reason);
    }

    function _notAuthorized(address who) internal pure returns (bytes memory) {
        return abi.encodeWithSelector(Errors.NotAuthorized.selector, who);
    }

    function _config(uint256 panel, uint256 min) internal pure returns (ParamController.BootstrapConfig memory c) {
        c.verifierPanelSize = panel;
        c.verifierMin = min;
    }

    /// @dev Every governed write, with valid values for an unset community
    function _writes(uint256 id) internal view returns (bytes[] memory calls) {
        calls = new bytes[](10);
        calls[0] = abi.encodeCall(
            pc.scheduleFeeChange, (id, ParamController.FeePeriod({start: 1_000, end: 2_000, bps: 250}))
        );
        calls[1] = abi.encodeCall(pc.setUint256, (id, "key", 1));
        calls[2] = abi.encodeCall(pc.setBool, (id, "key", true));
        calls[3] = abi.encodeCall(pc.setAddressArray, (id, "key", new address[](0)));
        calls[4] = abi.encodeCall(pc.setVerifierParams, (id, 5, 3, 1, true, 1, 1));
        calls[5] = abi.encodeCall(pc.setGovernanceParams, (id, 1, 1, 1));
        calls[6] = abi.encodeCall(pc.setHoldingCapParams, (id, 3_333, 4));
        calls[7] = abi.encodeCall(pc.setRevenuePolicy, (id, 5_000, 5_000));
        calls[8] = abi.encodeCall(pc.setCohortParams, (id, 1));
        calls[9] = abi.encodeCall(pc.setCurrencyObjectionWindow, (id, 7 days));
    }

    function _assertAllRevert(address target, address caller, uint256 id, bytes memory expected) internal {
        bytes[] memory calls = _writes(id);
        for (uint256 i = 0; i < calls.length; i++) {
            vm.prank(caller);
            (bool ok, bytes memory returned) = target.call(calls[i]);
            assertFalse(ok);
            assertEq(returned, expected);
        }
    }

    // ---------------------------------------------------------------- wiring and authority

    function testRegistryCannotBeZero() public {
        ParamController fresh = new ParamController(address(this));
        vm.expectRevert(Errors.ZeroAddress.selector);
        fresh.setCommunityRegistry(address(0));
    }

    function testNothingCanBeSetBeforeTheRegistryIsWired() public {
        ParamController fresh = new ParamController(address(this));
        _assertAllRevert(address(fresh), address(this), ID, _invalid("Registry not set"));
    }

    function testBeforeTheTimelockOnlyTheSystemAdminOfTheCommunityWrites() public {
        // a community admin that is not the system admin
        registry.setAdmin(ID, stranger, true);
        _assertAllRevert(address(pc), stranger, ID, _notAuthorized(stranger));

        // the system admin, but not an admin of this community
        _assertAllRevert(address(pc), address(this), ID + 1, _notAuthorized(address(this)));

        bytes[] memory calls = _writes(ID);
        for (uint256 i = 0; i < calls.length; i++) {
            (bool ok,) = address(pc).call(calls[i]);
            assertTrue(ok);
        }
    }

    function testOnlyTheRegistryInitializesACommunity() public {
        vm.expectRevert(_notAuthorized(address(this)));
        pc.initializeDefaultParameters(ID, address(this));

        vm.expectRevert(_notAuthorized(address(this)));
        pc.bootstrapConfigureFromRegistry(ID, address(this), _config(5, 3));
    }

    function testACommunityWithATimelockCannotBeInitialized() public {
        registry.setTimelock(ID, makeAddr("timelock"));

        vm.prank(address(registry));
        vm.expectRevert(_invalid("Timelock already set"));
        pc.initializeDefaultParameters(ID, address(this));

        ParamController.BootstrapConfig memory config = _config(5, 3);
        vm.prank(address(registry));
        vm.expectRevert(_invalid("Timelock already set"));
        pc.bootstrapConfigureFromRegistry(ID, address(this), config);
    }

    function testOnlyAnAdminOfTheCommunityInitializesIt() public {
        vm.prank(address(registry));
        vm.expectRevert(_notAuthorized(stranger));
        pc.initializeDefaultParameters(ID, stranger);

        ParamController.BootstrapConfig memory config = _config(5, 3);
        vm.prank(address(registry));
        vm.expectRevert(_notAuthorized(stranger));
        pc.bootstrapConfigureFromRegistry(ID, stranger, config);
    }

    function testBootstrapRejectsAnImpossibleVerifierPanel() public {
        vm.prank(address(registry));
        vm.expectRevert(_invalid("Min cannot exceed panel size"));
        pc.bootstrapConfigureFromRegistry(ID, address(this), _config(2, 3));

        vm.prank(address(registry));
        vm.expectRevert(_invalid("Panel size cannot be zero"));
        pc.bootstrapConfigureFromRegistry(ID, address(this), _config(0, 0));
    }

    // ---------------------------------------------------------------- values

    function testFeePeriodMustEndAfterItStartsAndStayWithin100Percent() public {
        vm.expectRevert(_invalid("Invalid time period"));
        pc.scheduleFeeChange(ID, ParamController.FeePeriod({start: 10, end: 10, bps: 100}));

        vm.expectRevert(_invalid("Fee too high"));
        pc.scheduleFeeChange(ID, ParamController.FeePeriod({start: 10, end: 20, bps: 10_001}));
    }

    function testAFeeAppliesOnlyDuringItsPeriod() public {
        pc.scheduleFeeChange(ID, ParamController.FeePeriod({start: 1_000, end: 2_000, bps: 250}));

        vm.warp(999);
        assertEq(pc.currentFeeBps(ID), 0);
        vm.warp(1_000);
        assertEq(pc.currentFeeBps(ID), 250);
        vm.warp(2_000);
        assertEq(pc.currentFeeBps(ID), 250);
        vm.warp(2_001);
        assertEq(pc.currentFeeBps(ID), 0);
    }

    function testTheCapShareIsCheckedAgainstFourMembersWhenUnset() public {
        bytes32 key = pc.MAX_VOTING_SHARE_BPS();

        // 25% is only satisfiable with at least four members
        pc.setUint256(ID, key, 2_500);
        assertEq(pc.getUint256(ID, key), 2_500);
    }

    function testACommunityMustAllowAtLeastOneCohort() public {
        vm.expectRevert(_invalid("Max cohorts must be greater than 0"));
        pc.setCohortParams(ID, 0);
    }
}
