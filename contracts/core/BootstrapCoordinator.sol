// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";
import {Roles} from "contracts/libs/Roles.sol";
import {Types} from "contracts/libs/Types.sol";
import {Multicall} from "@openzeppelin/contracts/utils/Multicall.sol";
import {Address} from "@openzeppelin/contracts/utils/Address.sol";
import {ISafe} from "contracts/interfaces/ISafe.sol";
import {SafeHandoffHelper} from "contracts/core/SafeHandoffHelper.sol";
import {ICommunityRegistry} from "contracts/modules/interfaces/ICommunityRegistry.sol";
import {RevenueRouter} from "contracts/modules/RevenueRouter.sol";
import {WorkOffers} from "contracts/modules/WorkOffers.sol";

interface IAccessManagerBootstrap {
    function ADMIN_ROLE() external view returns (uint64);

    function hasRole(uint64 roleId, address account) external view returns (bool isMember, uint32 executionDelay);

    function setTargetFunctionRole(address target, bytes4[] calldata selectors, uint64 roleId) external;

    function grantRole(uint64 roleId, address account, uint32 executionDelay) external;

    function revokeRole(uint64 roleId, address account) external;

    function getTargetFunctionRole(address target, bytes4 selector) external view returns (uint64);

    function execute(address target, bytes calldata data) external payable returns (uint32);
}

interface IManagedModuleBootstrap {
    function authority() external view returns (address);
}

interface IMembershipTokenBootstrap {
    function balanceOf(address account) external view returns (uint256);

    function batchMint(address[] calldata recipients, uint256[] calldata amounts, string calldata reason) external;
}

interface IVerifierElectionBootstrap {
    function getVerifierSet()
        external
        view
        returns (
            address[] memory verifiers,
            uint256[] memory powers,
            uint256 totalPower,
            uint64 lastUpdated,
            string memory lastReasonCID
        );

    function setVerifierSet(address[] calldata addrs, uint256[] calldata weights, string calldata reasonCID) external;
}

interface IValuableActionRegistryInit {
    function proposalRefUsed(bytes32 proposalRef) external view returns (bool);

    function proposeValuableActionByAuthority(Types.ValuableAction calldata params, bytes32 proposalRef)
        external
        returns (uint256 valuableActionId);

    function activateFromGovernance(uint256 valuableActionId, bytes32 proposalRef) external;
}

interface ICredentialManagerBootstrap {
    function MEMBER_COURSE() external view returns (bytes32);

    function isMember(address account) external view returns (bool);

    function courses(bytes32 courseId) external view returns (address verifier, bool active, bool exists);

    function defineCourse(bytes32 courseId, address verifier, bool active) external;

    function grantCredential(bytes32 courseId, address applicant) external returns (uint256 tokenId);
}

interface IValuableActionRegistryBootstrap {
    function valuableActionSBT() external view returns (address);


    function setValuableActionSBT(address sbt) external;

}

interface IVerifierPowerTokenBootstrap {
    function communityInitialized() external view returns (bool);

    function initializeCommunity(string calldata metadataURI) external;
}

interface IRevenueRouterBootstrap {
    function communityTreasuries() external view returns (address);

    function supportedTokens(address token) external view returns (bool);

    function setCommunityTreasury(address treasury) external;

    function setSupportedToken(address token, bool supported) external;
}

interface ITreasuryAdapterBootstrap {
    function tokenAllowed(address token) external view returns (bool);


    function capBps(address token) external view returns (uint16);

    function setTokenAllowed(address token, bool allowed) external;


    function setCapBps(address token, uint16 capBpsValue) external;

    function guard() external view returns (address);

    function setGuard(address newGuard) external;

    function callAllowed(address target, bytes4 selector) external view returns (bool);

    function setCallAllowed(address target, bytes4 selector, bool allowed) external;
}

interface IStoreCatalogBootstrap {
    function communityActive() external view returns (bool);

    function setCommunityActive(bool active) external;

    function stockProviders(address provider) external view returns (bool);

    function setStockProvider(address provider, bool allowed) external;
}

interface IExtensionRegistryBootstrap is ICommunityRegistry {
    function extensionModules(uint256 communityId, bytes32 key) external view returns (address);

    function setExtensionModule(uint256 communityId, bytes32 moduleKey, address moduleAddress) external;
}

interface ISafeProxyFactoryBootstrap {
    function createProxyWithNonce(address singleton, bytes calldata initializer, uint256 saltNonce)
        external
        returns (address proxy);
}

interface ITreasuryGuardBootstrap {
    function safe() external view returns (address);

    function timelock() external view returns (address);

    function bindTimelock(address timelock_) external;
}

interface ITimelockBootstrap {
    function DEFAULT_ADMIN_ROLE() external view returns (bytes32);

    function PROPOSER_ROLE() external view returns (bytes32);

    function EXECUTOR_ROLE() external view returns (bytes32);

    function CANCELLER_ROLE() external view returns (bytes32);

    function hasRole(bytes32 role, address account) external view returns (bool);

    function grantRole(bytes32 role, address account) external;

    function renounceRole(bytes32 role, address callerConfirmation) external;
}

interface IGovernorBootstrap {
    function timelock() external view returns (address);
}

/// @dev Setters that several modules share
interface IParamControlledBootstrap {
    function paramController() external view returns (address);

    function setParamController(address newController) external;
}

interface IArbitrableBootstrap {
    function arbitrator() external view returns (address);

    function setArbitrator(address newArbitrator, bytes calldata extraData) external;
}

interface IInvestorApprovedBootstrap {
    function investorApproval() external view returns (address);

    function setInvestorApproval(address approval) external;
}

interface ICohortRegistryBootstrap {
    function revenueRouter() external view returns (address);

    function setRevenueRouter(address router) external;

    function cohortManager() external view returns (address);

    function setCohortManager(address manager_) external;
}

interface IHousingManagerBootstrap {
    function communityTreasury() external view returns (address);

    function setCommunityTreasury(address treasury) external;
}

interface ICommerceDisputesBootstrap {
    function disputeReceiver() external view returns (address);

    function setDisputeReceiver(address receiver) external;
}

interface IEngagementsBootstrap {
    function juryRandomness() external view returns (address);

    function setJuryRandomness(address newRandomness) external;
}

/// @title BootstrapCoordinator
/// @notice Creates and configures a community with as few signatures as possible (SHI-443). `multicall` joins any of the
///         calls below in one transaction, with the same caller.
/// @dev Caller must currently hold ADMIN_ROLE on the AccessManager, and this coordinator
///      must also hold ADMIN_ROLE to execute the writes. It keeps no storage of its own.
contract BootstrapCoordinator is Multicall {
    /// @dev Keys of the modules that the registry keeps outside its fixed struct
    bytes32 internal constant MEMBERSHIP_INVITES_KEY = keccak256("membershipInvites");
    bytes32 internal constant WORK_OFFERS_KEY = keccak256("workOffers");

    address private immutable SELF = address(this);
    /// @notice The delegatecall target that every treasury guard pins: stateless, one per network
    SafeHandoffHelper public immutable handoffHelper = new SafeHandoffHelper();

    /// @notice What `connectModules` needs besides the modules that the registry already lists
    /// @dev Zero `treasuryGuard` (EOA treasury) and zero arbitrators are skipped
    struct ConnectionsConfig {
        address communityRegistry;
        uint256 communityId;
        address orderToken;
        address treasuryGuard;
        address investorApproval;
        address juryRandomness;
        address membershipInvites;
        address workOffers;
        address commerceArbitrator;
        address investmentArbitrator;
        address workOffersArbitrator;
    }

    event CommunityPrepared(address indexed operator, address indexed accessManager, address treasurySafe);
    event ModulesConnected(address indexed operator, uint256 indexed communityId);
    event AuthorityFinalized(address indexed accessManager, address indexed admin);

    struct TargetRoleConfig {
        address target;
        bytes4[] selectors;
        uint64 role;
    }

    struct RoleGrant {
        uint64 role;
        address account;
        uint32 executionDelay;
    }

    struct RuntimeBootstrapConfig {
        uint256 communityId;
        address valuableActionRegistry;
        address verifierPowerToken;
        address valuableActionSBT;
        address revenueRouter;
        address treasuryAdapter;
        address storeCatalog;
        address treasuryVault;
        address[] supportedTokens;
        uint16 tokenCapBps;
        string verifierMetadataURI;
    }

    struct MembershipBootstrapConfig {
        address credentialManager;
        address membershipInvites;
        address founder;
        uint64 approverRole;
    }

    /// @notice Initial community state applied once, before the coordinator's ADMIN_ROLE is revoked (SHI-203).
    /// @dev Every section is optional: an empty array skips it.
    struct InitializationConfig {
        uint256 communityId;
        address membershipToken;
        address[] members;
        uint256[] memberAmounts;
        string memberReason;
        address verifierElection;
        address[] verifiers;
        uint256[] verifierWeights;
        string verifierReason;
        address valuableActionRegistry;
        Types.ValuableAction[] actions;
    }

    event CommunityInitialized(
        address indexed operator,
        uint256 indexed communityId,
        uint256 membersMinted,
        uint256 verifiersSet,
        uint256 actionsActivated
    );

    event MembershipBootstrapped(
        address indexed operator,
        address indexed credentialManager,
        address indexed membershipInvites,
        address founder
    );

    event AccessManagerBootstrapped(
        address indexed accessManager,
        address indexed operator,
        uint256 selectorConfigCount,
        uint256 roleGrantCount
    );

    event RuntimeBootstrapped(address indexed operator, uint256 indexed communityId, uint256 supportedTokenCount);

    /*//////////////////////////////////////////////////////////////
                         CREATION (SHI-443)
    //////////////////////////////////////////////////////////////*/

    /// @notice Creates the AccessManager of a new community, with the caller and this coordinator as admins, and its
    ///         treasury Safe.
    /// @param accessManagerCreationCode ShiftAccessManager creation code, without its constructor argument
    /// @param safeProxyFactory Zero when the treasury already exists
    /// @param safeSetup `Safe.setup` calldata: it names the owners, this coordinator is none of them
    function prepareCommunity(
        bytes calldata accessManagerCreationCode,
        address safeProxyFactory,
        address safeSingleton,
        bytes calldata safeSetup,
        uint256 safeSaltNonce
    ) external returns (address accessManager, address treasurySafe) {
        accessManager = _create(bytes.concat(accessManagerCreationCode, abi.encode(address(this))));
        IAccessManagerBootstrap manager = IAccessManagerBootstrap(accessManager);
        manager.grantRole(manager.ADMIN_ROLE(), msg.sender, 0);

        if (safeProxyFactory != address(0)) {
            treasurySafe = ISafeProxyFactoryBootstrap(safeProxyFactory).createProxyWithNonce(
                safeSingleton, safeSetup, safeSaltNonce
            );
        }
        emit CommunityPrepared(msg.sender, accessManager, treasurySafe);
    }

    /// @notice Creates the TreasuryPolicyGuard of a Safe and installs it. The Safe DELEGATECALLs this function, signed by
    ///         its owner: every write is on the Safe itself.
    /// @param guardInitCode TreasuryPolicyGuard creation code with its constructor arguments
    /// @param newOwner The timelock in a governance-managed community, which becomes the only owner. Zero keeps the owners
    function installTreasuryGuard(bytes calldata guardInitCode, address newOwner)
        external
        returns (address guard)
    {
        if (address(this) == SELF) revert Errors.InvalidInput("Only from a Safe");
        guard = _create(guardInitCode);
        // The guard of another Safe would lock this one
        if (ITreasuryGuardBootstrap(guard).safe() != address(this)) revert Errors.InvalidInput("Guard of another Safe");

        ISafe(address(this)).setModuleGuard(guard);
        ISafe(address(this)).setGuard(guard);
        if (newOwner != address(0)) {
            Address.functionDelegateCall(address(handoffHelper), abi.encodeCall(SafeHandoffHelper.completeHandoff, (newOwner)));
        }
    }

    function _create(bytes memory initCode) private returns (address deployed) {
        if (initCode.length == 0) revert Errors.InvalidInput("Empty init code");
        assembly ("memory-safe") {
            deployed := create(0, add(initCode, 0x20), mload(initCode))
        }
        if (deployed == address(0) || deployed.code.length == 0) revert Errors.InvalidInput("Create failed");
    }

    /*//////////////////////////////////////////////////////////////
                       CONNECTIONS (SHI-443)
    //////////////////////////////////////////////////////////////*/

    /// @notice Writes every address that a module keeps of another one, once the community is registered.
    /// @dev Idempotent: a value that is already right is not written again.
    function connectModules(address accessManager, ConnectionsConfig calldata cfg) external {
        IAccessManagerBootstrap manager = _requireAdminPair(accessManager);
        IExtensionRegistryBootstrap registry = IExtensionRegistryBootstrap(cfg.communityRegistry);
        ICommunityRegistry.ModuleAddresses memory m = registry.getCommunityModules(cfg.communityId);
        // The registry accepts this coordinator in every community that is being created: the caller must be of this one
        if (m.accessManager != accessManager) revert Errors.InvalidInput("Community of another AccessManager");

        _connectTreasury(manager, m, cfg);
        _connectCommerce(manager, m, cfg);
        _connectInvestment(manager, m, cfg);

        _requireManagedBy(manager, m.engagementsManager);
        IEngagementsBootstrap engagements = IEngagementsBootstrap(m.engagementsManager);
        if (engagements.juryRandomness() != cfg.juryRandomness) engagements.setJuryRandomness(cfg.juryRandomness);
        _setArbitrator(manager, cfg.workOffers, cfg.workOffersArbitrator);

        _registerExtension(registry, cfg.communityId, MEMBERSHIP_INVITES_KEY, cfg.membershipInvites);
        _registerExtension(registry, cfg.communityId, WORK_OFFERS_KEY, cfg.workOffers);

        emit ModulesConnected(msg.sender, cfg.communityId);
    }

    function _connectTreasury(
        IAccessManagerBootstrap manager,
        ICommunityRegistry.ModuleAddresses memory m,
        ConnectionsConfig calldata cfg
    ) private {
        _requireManagedBy(manager, m.treasuryAdapter);
        ITreasuryAdapterBootstrap adapter = ITreasuryAdapterBootstrap(m.treasuryAdapter);
        if (cfg.treasuryGuard != address(0)) {
            _requireManagedBy(manager, cfg.treasuryGuard);
            ITreasuryGuardBootstrap guard = ITreasuryGuardBootstrap(cfg.treasuryGuard);
            // Both are set only once
            if (guard.safe() != m.treasuryVault) revert Errors.InvalidInput("Guard of another Safe");
            if (adapter.guard() != cfg.treasuryGuard) adapter.setGuard(cfg.treasuryGuard);
            if (guard.timelock() != m.timelock) guard.bindTimelock(m.timelock);
        }
        // The treasury collects its part of the sales and may publish work offers (SHI-352, SHI-337)
        _allowCall(adapter, m.revenueRouter, RevenueRouter.withdrawTreasury.selector);
        _allowCall(adapter, cfg.workOffers, WorkOffers.publish.selector);
    }

    function _connectCommerce(
        IAccessManagerBootstrap manager,
        ICommunityRegistry.ModuleAddresses memory m,
        ConnectionsConfig calldata cfg
    ) private {
        _requireManagedBy(manager, m.revenueRouter);
        IRevenueRouterBootstrap router = IRevenueRouterBootstrap(m.revenueRouter);
        if (!router.supportedTokens(cfg.orderToken)) router.setSupportedToken(cfg.orderToken, true);

        _setParamController(manager, m.housingManager, m.paramController);
        IHousingManagerBootstrap housing = IHousingManagerBootstrap(m.housingManager);
        if (housing.communityTreasury() != m.treasuryVault) housing.setCommunityTreasury(m.treasuryVault);

        _requireManagedBy(manager, m.storeCatalog);
        IStoreCatalogBootstrap catalog = IStoreCatalogBootstrap(m.storeCatalog);
        if (!catalog.stockProviders(m.housingManager)) catalog.setStockProvider(m.housingManager, true);

        _requireManagedBy(manager, m.commerceDisputes);
        ICommerceDisputesBootstrap disputes = ICommerceDisputesBootstrap(m.commerceDisputes);
        if (disputes.disputeReceiver() != m.marketplace) disputes.setDisputeReceiver(m.marketplace);
        _setArbitrator(manager, m.commerceDisputes, cfg.commerceArbitrator);
    }

    function _connectInvestment(
        IAccessManagerBootstrap manager,
        ICommunityRegistry.ModuleAddresses memory m,
        ConnectionsConfig calldata cfg
    ) private {
        _setParamController(manager, m.cohortRegistry, m.paramController);
        _setInvestorApproval(manager, m.cohortRegistry, cfg.investorApproval);
        ICohortRegistryBootstrap cohorts = ICohortRegistryBootstrap(m.cohortRegistry);
        if (cohorts.revenueRouter() != m.revenueRouter) cohorts.setRevenueRouter(m.revenueRouter);
        if (cohorts.cohortManager() != m.investmentCohortManager) cohorts.setCohortManager(m.investmentCohortManager);
        _setInvestorApproval(manager, m.marketplace, cfg.investorApproval);
        _setArbitrator(manager, m.investmentCohortManager, cfg.investmentArbitrator);
    }

    function _allowCall(ITreasuryAdapterBootstrap adapter, address target, bytes4 selector) private {
        if (!adapter.callAllowed(target, selector)) adapter.setCallAllowed(target, selector, true);
    }

    function _setParamController(IAccessManagerBootstrap manager, address module, address controller) private {
        _requireManagedBy(manager, module);
        if (IParamControlledBootstrap(module).paramController() != controller) {
            IParamControlledBootstrap(module).setParamController(controller);
        }
    }

    /// @dev Set once: another value is left to fail in the module
    function _setInvestorApproval(IAccessManagerBootstrap manager, address module, address approval) private {
        _requireManagedBy(manager, module);
        if (IInvestorApprovedBootstrap(module).investorApproval() != approval) {
            IInvestorApprovedBootstrap(module).setInvestorApproval(approval);
        }
    }

    function _setArbitrator(IAccessManagerBootstrap manager, address module, address arbitrator) private {
        if (arbitrator == address(0)) return;
        _requireManagedBy(manager, module);
        if (IArbitrableBootstrap(module).arbitrator() != arbitrator) {
            IArbitrableBootstrap(module).setArbitrator(arbitrator, "");
        }
    }

    function _registerExtension(IExtensionRegistryBootstrap registry, uint256 communityId, bytes32 key, address module)
        private
    {
        if (registry.extensionModules(communityId, key) != module) registry.setExtensionModule(communityId, key, module);
    }

    /*//////////////////////////////////////////////////////////////
                        FINAL AUTHORITY (SHI-443)
    //////////////////////////////////////////////////////////////*/

    /// @notice Leaves the caller as the admin: it also approves credentials and administers the timelock, which is given
    ///         its powers in a later handoff. The coordinator keeps nothing.
    /// @dev The timelock is deployed with the AccessManager as its admin, so only an admin of this community reaches it
    function finishAdminManaged(address accessManager, address timelock) external {
        IAccessManagerBootstrap manager = _requireAdminPair(accessManager);
        (bool approver,) = manager.hasRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, msg.sender);
        if (!approver) manager.grantRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, msg.sender, 0);

        bytes32 timelockAdmin = ITimelockBootstrap(timelock).DEFAULT_ADMIN_ROLE();
        _grantInTimelock(manager, timelock, timelockAdmin, msg.sender);
        _leaveTimelock(manager, timelock, timelockAdmin);

        manager.revokeRole(manager.ADMIN_ROLE(), address(this));
        emit AuthorityFinalized(accessManager, msg.sender);
    }

    /// @notice Gives the community to its governance: the Governor acts through the timelock and the timelock is the only
    ///         admin. Neither the caller nor the coordinator keeps a power. It cannot be undone.
    function finishGovernanceManaged(address accessManager, address timelock, address governor) external {
        IAccessManagerBootstrap manager = _requireAdminPair(accessManager);
        if (IGovernorBootstrap(governor).timelock() != timelock) revert Errors.InvalidInput("Governor of another timelock");

        ITimelockBootstrap target = ITimelockBootstrap(timelock);
        _grantInTimelock(manager, timelock, target.PROPOSER_ROLE(), governor);
        _grantInTimelock(manager, timelock, target.EXECUTOR_ROLE(), governor);
        _grantInTimelock(manager, timelock, target.CANCELLER_ROLE(), governor);
        _leaveTimelock(manager, timelock, target.DEFAULT_ADMIN_ROLE());

        uint64 adminRole = manager.ADMIN_ROLE();
        manager.grantRole(adminRole, timelock, 0);
        manager.revokeRole(adminRole, msg.sender);
        manager.revokeRole(adminRole, address(this));
        emit AuthorityFinalized(accessManager, timelock);
    }

    function _grantInTimelock(IAccessManagerBootstrap manager, address timelock, bytes32 role, address account) private {
        if (ITimelockBootstrap(timelock).hasRole(role, account)) return;
        manager.execute(timelock, abi.encodeCall(ITimelockBootstrap.grantRole, (role, account)));
    }

    function _leaveTimelock(IAccessManagerBootstrap manager, address timelock, bytes32 adminRole) private {
        manager.execute(timelock, abi.encodeCall(ITimelockBootstrap.renounceRole, (adminRole, address(manager))));
    }

    /*//////////////////////////////////////////////////////////////
                        ROLES AND RUNTIME
    //////////////////////////////////////////////////////////////*/

    /// @notice Configure selector roles and grants on a target AccessManager.
    /// @param accessManager Address of the AccessManager to configure.
    /// @param selectorConfigs Selector-role assignments to apply.
    /// @param roleGrants Role memberships to ensure.
    function configureAccessManager(
        address accessManager,
        TargetRoleConfig[] calldata selectorConfigs,
        RoleGrant[] calldata roleGrants
    ) external {
        IAccessManagerBootstrap manager = _requireAdminPair(accessManager);

        _applyAccessManagerConfig(manager, selectorConfigs, roleGrants, accessManager);
    }

    /// @notice Configure AccessManager and all community runtime defaults in one transaction.
    /// @dev Intended for fresh community deployment to avoid post-bootstrap reconciliation tx.
    function bootstrapAccessAndRuntime(
        address accessManager,
        TargetRoleConfig[] calldata selectorConfigs,
        RoleGrant[] calldata roleGrants,
        RuntimeBootstrapConfig calldata runtimeConfig
    ) external {
        IAccessManagerBootstrap manager = _requireAdminPair(accessManager);

        _applyAccessManagerConfig(manager, selectorConfigs, roleGrants, accessManager);
        _applyRuntimeBootstrap(manager, runtimeConfig);

        emit RuntimeBootstrapped(msg.sender, runtimeConfig.communityId, runtimeConfig.supportedTokens.length);
    }

    /// @notice Define the `community-member` course, authorize MembershipInvites and admit the founder (SHI-210).
    /// @dev The coordinator borrows the approver role for the duration of the call and gives it back.
    ///      Idempotent: an existing course, grant or credential is left as it is.
    function bootstrapMembership(address accessManager, MembershipBootstrapConfig calldata cfg) external {
        IAccessManagerBootstrap manager = _requireAdminPair(accessManager);
        if (cfg.credentialManager == address(0) || cfg.membershipInvites == address(0) || cfg.founder == address(0)) {
            revert Errors.ZeroAddress();
        }

        _requireManagedBy(manager, cfg.credentialManager);

        ICredentialManagerBootstrap credentials = ICredentialManagerBootstrap(cfg.credentialManager);
        bytes32 memberCourse = credentials.MEMBER_COURSE();

        (, , bool courseExists) = credentials.courses(memberCourse);
        if (!courseExists) {
            // The invites contract (not a person) verifies the member course, so the creator keeps no
            // unilateral admission power after the authority handoff (SHI-286).
            credentials.defineCourse(memberCourse, cfg.membershipInvites, true);
        }

        (bool invitesApprover,) = manager.hasRole(cfg.approverRole, cfg.membershipInvites);
        if (!invitesApprover) {
            manager.grantRole(cfg.approverRole, cfg.membershipInvites, 0);
        }

        if (!credentials.isMember(cfg.founder)) {
            (bool selfApprover,) = manager.hasRole(cfg.approverRole, address(this));
            if (!selfApprover) manager.grantRole(cfg.approverRole, address(this), 0);
            credentials.grantCredential(memberCourse, cfg.founder);
            if (!selfApprover) manager.revokeRole(cfg.approverRole, address(this));
        }

        emit MembershipBootstrapped(msg.sender, cfg.credentialManager, cfg.membershipInvites, cfg.founder);
    }

    /// @notice Mints the initial voting power, sets the initial verifier roster and activates the initial
    ///         valuable actions in one transaction. Idempotent: members who already hold tokens, a roster that
    ///         is already set and actions whose bootstrap reference was used are skipped.
    /// @dev Valuable actions use the deterministic bootstrap reference `bootstrapActionRef(communityId, index)`.
    ///      Only an AccessManager admin pair (caller and this coordinator) can reach this path, so the reference
    ///      is not a governance bypass: it exists only while the coordinator holds ADMIN_ROLE.
    function bootstrapInitialization(address accessManager, InitializationConfig calldata cfg) external {
        IAccessManagerBootstrap manager = _requireAdminPair(accessManager);
        if (cfg.communityId == 0) revert Errors.InvalidInput("Invalid communityId");

        uint256 minted = _initMembers(manager, cfg);
        uint256 verifiersSet = _initVerifiers(manager, cfg);
        uint256 activated = _initActions(manager, cfg);

        emit CommunityInitialized(msg.sender, cfg.communityId, minted, verifiersSet, activated);
    }

    function bootstrapActionRef(uint256 communityId, uint256 index) public pure returns (bytes32) {
        return keccak256(abi.encode("shift.bootstrap.valuable-action", communityId, index));
    }

    function _initMembers(IAccessManagerBootstrap manager, InitializationConfig calldata cfg)
        internal
        returns (uint256 minted)
    {
        uint256 n = cfg.members.length;
        if (n == 0) return 0;
        if (cfg.membershipToken == address(0)) revert Errors.ZeroAddress();
        if (n != cfg.memberAmounts.length) revert Errors.InvalidInput("Array length mismatch");

        _requireManagedBy(manager, cfg.membershipToken);

        IMembershipTokenBootstrap token = IMembershipTokenBootstrap(cfg.membershipToken);
        address[] memory pending = new address[](n);
        uint256[] memory amounts = new uint256[](n);
        for (uint256 i = 0; i < n; i++) {
            if (token.balanceOf(cfg.members[i]) != 0) continue;
            pending[minted] = cfg.members[i];
            amounts[minted] = cfg.memberAmounts[i];
            minted++;
        }
        if (minted == 0) return 0;
        assembly {
            mstore(pending, minted)
            mstore(amounts, minted)
        }

        (uint64 role, bool granted) = _borrow(manager, cfg.membershipToken, IMembershipTokenBootstrap.batchMint.selector);
        token.batchMint(pending, amounts, cfg.memberReason);
        _release(manager, role, granted);
    }

    function _initVerifiers(IAccessManagerBootstrap manager, InitializationConfig calldata cfg)
        internal
        returns (uint256)
    {
        uint256 n = cfg.verifiers.length;
        if (n == 0) return 0;
        if (cfg.verifierElection == address(0)) revert Errors.ZeroAddress();
        if (n != cfg.verifierWeights.length) revert Errors.InvalidInput("Array length mismatch");

        _requireManagedBy(manager, cfg.verifierElection);

        IVerifierElectionBootstrap election = IVerifierElectionBootstrap(cfg.verifierElection);
        (address[] memory current,,,,) = election.getVerifierSet();
        if (current.length != 0) return 0;

        (uint64 role, bool granted) =
            _borrow(manager, cfg.verifierElection, IVerifierElectionBootstrap.setVerifierSet.selector);
        election.setVerifierSet(cfg.verifiers, cfg.verifierWeights, cfg.verifierReason);
        _release(manager, role, granted);
        return n;
    }

    function _initActions(IAccessManagerBootstrap manager, InitializationConfig calldata cfg)
        internal
        returns (uint256 activated)
    {
        uint256 n = cfg.actions.length;
        if (n == 0) return 0;
        if (cfg.valuableActionRegistry == address(0)) revert Errors.ZeroAddress();

        _requireManagedBy(manager, cfg.valuableActionRegistry);

        IValuableActionRegistryInit registry = IValuableActionRegistryInit(cfg.valuableActionRegistry);
        (uint64 proposeRole, bool proposeGranted) =
            _borrow(manager, cfg.valuableActionRegistry, IValuableActionRegistryInit.proposeValuableActionByAuthority.selector);
        (uint64 activateRole, bool activateGranted) =
            _borrow(manager, cfg.valuableActionRegistry, IValuableActionRegistryInit.activateFromGovernance.selector);

        for (uint256 i = 0; i < n; i++) {
            bytes32 ref = bootstrapActionRef(cfg.communityId, i);
            if (registry.proposalRefUsed(ref)) continue;
            uint256 id = registry.proposeValuableActionByAuthority(cfg.actions[i], ref);
            registry.activateFromGovernance(id, ref);
            activated++;
        }

        _release(manager, activateRole, activateGranted);
        _release(manager, proposeRole, proposeGranted);
    }

    /// @dev Temporarily grants this coordinator the role a restricted selector requires. ADMIN_ROLE is already held.
    function _borrow(IAccessManagerBootstrap manager, address target, bytes4 selector)
        internal
        returns (uint64 role, bool granted)
    {
        role = manager.getTargetFunctionRole(target, selector);
        (bool has,) = manager.hasRole(role, address(this));
        if (!has) {
            manager.grantRole(role, address(this), 0);
            granted = true;
        }
    }

    function _release(IAccessManagerBootstrap manager, uint64 role, bool granted) internal {
        if (granted) manager.revokeRole(role, address(this));
    }

    function _requireAdminPair(address accessManager) internal view returns (IAccessManagerBootstrap manager) {
        if (accessManager == address(0)) revert Errors.ZeroAddress();

        manager = IAccessManagerBootstrap(accessManager);
        uint64 adminRole = manager.ADMIN_ROLE();

        // An execution delay would be bypassed here: the coordinator calls without one
        (bool callerIsAdmin, uint32 callerDelay) = manager.hasRole(adminRole, msg.sender);
        if (!callerIsAdmin || callerDelay != 0) revert Errors.NotAuthorized(msg.sender);

        (bool coordinatorIsAdmin,) = manager.hasRole(adminRole, address(this));
        if (!coordinatorIsAdmin) revert Errors.NotAuthorized(address(this));
    }

    /// @dev The caller chooses the AccessManager, so it proves nothing about a module that obeys another one: while the
    ///      coordinator is admin of several communities, a stranger could use a fake manager to write to their modules.
    function _requireManagedBy(IAccessManagerBootstrap manager, address module) internal view {
        if (IManagedModuleBootstrap(module).authority() != address(manager)) {
            revert Errors.InvalidInput("Module of another AccessManager");
        }
    }

    function _applyAccessManagerConfig(
        IAccessManagerBootstrap manager,
        TargetRoleConfig[] calldata selectorConfigs,
        RoleGrant[] calldata roleGrants,
        address accessManager
    ) internal {

        for (uint256 i = 0; i < selectorConfigs.length; i++) {
            TargetRoleConfig calldata cfg = selectorConfigs[i];
            if (cfg.target == address(0)) revert Errors.ZeroAddress();
            if (cfg.selectors.length == 0) revert Errors.InvalidInput("Empty selector config");

            manager.setTargetFunctionRole(cfg.target, cfg.selectors, cfg.role);
        }

        for (uint256 i = 0; i < roleGrants.length; i++) {
            RoleGrant calldata grantCfg = roleGrants[i];
            if (grantCfg.account == address(0)) revert Errors.ZeroAddress();

            (bool hasMembership,) = manager.hasRole(grantCfg.role, grantCfg.account);
            if (!hasMembership) {
                manager.grantRole(grantCfg.role, grantCfg.account, grantCfg.executionDelay);
            }
        }

        emit AccessManagerBootstrapped(accessManager, msg.sender, selectorConfigs.length, roleGrants.length);
    }

    function _applyRuntimeBootstrap(IAccessManagerBootstrap manager, RuntimeBootstrapConfig calldata cfg) internal {
        if (cfg.communityId == 0) revert Errors.InvalidInput("Invalid communityId");
        if (cfg.valuableActionRegistry == address(0)) revert Errors.ZeroAddress();
        if (cfg.verifierPowerToken == address(0)) revert Errors.ZeroAddress();
        if (cfg.valuableActionSBT == address(0)) revert Errors.ZeroAddress();
        if (cfg.revenueRouter == address(0)) revert Errors.ZeroAddress();
        if (cfg.treasuryAdapter == address(0)) revert Errors.ZeroAddress();
        if (cfg.storeCatalog == address(0)) revert Errors.ZeroAddress();
        if (cfg.treasuryVault == address(0)) revert Errors.ZeroAddress();
        if (cfg.tokenCapBps > 10_000) revert Errors.InvalidInput("Invalid token cap bps");
        _requireManagedBy(manager, cfg.valuableActionRegistry);
        _requireManagedBy(manager, cfg.verifierPowerToken);
        _requireManagedBy(manager, cfg.revenueRouter);
        _requireManagedBy(manager, cfg.treasuryAdapter);
        _requireManagedBy(manager, cfg.storeCatalog);

        IValuableActionRegistryBootstrap registry = IValuableActionRegistryBootstrap(cfg.valuableActionRegistry);
        if (registry.valuableActionSBT() != cfg.valuableActionSBT) {
            registry.setValuableActionSBT(cfg.valuableActionSBT);
        }

        IVerifierPowerTokenBootstrap vpt = IVerifierPowerTokenBootstrap(cfg.verifierPowerToken);
        if (!vpt.communityInitialized()) {
            vpt.initializeCommunity(cfg.verifierMetadataURI);
        }

        IRevenueRouterBootstrap router = IRevenueRouterBootstrap(cfg.revenueRouter);
        if (router.communityTreasuries() != cfg.treasuryVault) {
            router.setCommunityTreasury(cfg.treasuryVault);
        }

        ITreasuryAdapterBootstrap adapter = ITreasuryAdapterBootstrap(cfg.treasuryAdapter);
        for (uint256 i = 0; i < cfg.supportedTokens.length; i++) {
            address token = cfg.supportedTokens[i];
            if (token == address(0)) revert Errors.ZeroAddress();

            if (!router.supportedTokens(token)) {
                router.setSupportedToken(token, true);
            }

            if (!adapter.tokenAllowed(token)) {
                adapter.setTokenAllowed(token, true);
            }

            if (adapter.capBps(token) != cfg.tokenCapBps) {
                adapter.setCapBps(token, cfg.tokenCapBps);
            }
        }

        IStoreCatalogBootstrap catalog = IStoreCatalogBootstrap(cfg.storeCatalog);
        if (!catalog.communityActive()) {
            catalog.setCommunityActive(true);
        }
    }
}
