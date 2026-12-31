// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Test} from "forge-std/Test.sol";
import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {TimelockController} from "@openzeppelin/contracts/governance/TimelockController.sol";
import {BootstrapCoordinator} from "contracts/core/BootstrapCoordinator.sol";
import {ShiftAccessManager} from "contracts/core/ShiftAccessManager.sol";
import {ShiftGovernor} from "contracts/core/ShiftGovernor.sol";
import {ShiftTimelockController} from "contracts/core/ShiftTimelockController.sol";
import {MembershipTokenERC20Votes} from "contracts/tokens/MembershipTokenERC20Votes.sol";
import {VerifierPowerToken1155} from "contracts/tokens/VerifierPowerToken1155.sol";
import {CohortRegistry} from "contracts/modules/CohortRegistry.sol";
import {CommerceDisputes} from "contracts/modules/CommerceDisputes.sol";
import {CommunityRegistry} from "contracts/modules/CommunityRegistry.sol";
import {CredentialManager} from "contracts/modules/CredentialManager.sol";
import {Engagements} from "contracts/modules/Engagements.sol";
import {HousingManager} from "contracts/modules/HousingManager.sol";
import {InvestmentCohortManager} from "contracts/modules/InvestmentCohortManager.sol";
import {InvestorApproval} from "contracts/modules/InvestorApproval.sol";
import {JuryRandomness} from "contracts/modules/JuryRandomness.sol";
import {Marketplace} from "contracts/modules/Marketplace.sol";
import {MembershipInvites} from "contracts/modules/MembershipInvites.sol";
import {ParamController} from "contracts/modules/ParamController.sol";
import {PositionManager} from "contracts/modules/PositionManager.sol";
import {PositionSanctions} from "contracts/modules/PositionSanctions.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {SafeHandoffHelper} from "contracts/core/SafeHandoffHelper.sol";
import {SBTPermissions} from "contracts/modules/SBTPermissions.sol";
import {StoreCatalog} from "contracts/modules/StoreCatalog.sol";
import {TreasuryAdapter} from "contracts/modules/TreasuryAdapter.sol";
import {TreasuryPolicyGuard} from "contracts/modules/TreasuryPolicyGuard.sol";
import {ValuableActionRegistry} from "contracts/modules/ValuableActionRegistry.sol";
import {ValuableActionSBT} from "contracts/modules/ValuableActionSBT.sol";
import {VerifierElection} from "contracts/modules/VerifierElection.sol";
import {VerifierManager} from "contracts/modules/VerifierManager.sol";
import {WorkOffers} from "contracts/modules/WorkOffers.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeOperation} from "contracts/interfaces/ISafeGuards.sol";
import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Types} from "contracts/libs/Types.sol";
import {MockArbitrator} from "test/mocks/MockArbitrator.sol";
import {MockVRFWrapper} from "test/mocks/MockVRFWrapper.sol";
import {SafeHarness} from "test/safe/SafeHarness.sol";
import {GToken} from "test/safe/GuardBase.sol";

/// @notice SHI-443: a community is created with one signature to prepare it, one for the guard and one for everything
///         else, over the real modules, the real Safe v1.5.0 and the access matrix that the wizard sends.
contract CommunityCreationTest is Test {
    /// @dev EIP-7825
    uint256 internal constant TX_GAS_CAP = 16_777_216;
    bytes32 internal constant GUARD_SLOT = keccak256("guard_manager.guard.address");
    bytes32 internal constant MODULE_GUARD_SLOT = keccak256("module_manager.module_guard.address");

    struct Stack {
        ShiftAccessManager am;
        address safe;
        uint256 id;
        MembershipTokenERC20Votes membership;
        ShiftTimelockController timelock;
        ShiftGovernor governor;
        VerifierPowerToken1155 vpt;
        VerifierElection election;
        VerifierManager verifiers;
        ValuableActionRegistry actions;
        ValuableActionSBT sbt;
        Engagements engagements;
        PositionManager positions;
        CredentialManager credentials;
        CohortRegistry cohorts;
        InvestmentCohortManager cohortManager;
        RevenueRouter router;
        TreasuryAdapter adapter;
        InvestorApproval approval;
        SBTPermissions permissions;
        CommerceDisputes disputes;
        StoreCatalog catalog;
        Marketplace marketplace;
        HousingManager housing;
        PositionSanctions sanctions;
        MembershipInvites invites;
        WorkOffers offers;
        JuryRandomness jury;
        TreasuryPolicyGuard guard;
    }

    BootstrapCoordinator internal coordinator;
    SafeHarness internal harness;
    ParamController internal pc;
    CommunityRegistry internal registry;
    SafeHandoffHelper internal helper;
    GToken internal usdc;
    MockVRFWrapper internal wrapper;
    address internal arbitrator;

    address internal operator = makeAddr("operator");
    address internal stranger = makeAddr("stranger");

    function setUp() public {
        coordinator = new BootstrapCoordinator();
        harness = new SafeHarness();
        pc = new ParamController(address(this));
        registry = new CommunityRegistry(address(pc));
        pc.setCommunityRegistry(address(registry));
        helper = coordinator.handoffHelper();
        usdc = new GToken();
        wrapper = new MockVRFWrapper();
        arbitrator = address(new MockArbitrator());
    }

    /*//////////////////////////////////////////////////////////////
                               THE FLOW
    //////////////////////////////////////////////////////////////*/

    function _prepare(address wallet, uint256 salt) internal returns (Stack memory s) {
        address[] memory owners = new address[](1);
        owners[0] = wallet;
        bytes memory setup = abi.encodeCall(
            ISafe.setup,
            (owners, 1, address(0), "", address(harness.tokenHandler()), address(0), 0, payable(address(0)))
        );
        address factory = address(harness.factory());
        address singleton = address(harness.singleton());
        vm.prank(wallet);
        (address am, address safe) =
            coordinator.prepareCommunity(type(ShiftAccessManager).creationCode, factory, singleton, setup, salt);
        s.am = ShiftAccessManager(am);
        s.safe = safe;
        s.id = registry.nextCommunityId();
    }

    function _deployModules(Stack memory s) internal {
        address am = address(s.am);
        uint256 id = s.id;
        s.membership = new MembershipTokenERC20Votes("M", "M", id, am, address(pc));
        s.timelock = new ShiftTimelockController(21600, new address[](0), new address[](0), am);
        s.governor = new ShiftGovernor(address(s.membership), TimelockController(payable(address(s.timelock))));
        s.vpt = new VerifierPowerToken1155(am, "ipfs://vpt", id);
        s.election = new VerifierElection(am, address(s.vpt), id, address(pc), address(registry));
        s.verifiers = new VerifierManager(am, address(s.election), address(pc), id);
        s.actions = new ValuableActionRegistry(am, address(registry), id);
        s.sbt = new ValuableActionSBT(am, id);
        s.engagements = new Engagements(
            am, address(s.actions), address(s.verifiers), address(s.sbt), address(s.membership), id
        );
        s.positions = new PositionManager(am, address(s.actions), address(s.sbt), address(s.membership), id);
        s.credentials = new CredentialManager(am, address(s.actions), address(s.sbt), id);
        s.cohorts = new CohortRegistry(am, id);
        s.cohortManager = new InvestmentCohortManager(
            am, address(s.cohorts), address(s.actions), address(s.sbt), id, address(registry), address(usdc)
        );
        s.router = new RevenueRouter(am, address(pc), address(s.cohorts), address(s.sbt), id, address(usdc));
        s.adapter = new TreasuryAdapter(am, address(registry), id);
        s.approval = new InvestorApproval(am, address(s.cohorts));
        s.permissions = new SBTPermissions(am, id, address(s.sbt));
        s.disputes = new CommerceDisputes(am, id, address(s.permissions), address(pc));
        s.catalog = new StoreCatalog(am, id, address(s.permissions));
        s.marketplace = new Marketplace(am, address(s.router), id, address(usdc), address(pc), address(s.catalog));
        s.housing = new HousingManager(am, id);
        s.sanctions = new PositionSanctions(am, id, address(s.permissions), address(s.router));
        s.invites = new MembershipInvites(address(s.credentials), address(pc), id);
        s.offers = new WorkOffers(am, id, address(s.permissions), address(registry));
        s.jury = new JuryRandomness(am, address(wrapper), 1);
    }

    function _modules(Stack memory s) internal view returns (CommunityRegistry.ModuleAddresses memory m) {
        m.accessManager = address(s.am);
        m.membershipToken = address(s.membership);
        m.governor = address(s.governor);
        m.timelock = address(s.timelock);
        m.engagementsManager = address(s.engagements);
        m.valuableActionRegistry = address(s.actions);
        m.verifierPowerToken = address(s.vpt);
        m.verifierElection = address(s.election);
        m.verifierManager = address(s.verifiers);
        m.valuableActionSBT = address(s.sbt);
        m.positionManager = address(s.positions);
        m.credentialManager = address(s.credentials);
        m.cohortRegistry = address(s.cohorts);
        m.investmentCohortManager = address(s.cohortManager);
        m.revenueRouter = address(s.router);
        m.treasuryVault = s.safe;
        m.treasuryAdapter = address(s.adapter);
        m.paramController = address(pc);
        m.commerceDisputes = address(s.disputes);
        m.marketplace = address(s.marketplace);
        m.storeCatalog = address(s.catalog);
        m.sbtPermissions = address(s.permissions);
        m.positionSanctions = address(s.sanctions);
        m.housingManager = address(s.housing);
    }

    function _register(address wallet, CommunityRegistry.ModuleAddresses memory m) internal returns (uint256 id) {
        CommunityRegistry.BootstrapParams memory p;
        p.verifierPanelSize = 5;
        p.verifierMin = 3;
        p.maxPanelsPerEpoch = 20;
        p.useVPTWeighting = true;
        p.maxWeightPerVerifier = 1000;
        p.cooldownAfterFraud = 1 days;
        p.debateWindow = 1 days;
        p.voteWindow = 3 days;
        p.executionDelay = 21600;
        p.investorShareCapBps = 5000;
        p.workShareBps = 5000;
        vm.prank(wallet);
        id = registry.bootstrapCommunity("c", "d", "ipfs://x", 0, p, m);
    }

    function _guardInitCode(Stack memory s, address safe) internal view returns (bytes memory) {
        return bytes.concat(
            type(TreasuryPolicyGuard).creationCode,
            abi.encode(
                safe, s.id, address(s.am), address(s.adapter), address(pc), address(helper), address(helper).codehash
            )
        );
    }

    function _execFromSafe(address wallet, address safe, bytes memory data) internal returns (bool) {
        bytes memory sig = harness.approvedSig(wallet);
        vm.prank(wallet);
        return ISafe(safe).execTransaction(
            address(coordinator), 0, data, SafeOperation.DelegateCall, 0, 0, 0, address(0), payable(address(0)), sig
        );
    }

    function _installGuard(Stack memory s, address wallet, address newOwner) internal {
        bytes memory data = abi.encodeCall(
            BootstrapCoordinator.installTreasuryGuard, (_guardInitCode(s, s.safe), newOwner)
        );
        assertTrue(_execFromSafe(wallet, s.safe, data));
        s.guard = TreasuryPolicyGuard(_slot(s.safe, GUARD_SLOT));
    }

    function _slot(address safe, bytes32 slot) internal view returns (address) {
        return address(uint160(uint256(vm.load(safe, slot))));
    }

    /// @dev Everything until the setup signature
    function _create(address wallet, uint256 salt, bool governance) internal returns (Stack memory s) {
        s = _prepare(wallet, salt);
        _deployModules(s);
        assertEq(_register(wallet, _modules(s)), s.id);
        _installGuard(s, wallet, governance ? address(s.timelock) : address(0));
    }

    function _connections(Stack memory s) internal view returns (BootstrapCoordinator.ConnectionsConfig memory) {
        return BootstrapCoordinator.ConnectionsConfig({
            communityRegistry: address(registry),
            communityId: s.id,
            orderToken: address(usdc),
            treasuryGuard: address(s.guard),
            investorApproval: address(s.approval),
            juryRandomness: address(s.jury),
            membershipInvites: address(s.invites),
            workOffers: address(s.offers),
            commerceArbitrator: arbitrator,
            investmentArbitrator: arbitrator,
            workOffersArbitrator: arbitrator
        });
    }

    function _target(Stack memory s, string memory name) internal pure returns (address) {
        bytes32 k = keccak256(bytes(name));
        if (k == keccak256("treasuryGuard")) return address(s.guard);
        if (k == keccak256("valuableActionRegistry")) return address(s.actions);
        if (k == keccak256("engagements")) return address(s.engagements);
        if (k == keccak256("verifierElection")) return address(s.election);
        if (k == keccak256("verifierManager")) return address(s.verifiers);
        if (k == keccak256("verifierPowerToken")) return address(s.vpt);
        if (k == keccak256("revenueRouter")) return address(s.router);
        if (k == keccak256("positionManager")) return address(s.positions);
        if (k == keccak256("cohortRegistry")) return address(s.cohorts);
        if (k == keccak256("investmentCohortManager")) return address(s.cohortManager);
        if (k == keccak256("investorApproval")) return address(s.approval);
        if (k == keccak256("credentialManager")) return address(s.credentials);
        if (k == keccak256("treasuryAdapter")) return address(s.adapter);
        if (k == keccak256("marketplace")) return address(s.marketplace);
        if (k == keccak256("membershipToken")) return address(s.membership);
        if (k == keccak256("valuableActionSBT")) return address(s.sbt);
        if (k == keccak256("commerceDisputes")) return address(s.disputes);
        if (k == keccak256("housingManager")) return address(s.housing);
        if (k == keccak256("storeCatalog")) return address(s.catalog);
        if (k == keccak256("sbtPermissions")) return address(s.permissions);
        if (k == keccak256("positionSanctions")) return address(s.sanctions);
        if (k == keccak256("workOffers")) return address(s.offers);
        if (k == keccak256("juryRandomness")) return address(s.jury);
        revert(string.concat("Unknown matrix target ", name));
    }

    /// @dev The same matrix that the wizard sends
    function _matrix(Stack memory s) internal view returns (BootstrapCoordinator.TargetRoleConfig[] memory out) {
        string memory json = vm.readFile("apps/web/lib/deploy/access-matrix.json");
        uint256 n;
        while (vm.keyExistsJson(json, string.concat(".entries[", vm.toString(n), "]"))) ++n;
        out = new BootstrapCoordinator.TargetRoleConfig[](n);
        for (uint256 i; i < n; ++i) {
            string memory at = string.concat(".entries[", vm.toString(i), "]");
            string[] memory signatures = vm.parseJsonStringArray(json, string.concat(at, ".signatures"));
            string memory role = vm.parseJsonString(json, string.concat(at, ".role"));
            out[i].target = _target(s, vm.parseJsonString(json, string.concat(at, ".target")));
            out[i].role = keccak256(bytes(role)) == keccak256("ADMIN")
                ? 0
                : uint64(vm.parseJsonUint(json, string.concat(".roles.", role)));
            out[i].selectors = new bytes4[](signatures.length);
            for (uint256 j; j < signatures.length; ++j) out[i].selectors[j] = bytes4(keccak256(bytes(signatures[j])));
        }
    }

    /// @dev As many grants as the wizard sends (31), over the accounts that need them here
    function _grants(Stack memory s) internal pure returns (BootstrapCoordinator.RoleGrant[] memory g) {
        g = new BootstrapCoordinator.RoleGrant[](31);
        address[6] memory accounts = [
            address(s.engagements),
            address(s.positions),
            address(s.cohortManager),
            address(s.credentials),
            address(s.actions),
            address(s.marketplace)
        ];
        uint64[5] memory roles = [
            Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE,
            Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE,
            Roles.MEMBERSHIP_TOKEN_MINTER_ROLE,
            Roles.TREASURY_GUARDIAN_ROLE,
            Roles.VERIFIER_MANAGER_CALLER_ROLE
        ];
        for (uint256 i; i < 30; ++i) {
            g[i] = BootstrapCoordinator.RoleGrant({role: roles[i / 6], account: accounts[i % 6], executionDelay: 0});
        }
        g[30] = BootstrapCoordinator.RoleGrant({role: 1001, account: address(s.election), executionDelay: 0});
    }

    function _runtime(Stack memory s) internal view returns (BootstrapCoordinator.RuntimeBootstrapConfig memory r) {
        r.communityId = s.id;
        r.valuableActionRegistry = address(s.actions);
        r.verifierPowerToken = address(s.vpt);
        r.valuableActionSBT = address(s.sbt);
        r.revenueRouter = address(s.router);
        r.treasuryAdapter = address(s.adapter);
        r.storeCatalog = address(s.catalog);
        r.treasuryVault = s.safe;
        r.supportedTokens = new address[](1);
        r.supportedTokens[0] = address(usdc);
        r.verifierMetadataURI = "ipfs://shift/vpt";
    }

    function _founder(Stack memory s, address who) internal view returns (bytes memory) {
        return abi.encodeCall(
            BootstrapCoordinator.bootstrapMembership,
            (
                address(s.am),
                BootstrapCoordinator.MembershipBootstrapConfig({
                    credentialManager: address(s.credentials),
                    membershipInvites: address(s.invites),
                    founder: who,
                    approverRole: Roles.CREDENTIAL_MANAGER_APPROVER_ROLE
                })
            )
        );
    }

    function _initialization(Stack memory s, uint256 members, uint256 verifiers)
        internal
        pure
        returns (BootstrapCoordinator.InitializationConfig memory c)
    {
        c.communityId = s.id;
        c.membershipToken = address(s.membership);
        c.members = new address[](members);
        c.memberAmounts = new uint256[](members);
        for (uint256 i; i < members; ++i) {
            c.members[i] = address(uint160(0xA000 + i));
            c.memberAmounts[i] = 100e18;
        }
        c.memberReason = "community bootstrap";
        c.verifierElection = address(s.election);
        c.verifiers = new address[](verifiers);
        c.verifierWeights = new uint256[](verifiers);
        for (uint256 i; i < verifiers; ++i) {
            c.verifiers[i] = address(uint160(0xB000 + i));
            c.verifierWeights[i] = 1;
        }
        c.verifierReason = "community bootstrap";
        c.valuableActionRegistry = address(s.actions);
        c.actions = new Types.ValuableAction[](1);
        c.actions[0].membershipTokenReward = 10;
        c.actions[0].jurorsMin = 2;
        c.actions[0].panelSize = 3;
        c.actions[0].verifyWindow = 3 days;
        c.actions[0].cooldownPeriod = 1 days;
        c.actions[0].evidenceSpecCID = "ipfs://shift/starter-contribution";
    }

    /// @dev The setup signature of the wizard: permissions, founders, initial members, connections and, in an
    ///      admin-managed community, the close
    function _setup(Stack memory s, uint256 founders, uint256 members, bool close)
        internal
        view
        returns (bytes[] memory)
    {
        return _setupWith(s, founders, members, 5, close);
    }

    function _setupWith(Stack memory s, uint256 founders, uint256 members, uint256 verifiers, bool close)
        internal
        view
        returns (bytes[] memory calls)
    {
        calls = new bytes[](founders + (close ? 4 : 3));
        calls[0] = abi.encodeCall(
            BootstrapCoordinator.bootstrapAccessAndRuntime, (address(s.am), _matrix(s), _grants(s), _runtime(s))
        );
        for (uint256 i; i < founders; ++i) {
            calls[1 + i] = _founder(s, i == 0 ? operator : address(uint160(0xC000 + i)));
        }
        calls[founders + 1] = abi.encodeCall(
            BootstrapCoordinator.bootstrapInitialization, (address(s.am), _initialization(s, members, verifiers))
        );
        calls[founders + 2] =
            abi.encodeCall(BootstrapCoordinator.connectModules, (address(s.am), _connections(s)));
        if (close) {
            calls[founders + 3] =
                abi.encodeCall(BootstrapCoordinator.finishAdminManaged, (address(s.am), address(s.timelock)));
        }
    }

    function _isAdmin(Stack memory s, address who) internal view returns (bool admin) {
        (admin,) = s.am.hasRole(0, who);
    }

    function _assertConnected(Stack memory s) internal view {
        assertEq(s.adapter.guard(), address(s.guard));
        assertEq(s.guard.timelock(), address(s.timelock));
        assertTrue(s.adapter.callAllowed(address(s.router), RevenueRouter.withdrawTreasury.selector));
        assertTrue(s.adapter.callAllowed(address(s.offers), WorkOffers.publish.selector));
        assertTrue(s.router.supportedTokens(address(usdc)));
        assertEq(address(s.housing.paramController()), address(pc));
        assertEq(s.housing.communityTreasury(), s.safe);
        assertTrue(s.catalog.stockProviders(address(s.housing)));
        assertEq(s.disputes.disputeReceiver(), address(s.marketplace));
        assertEq(address(s.disputes.arbitrator()), arbitrator);
        assertEq(address(s.cohorts.paramController()), address(pc));
        assertEq(s.cohorts.investorApproval(), address(s.approval));
        assertEq(s.cohorts.revenueRouter(), address(s.router));
        assertEq(s.cohorts.cohortManager(), address(s.cohortManager));
        assertEq(address(s.marketplace.investorApproval()), address(s.approval));
        assertEq(address(s.cohortManager.arbitrator()), arbitrator);
        assertEq(address(s.engagements.juryRandomness()), address(s.jury));
        assertEq(address(s.offers.arbitrator()), arbitrator);
        assertEq(registry.extensionModules(s.id, keccak256("membershipInvites")), address(s.invites));
        assertEq(registry.extensionModules(s.id, keccak256("workOffers")), address(s.offers));
    }

    /*//////////////////////////////////////////////////////////////
                                 TESTS
    //////////////////////////////////////////////////////////////*/

    function testPrepareGivesTheWalletItsAccessManagerAndItsSafe() public {
        Stack memory s = _prepare(operator, 1);
        assertTrue(_isAdmin(s, operator));
        assertTrue(_isAdmin(s, address(coordinator)));
        assertFalse(_isAdmin(s, stranger));
        address[] memory owners = ISafe(s.safe).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], operator, "the wallet, never the coordinator");
        assertEq(ISafe(s.safe).getThreshold(), 1);
    }

    function testCoordinatorCarriesTheHelperThatGuardsPin() public {
        assertEq(address(helper).codehash, address(new SafeHandoffHelper()).codehash);
    }

    function testPrepareWithoutSafe() public {
        vm.prank(operator);
        (address am, address safe) =
            coordinator.prepareCommunity(type(ShiftAccessManager).creationCode, address(0), address(0), "", 0);
        assertEq(safe, address(0));
        assertGt(am.code.length, 0);
    }

    function testAdminManagedCommunityInOneSetupSignature() public {
        Stack memory s = _create(operator, 1, false);
        bytes[] memory calls = _setup(s, 3, 10, true);

        vm.prank(operator);
        coordinator.multicall(calls);

        _assertConnected(s);
        assertTrue(s.credentials.isMember(operator));
        assertTrue(s.credentials.isMember(address(uint160(0xC002))));
        assertEq(s.membership.balanceOf(address(uint160(0xA009))), 100e18);

        assertTrue(_isAdmin(s, operator));
        assertFalse(_isAdmin(s, address(coordinator)), "the coordinator keeps nothing");
        assertFalse(_isAdmin(s, address(s.timelock)));
        (bool approver,) = s.am.hasRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, operator);
        assertTrue(approver);
        (bool coordinatorApprover,) = s.am.hasRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, address(coordinator));
        assertFalse(coordinatorApprover);

        bytes32 timelockAdmin = s.timelock.DEFAULT_ADMIN_ROLE();
        assertTrue(s.timelock.hasRole(timelockAdmin, operator), "a later handoff starts from the wallet");
        assertFalse(s.timelock.hasRole(timelockAdmin, address(s.am)));
        assertEq(ISafe(s.safe).getOwners()[0], operator);
        assertEq(_slot(s.safe, MODULE_GUARD_SLOT), address(s.guard));
    }

    function testGovernanceManagedCommunityEndsWithTheTimelockAsOnlyAuthority() public {
        Stack memory s = _create(operator, 1, true);
        address[] memory owners = ISafe(s.safe).getOwners();
        assertEq(owners.length, 1);
        assertEq(owners[0], address(s.timelock));

        bytes[] memory calls = _setup(s, 1, 2, false);
        vm.prank(operator);
        coordinator.multicall(calls);
        _assertConnected(s);
        assertTrue(_isAdmin(s, operator), "until the close");

        vm.prank(operator);
        coordinator.finishGovernanceManaged(address(s.am), address(s.timelock), address(s.governor));

        assertTrue(_isAdmin(s, address(s.timelock)));
        assertFalse(_isAdmin(s, operator));
        assertFalse(_isAdmin(s, address(coordinator)));
        ShiftTimelockController t = s.timelock;
        assertTrue(t.hasRole(t.PROPOSER_ROLE(), address(s.governor)));
        assertTrue(t.hasRole(t.EXECUTOR_ROLE(), address(s.governor)));
        assertTrue(t.hasRole(t.CANCELLER_ROLE(), address(s.governor)));
        bytes32 timelockAdmin = t.DEFAULT_ADMIN_ROLE();
        assertTrue(t.hasRole(timelockAdmin, address(t)));
        assertFalse(t.hasRole(timelockAdmin, address(s.am)));
        assertFalse(t.hasRole(timelockAdmin, operator));
        assertFalse(t.hasRole(timelockAdmin, address(coordinator)));

        vm.prank(operator);
        vm.expectRevert();
        s.adapter.setTokenAllowed(address(usdc), false);
    }

    function testGovernanceCloseRejectsTheGovernorOfAnotherTimelock() public {
        Stack memory s = _create(operator, 1, true);
        Stack memory other = _create(operator, 2, true);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Governor of another timelock"));
        vm.prank(operator);
        coordinator.finishGovernanceManaged(address(s.am), address(s.timelock), address(other.governor));
    }

    function testConnectingTwiceWritesNothingAgain() public {
        Stack memory s = _create(operator, 1, false);
        vm.startPrank(operator);
        coordinator.connectModules(address(s.am), _connections(s));
        vm.recordLogs();
        coordinator.connectModules(address(s.am), _connections(s));
        vm.stopPrank();
        assertEq(vm.getRecordedLogs().length, 1, "only ModulesConnected");
        _assertConnected(s);
    }

    function testConnectionsWithoutGuardOrArbitrators() public {
        Stack memory s = _create(operator, 1, false);
        BootstrapCoordinator.ConnectionsConfig memory c = _connections(s);
        c.treasuryGuard = address(0);
        c.commerceArbitrator = address(0);
        c.investmentArbitrator = address(0);
        c.workOffersArbitrator = address(0);
        vm.prank(operator);
        coordinator.connectModules(address(s.am), c);
        assertEq(s.adapter.guard(), address(0));
        assertEq(address(s.disputes.arbitrator()), address(0));
        assertEq(address(s.cohortManager.arbitrator()), address(0));
        assertEq(address(s.offers.arbitrator()), address(0));
        assertEq(s.cohorts.revenueRouter(), address(s.router));
    }

    function testSetupIsAllOrNothing() public {
        Stack memory s = _create(operator, 1, false);
        bytes[] memory calls = _setup(s, 1, 2, true);
        // The coordinator has already left: the call after the close fails
        bytes[] memory broken = new bytes[](calls.length + 1);
        for (uint256 i; i < calls.length; ++i) broken[i] = calls[i];
        broken[calls.length] = _founder(s, stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, address(coordinator)));
        vm.prank(operator);
        coordinator.multicall(broken);
        assertFalse(s.credentials.isMember(operator));
        assertTrue(_isAdmin(s, address(coordinator)));
    }

    /// @dev A stranger has a manager and a community of their own while the victim's is being created
    function testStrangerCannotReachAnotherCommunity() public {
        Stack memory victim = _create(operator, 1, false);
        Stack memory own = _prepare(stranger, 2);
        address am = address(own.am);

        vm.startPrank(stranger);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        coordinator.connectModules(address(victim.am), _connections(victim));
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        coordinator.finishAdminManaged(address(victim.am), address(victim.timelock));
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        coordinator.finishGovernanceManaged(address(victim.am), address(victim.timelock), address(victim.governor));

        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Community of another AccessManager"));
        coordinator.connectModules(am, _connections(victim));

        // The timelock obeys the victim's manager, not this one
        bytes32 role = victim.timelock.DEFAULT_ADMIN_ROLE();
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, am, role));
        coordinator.finishAdminManaged(am, address(victim.timelock));
        vm.expectRevert(abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, am, role));
        coordinator.finishGovernanceManaged(am, address(victim.timelock), address(victim.governor));
        vm.stopPrank();

        // A community that lists the modules of the victim
        CommunityRegistry.ModuleAddresses memory m = _modules(victim);
        m.accessManager = am;
        BootstrapCoordinator.ConnectionsConfig memory c = _connections(victim);
        c.communityId = _register(stranger, m);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Module of another AccessManager"));
        vm.prank(stranger);
        coordinator.connectModules(am, c);
    }

    function testStrangerInsideTheBatchIsStillTheCaller() public {
        Stack memory s = _create(operator, 1, false);
        bytes[] memory calls = _setup(s, 1, 0, true);
        vm.expectRevert(abi.encodeWithSelector(Errors.NotAuthorized.selector, stranger));
        vm.prank(stranger);
        coordinator.multicall(calls);
    }

    function testGuardIsOnlyInstalledFromASafe() public {
        Stack memory s = _prepare(operator, 1);
        _deployModules(s);
        bytes memory data = abi.encodeCall(
            BootstrapCoordinator.installTreasuryGuard, (_guardInitCode(s, s.safe), address(0))
        );
        bytes[] memory calls = new bytes[](1);
        calls[0] = data;
        vm.startPrank(operator);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Only from a Safe"));
        coordinator.multicall(calls);
        vm.expectRevert(abi.encodeWithSelector(Errors.InvalidInput.selector, "Only from a Safe"));
        coordinator.installTreasuryGuard(_guardInitCode(s, s.safe), address(0));
        vm.stopPrank();
    }

    function testGuardOfAnotherSafeIsNotInstalled() public {
        Stack memory s = _prepare(operator, 1);
        _deployModules(s);
        Stack memory other = _prepare(operator, 2);
        bytes memory data = abi.encodeCall(
            BootstrapCoordinator.installTreasuryGuard, (_guardInitCode(s, other.safe), address(0))
        );
        bytes memory sig = harness.approvedSig(operator);
        vm.prank(operator);
        vm.expectRevert(); // the Safe reports its own GS013
        ISafe(s.safe).execTransaction(
            address(coordinator), 0, data, SafeOperation.DelegateCall, 0, 0, 0, address(0), payable(address(0)), sig
        );
        assertEq(_slot(s.safe, GUARD_SLOT), address(0));
    }

    function testStrangerCannotInstallAGuard() public {
        Stack memory s = _prepare(operator, 1);
        _deployModules(s);
        bytes memory data = abi.encodeCall(
            BootstrapCoordinator.installTreasuryGuard, (_guardInitCode(s, s.safe), stranger)
        );
        bytes memory sig = harness.approvedSig(stranger);
        vm.prank(stranger);
        vm.expectRevert();
        ISafe(s.safe).execTransaction(
            address(coordinator), 0, data, SafeOperation.DelegateCall, 0, 0, 0, address(0), payable(address(0)), sig
        );
    }

    /// @dev Execution gas plus what the calldata costs; the cap applies to the whole transaction
    function _txGas(address wallet, address to, bytes memory data) internal returns (uint256 used) {
        used = 21_000;
        for (uint256 i; i < data.length; ++i) used += data[i] == 0 ? 4 : 16;
        vm.cool(address(coordinator));
        vm.prank(wallet);
        uint256 before = gasleft();
        (bool ok,) = to.call(data);
        used += before - gasleft();
        assertTrue(ok);
    }

    function _setupGas(uint256 founders, uint256 members, uint256 verifiers) internal returns (uint256) {
        Stack memory s = _create(operator, 1, false);
        bytes[] memory calls = _setupWith(s, founders, members, verifiers, true);
        return _txGas(operator, address(coordinator), abi.encodeCall(coordinator.multicall, (calls)));
    }

    /// @dev The largest communities that the wizard accepts (MAX_FOUNDERS and SETUP_GAS in its config.ts). The deployer
    ///      is one more founder, and every founder also receives tokens. The wizard asks for 20% over the estimate.
    function testLargestFounderListOfTheWizardFitsInOneTransaction() public {
        uint256 used = _setupGas(14, 14, 0);
        emit log_named_uint("setup gas, 13 founders and the deployer", used);
        assertLt(used * 12 / 10, TX_GAS_CAP);
    }

    function testLargestMemberListOfTheWizardFitsInOneTransaction() public {
        uint256 used = _setupGas(2, 61, 0);
        emit log_named_uint("setup gas, 1 founder, the deployer and 59 members", used);
        assertLt(used * 12 / 10, TX_GAS_CAP);
    }
}
