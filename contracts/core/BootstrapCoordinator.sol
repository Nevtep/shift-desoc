// SPDX-License-Identifier: MIT
pragma solidity ^0.8.24;

import {Errors} from "contracts/libs/Errors.sol";
import {Types} from "contracts/libs/Types.sol";

interface IAccessManagerBootstrap {
    function ADMIN_ROLE() external view returns (uint64);

    function hasRole(uint64 roleId, address account) external view returns (bool isMember, uint32 executionDelay);

    function setTargetFunctionRole(address target, bytes4[] calldata selectors, uint64 roleId) external;

    function grantRole(uint64 roleId, address account, uint32 executionDelay) external;

    function revokeRole(uint64 roleId, address account) external;

    function getTargetFunctionRole(address target, bytes4 selector) external view returns (uint64);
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


    function founderWhitelist(address founder) external view returns (bool);

    function setValuableActionSBT(address sbt) external;


    function addFounder(address founder) external;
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
}

interface IStoreCatalogBootstrap {
    function communityActive() external view returns (bool);

    function setCommunityActive(bool active) external;
}

/// @title BootstrapCoordinator
/// @notice Batches AccessManager selector-role assignments and role grants in a single call.
/// @dev Caller must currently hold ADMIN_ROLE on the AccessManager, and this coordinator
///      must also hold ADMIN_ROLE to execute the writes.
contract BootstrapCoordinator {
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
        address founder;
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
        if (cfg.founder == address(0)) revert Errors.ZeroAddress();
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

        if (!registry.founderWhitelist(cfg.founder)) {
            registry.addFounder(cfg.founder);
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
