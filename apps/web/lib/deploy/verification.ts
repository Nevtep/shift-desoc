import { unreadHistory } from "./role-history";
import { describeProblems, splitUnread } from "./steady-client";
import type {
  AuthorityMode,
  VerificationCheckResult,
  VerificationCheckKey,
  VerificationSnapshot
} from "./types";

const CHECK_LABELS: Record<VerificationCheckKey, string> = {
  TREASURY_SAFE_CONFIG: "Treasury Safe owners, threshold, singleton and guards match the deployment",
  TREASURY_GUARD_INSTALLED: "Treasury Safe has the policy guard installed (module guard and transaction guard)",
  TREASURY_CONSUMERS_SAFE: "Registry and RevenueRouter treasuries are the Safe",
  TREASURY_GUARD_TIMELOCK: "Treasury guard is bound to the community timelock",
  TREASURY_GUARD_HELPER_PINNED: "Treasury guard pins the audited handoff helper",
  TREASURY_GUARDIANS: "Treasury guardians hold the guardian role",
  TREASURY_ADAPTER_GUARD: "TreasuryAdapter points at the installed guard",
  REGISTRY_ADMIN_TIMELOCK: "CommunityRegistry admin is exactly the timelock",
  ROLE_VA_ISSUER_ENGAGEMENTS: "Engagements has VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  MODULE_WIRING_VALUABLE_ACTION_REGISTRY: "CommunityRegistry valuableActionRegistry module wiring",
  VPT_COMMUNITY_INITIALIZED: "VerifierPowerToken community initialized",
  ROLE_RR_POSITION_MANAGER: "PositionManager has REVENUE_ROUTER_POSITION_MANAGER_ROLE",
  ROLE_VERIFIER_MANAGER_CALLER_ENGAGEMENTS: "Engagements has VERIFIER_MANAGER_CALLER_ROLE",
  ROLE_RR_DISTRIBUTOR: "Marketplace has REVENUE_ROUTER_DISTRIBUTOR_ROLE",
  ROLE_COMMERCE_DISPUTES_CALLER: "CommerceDisputes holds the order hold and resolve roles",
  ROLE_STORE_CHECKOUT_CALLER: "Marketplace has STORE_CHECKOUT_CALLER_ROLE",
  ROLE_POSITION_SANCTIONS: "PositionSanctions has REVENUE_ROUTER_SANCTIONS_ROLE",
  COMMERCE_HOUSING_STOCK_PROVIDER: "HousingManager is a stock provider of the store catalog",
  ROLE_COHORT_REVENUE_ROUTER: "RevenueRouter has COHORT_REVENUE_ROUTER_ROLE",
  ROLE_HOUSING_MARKETPLACE_CALLER: "Marketplace has HOUSING_MARKETPLACE_CALLER_ROLE",
  ROLE_COHORT_INVESTMENT_RECORDER: "InvestmentCohortManager has COHORT_INVESTMENT_RECORDER_ROLE",
  ROLE_VA_ISSUER_POSITION_MANAGER: "PositionManager has VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  ROLE_VA_ISSUER_INVESTMENT_COHORT_MANAGER:
    "InvestmentCohortManager has VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  ROLE_VA_ISSUER_CREDENTIAL_MANAGER: "CredentialManager has VALUABLE_ACTION_REGISTRY_ISSUER_ROLE",
  ROLE_MEMBERSHIP_MINTER_ENGAGEMENTS: "Engagements has MEMBERSHIP_TOKEN_MINTER_ROLE",
  ROLE_VA_SBT_MANAGER_REGISTRY: "ValuableActionRegistry has VALUABLE_ACTION_SBT_MANAGER_ROLE",
  MARKETPLACE_COMMUNITY_ACTIVE: "Store catalog is open for the community",
  REVENUE_ROUTER_TREASURY_SET: "RevenueRouter treasury is configured",
  MARKETPLACE_PAYMENT_TOKEN_SET: "Marketplace payment token is USDC",
  REVENUE_ROUTER_PAYMENT_TOKEN_SUPPORTED: "RevenueRouter accepts USDC (purchases can be routed)",
  REVENUE_ROUTER_TREASURY_COLLECTION: "TreasuryAdapter lets the treasury collect its sales revenue",
  COMMERCE_DISPUTE_RECEIVER_SET: "CommerceDisputes receiver is the Marketplace",
  COMMERCE_ARBITRATOR_SET: "CommerceDisputes arbitrator is the configured one",
  INVESTOR_REGISTRY_ROUTER: "CohortRegistry revenue router is the community RevenueRouter",
  INVESTOR_REGISTRY_COHORT_MANAGER: "CohortRegistry cohort manager is the InvestmentCohortManager",
  INVESTOR_REGISTRY_APPROVAL: "CohortRegistry investor approval is the deployed InvestorApproval",
  INVESTOR_MARKETPLACE_APPROVAL: "Marketplace investor approval is the deployed InvestorApproval",
  INVESTOR_MARKETPLACE_ROUTER: "Marketplace revenue router is the community RevenueRouter",
  ROLE_INVESTOR_APPROVAL_OBJECTION: "Marketplace has INVESTOR_APPROVAL_OBJECTION_ROLE",
  INVESTMENT_ARBITRATOR_SET: "InvestmentCohortManager arbitrator is the configured one",
  MODULES_COMMUNITY_ID: "Every module was built for this community and its registry",
  WORK_OFFERS_REGISTERED: "WorkOffers is registered as a community extension module",
  WORK_OFFERS_TREASURY_CALL: "TreasuryAdapter lets the treasury publish work offers",
  WORK_OFFERS_ARBITRATOR_SET: "WorkOffers arbitrator is the configured one",
  JURY_PROVIDER_SET: "Engagements draws its juries with the community's JuryRandomness",
  JURY_VRF_NETWORK: "JuryRandomness uses the Chainlink VRF settings of this network",
  JURY_ROLES: "Only Engagements asks for and draws juries, and only JuryRandomness assigns them",
  ADMIN_APPROVER_ROLE: "Admin wallet holds the credential approver role (16)",
  AUTHORITY_DEPLOYER_ADMIN: "Deployer wallet ADMIN_ROLE",
  AUTHORITY_TIMELOCK_ADMIN: "Timelock ADMIN_ROLE",
  AUTHORITY_BOOTSTRAP_ADMIN: "Bootstrap coordinator ADMIN_ROLE",
  AUTHORITY_DEPLOYER_MINTER: "Deployer wallet does not hold MEMBERSHIP_TOKEN_MINTER_ROLE",
  ACCESS_SELECTOR_BINDINGS: "Every restricted function, role holder, role admin and open module matches the access matrix",
  AUTHORITY_OTHER_HOLDERS: "No other wallet holds ADMIN_ROLE or the admin, proposer or canceller role of the Timelock",
  CHAIN_READS: "The network node answered every read",
  AUTHORITY_DEPLOYER_APPROVER: "Deployer wallet does not hold the credential approver role (16)",
  TIMELOCK_GOVERNOR_PROPOSER: "Governor holds Timelock PROPOSER_ROLE",
  TIMELOCK_GOVERNOR_EXECUTOR: "Governor holds Timelock EXECUTOR_ROLE",
  TIMELOCK_GOVERNOR_CANCELLER: "Governor holds Timelock CANCELLER_ROLE",
  TIMELOCK_DEPLOYER_ADMIN: "Deployer does not hold Timelock DEFAULT_ADMIN_ROLE",
  TIMELOCK_DEPLOYER_ROLES: "Deployer cannot propose, execute or cancel in the Timelock",
  MEMBER_CREDENTIAL_TYPE_DEFINED: "CredentialManager has the community-member credential type",
  MEMBER_DEPLOYER_IS_MEMBER: "Deployer wallet holds the community-member SBT",
  FOUNDER_VOTING_POWER: "MembershipToken has minted governance power (total supply > 0)"
};

function timelockRoleCheck(
  key: "TIMELOCK_GOVERNOR_PROPOSER" | "TIMELOCK_GOVERNOR_EXECUTOR" | "TIMELOCK_GOVERNOR_CANCELLER" | "TIMELOCK_DEPLOYER_ADMIN",
  holds: boolean | undefined,
  shouldHold: boolean
): VerificationCheckResult {
  const polarity = shouldHold ? "positive" : "negative";
  const label = CHECK_LABELS[key];
  if (holds === undefined) {
    return { key, label, polarity, passed: false, failureReason: `${label}: role could not be read` };
  }
  const passed = holds === shouldHold;
  return {
    key,
    label,
    polarity,
    passed,
    failureReason: passed ? undefined : shouldHold ? `${label}: role is missing` : `${label}: role is still held`
  };
}

/** SHI-348: read together with the Governor's roles. In governance mode those must be there, so unread roles already fail. */
function deployerTimelockRolesCheck(held: readonly string[]): VerificationCheckResult {
  const key = "TIMELOCK_DEPLOYER_ROLES" as const;
  const label = CHECK_LABELS[key];
  const passed = held.length === 0;
  return { key, label, polarity: "negative", passed, failureReason: passed ? undefined : `${label}: it still holds ${held.join(", ")}` };
}

function authorityCheck(
  key: "AUTHORITY_DEPLOYER_ADMIN" | "AUTHORITY_TIMELOCK_ADMIN" | "AUTHORITY_BOOTSTRAP_ADMIN",
  holder: string,
  holds: boolean | undefined,
  shouldHold: boolean
): VerificationCheckResult {
  const polarity = shouldHold ? "positive" : "negative";
  const label = `${holder} ${shouldHold ? "holds" : "does not hold"} ADMIN_ROLE`;
  if (holds === undefined) {
    return { key, label, polarity, passed: false, failureReason: `${holder} ADMIN_ROLE could not be read` };
  }
  const passed = holds === shouldHold;
  return {
    key,
    label,
    polarity,
    passed,
    failureReason: passed ? undefined : `${holder} ${holds ? "still holds" : "is missing"} ADMIN_ROLE`
  };
}

/** hasRole excludes a pending (delayed) grant, which can still activate later: any grant of the former admin fails. */
function pendingAdminGrantCheck(check: VerificationCheckResult, hasGrant: boolean | undefined): VerificationCheckResult {
  if (!check.passed || !hasGrant) return check;
  return { ...check, passed: false, failureReason: "Deployer still has a pending ADMIN_ROLE grant that can activate later" };
}

/** A timelock ADMIN grant with an execution delay cannot take over authority: fail the check. */
function delayedAdminCheck(check: VerificationCheckResult, delay: number | undefined): VerificationCheckResult {
  if (!check.passed || !delay || delay <= 0) return check;
  return { ...check, passed: false, failureReason: `Timelock ADMIN_ROLE has a non-zero execution delay (${delay}s)` };
}

/** SHI-231: a governance-managed community with no minted MembershipToken has nobody able to vote. */
function founderPowerCheck(supply: bigint | undefined): VerificationCheckResult {
  const key = "FOUNDER_VOTING_POWER" as const;
  const label = CHECK_LABELS[key];
  if (supply === undefined) {
    return { key, label, passed: false, failureReason: "MembershipToken total supply could not be read" };
  }
  const passed = supply > 0n;
  return {
    key,
    label,
    passed,
    failureReason: passed ? undefined : "MembershipToken total supply is zero: nobody can vote or create proposals"
  };
}

const historyWarning = (gap: string) => `Only the known accounts were checked: ${unreadHistory(gap)}`;

/**
 * SHI-348: after the handoff nobody else may act for the timelock, so it must hold before it too. While admin-managed
 * the admin may have granted it on purpose, so it is only a warning. A history that could not be read is a warning too,
 * except before the handoff, which cannot be undone.
 */
function otherHoldersCheck(snapshot: VerificationSnapshot, strict: boolean, beforeHandoff: boolean): VerificationCheckResult[] {
  const other = snapshot.otherAuthority;
  if (!other) return [];
  const key = "AUTHORITY_OTHER_HOLDERS" as const;
  const { wrong, unread } = splitUnread(other.problems);
  const blind = beforeHandoff && other.historyGap !== undefined;
  const passed = !blind && unread.length === 0 && (!strict || wrong.length === 0);
  const warnings = [
    ...(other.historyGap === undefined ? [] : [historyWarning(other.historyGap)]),
    ...(wrong.length > 0 ? [`The governance handoff refuses until this is revoked: ${wrong.join("; ")}`] : [])
  ];
  const afterHandoff = snapshot.authority?.timelock ? ". Now it takes a governance proposal, or that wallet gives the role up with renounceRole" : "";
  return [
    {
      key,
      label: CHECK_LABELS[key],
      polarity: "negative",
      passed,
      failureReason: passed
        ? undefined
        : [
            ...(other.problems.length > 0 ? [`${describeProblems(CHECK_LABELS[key], other.problems)}${wrong.length > 0 ? afterHandoff : ""}`] : []),
            ...(blind ? [`Nothing irreversible can go on: ${unreadHistory(other.historyGap!)}`] : [])
          ].join(". "),
      ...(passed && warnings.length > 0 ? { warning: warnings.join(". ") } : {})
    }
  ];
}

function evaluateAuthorityChecks(
  snapshot: VerificationSnapshot,
  mode: AuthorityMode,
  beforeHandoff: boolean
): VerificationCheckResult[] {
  const authority = snapshot.authority;
  const governance = mode === "governance_managed";
  // No coordinator configured means nothing to hold ADMIN: the negative check holds trivially.
  const coordinator = authority ? (authority.bootstrapCoordinator ?? false) : undefined;
  return [
    pendingAdminGrantCheck(
      authorityCheck("AUTHORITY_DEPLOYER_ADMIN", "Deployer", authority?.deployer, !governance),
      governance ? authority?.deployerAdminGrant : undefined
    ),
    delayedAdminCheck(
      authorityCheck("AUTHORITY_TIMELOCK_ADMIN", "Timelock", authority?.timelock, governance),
      governance ? authority?.timelockAdminDelay : undefined
    ),
    authorityCheck("AUTHORITY_BOOTSTRAP_ADMIN", "Bootstrap coordinator", coordinator, false),
    ...otherHoldersCheck(snapshot, governance || beforeHandoff, beforeHandoff),
    ...(authority?.timelockRoles?.deployerOtherRoles ? [deployerTimelockRolesCheck(authority.timelockRoles.deployerOtherRoles)] : []),
    // Governance-managed only: the Governor must be able to queue/execute/cancel, and no EOA keeps timelock admin.
    ...(governance
      ? [
          timelockRoleCheck("TIMELOCK_GOVERNOR_PROPOSER", authority?.timelockRoles?.governorProposer, true),
          timelockRoleCheck("TIMELOCK_GOVERNOR_EXECUTOR", authority?.timelockRoles?.governorExecutor, true),
          timelockRoleCheck("TIMELOCK_GOVERNOR_CANCELLER", authority?.timelockRoles?.governorCanceller, true),
          timelockRoleCheck("TIMELOCK_DEPLOYER_ADMIN", authority?.timelockRoles?.deployerTimelockAdmin, false),
          founderPowerCheck(snapshot.membershipTokenSupply),
          ...(authority?.deployerApprover === undefined
            ? []
            : [
                {
                  key: "AUTHORITY_DEPLOYER_APPROVER" as const,
                  label: CHECK_LABELS.AUTHORITY_DEPLOYER_APPROVER,
                  polarity: "negative" as const,
                  passed: !authority.deployerApprover,
                  failureReason: authority.deployerApprover ? "Deployer wallet still holds (or has a pending grant of) the credential approver role (16)" : undefined
                }
              ]),
          // Only when the reader probed it: a lingering founder-mint role must not survive the handoff.
          ...(authority?.deployerMinter === undefined
            ? []
            : [
                {
                  key: "AUTHORITY_DEPLOYER_MINTER" as const,
                  label: CHECK_LABELS.AUTHORITY_DEPLOYER_MINTER,
                  polarity: "negative" as const,
                  passed: !authority.deployerMinter,
                  failureReason: authority.deployerMinter ? "Deployer wallet still holds MEMBERSHIP_TOKEN_MINTER_ROLE" : undefined
                }
              ])
        ]
      : [])
  ];
}

export function evaluateVerificationSnapshot(
  snapshot: VerificationSnapshot,
  authorityMode?: AuthorityMode,
  /** The result decides if a governance handoff may start. */
  options: { beforeHandoff?: boolean } = {}
): VerificationCheckResult[] {
  // Mirror the check set and semantics defined in verify-community-deployment.ts.
  const baseChecks: VerificationCheckResult[] = [
    {
      key: "MODULE_WIRING_VALUABLE_ACTION_REGISTRY",
      label: CHECK_LABELS.MODULE_WIRING_VALUABLE_ACTION_REGISTRY,
      passed: snapshot.modules.valuableActionRegistryMatches,
      failureReason: snapshot.modules.valuableActionRegistryMatches
        ? undefined
        : "CommunityRegistry module wiring mismatch for ValuableActionRegistry"
    },
    {
      key: "VPT_COMMUNITY_INITIALIZED",
      label: CHECK_LABELS.VPT_COMMUNITY_INITIALIZED,
      passed: snapshot.vptInitialized,
      failureReason: snapshot.vptInitialized ? undefined : "VerifierPowerToken community is not initialized"
    },
    {
      key: "ROLE_RR_POSITION_MANAGER",
      label: CHECK_LABELS.ROLE_RR_POSITION_MANAGER,
      passed: snapshot.roles.rrPositionManager,
      failureReason: snapshot.roles.rrPositionManager
        ? undefined
        : "PositionManager missing REVENUE_ROUTER_POSITION_MANAGER_ROLE"
    },
    {
      key: "ROLE_VERIFIER_MANAGER_CALLER_ENGAGEMENTS",
      label: CHECK_LABELS.ROLE_VERIFIER_MANAGER_CALLER_ENGAGEMENTS,
      passed: snapshot.roles.verifierManagerCallerEngagements,
      failureReason: snapshot.roles.verifierManagerCallerEngagements
        ? undefined
        : "Engagements missing VERIFIER_MANAGER_CALLER_ROLE"
    },
    {
      key: "ROLE_RR_DISTRIBUTOR",
      label: CHECK_LABELS.ROLE_RR_DISTRIBUTOR,
      passed: snapshot.roles.rrDistributor,
      failureReason: snapshot.roles.rrDistributor
        ? undefined
        : "Marketplace missing REVENUE_ROUTER_DISTRIBUTOR_ROLE"
    },
    {
      key: "ROLE_COMMERCE_DISPUTES_CALLER",
      label: CHECK_LABELS.ROLE_COMMERCE_DISPUTES_CALLER,
      passed: snapshot.roles.commerceDisputesCaller,
      failureReason: snapshot.roles.commerceDisputesCaller
        ? undefined
        : "CommerceDisputes missing COMMERCE_DISPUTES_HOLDER_ROLE or COMMERCE_DISPUTES_RESOLVER_ROLE"
    },
    {
      key: "ROLE_COHORT_REVENUE_ROUTER",
      label: CHECK_LABELS.ROLE_COHORT_REVENUE_ROUTER,
      passed: snapshot.roles.cohortRevenueRouter,
      failureReason: snapshot.roles.cohortRevenueRouter
        ? undefined
        : "RevenueRouter missing COHORT_REVENUE_ROUTER_ROLE"
    },
    {
      key: "ROLE_HOUSING_MARKETPLACE_CALLER",
      label: CHECK_LABELS.ROLE_HOUSING_MARKETPLACE_CALLER,
      passed: snapshot.roles.housingMarketplaceCaller,
      failureReason: snapshot.roles.housingMarketplaceCaller
        ? undefined
        : "Marketplace missing HOUSING_MARKETPLACE_CALLER_ROLE"
    },
    {
      key: "ROLE_COHORT_INVESTMENT_RECORDER",
      label: CHECK_LABELS.ROLE_COHORT_INVESTMENT_RECORDER,
      passed: snapshot.roles.cohortInvestmentRecorder,
      failureReason: snapshot.roles.cohortInvestmentRecorder
        ? undefined
        : "InvestmentCohortManager missing COHORT_INVESTMENT_RECORDER_ROLE"
    },
    {
      key: "ROLE_VA_ISSUER_POSITION_MANAGER",
      label: CHECK_LABELS.ROLE_VA_ISSUER_POSITION_MANAGER,
      passed: snapshot.roles.vaIssuerPositionManager,
      failureReason: snapshot.roles.vaIssuerPositionManager
        ? undefined
        : "PositionManager missing VALUABLE_ACTION_REGISTRY_ISSUER_ROLE"
    },
    {
      key: "ROLE_VA_ISSUER_INVESTMENT_COHORT_MANAGER",
      label: CHECK_LABELS.ROLE_VA_ISSUER_INVESTMENT_COHORT_MANAGER,
      passed: snapshot.roles.vaIssuerInvestmentCohortManager,
      failureReason: snapshot.roles.vaIssuerInvestmentCohortManager
        ? undefined
        : "InvestmentCohortManager missing VALUABLE_ACTION_REGISTRY_ISSUER_ROLE"
    },
    {
      key: "ROLE_VA_ISSUER_CREDENTIAL_MANAGER",
      label: CHECK_LABELS.ROLE_VA_ISSUER_CREDENTIAL_MANAGER,
      passed: snapshot.roles.vaIssuerCredentialManager,
      failureReason: snapshot.roles.vaIssuerCredentialManager
        ? undefined
        : "CredentialManager missing VALUABLE_ACTION_REGISTRY_ISSUER_ROLE"
    },
    {
      key: "ROLE_MEMBERSHIP_MINTER_ENGAGEMENTS",
      label: CHECK_LABELS.ROLE_MEMBERSHIP_MINTER_ENGAGEMENTS,
      passed: snapshot.roles.membershipMinterEngagements,
      failureReason: snapshot.roles.membershipMinterEngagements
        ? undefined
        : "Engagements missing MEMBERSHIP_TOKEN_MINTER_ROLE"
    },
    {
      key: "ROLE_VA_SBT_MANAGER_REGISTRY",
      label: CHECK_LABELS.ROLE_VA_SBT_MANAGER_REGISTRY,
      passed: snapshot.roles.vaSbtManagerRegistry,
      failureReason: snapshot.roles.vaSbtManagerRegistry
        ? undefined
        : "ValuableActionRegistry missing VALUABLE_ACTION_SBT_MANAGER_ROLE"
    },
    {
      key: "MARKETPLACE_COMMUNITY_ACTIVE",
      label: CHECK_LABELS.MARKETPLACE_COMMUNITY_ACTIVE,
      passed: snapshot.marketplaceActive,
      failureReason: snapshot.marketplaceActive ? undefined : "Store catalog not activated for community"
    },
    {
      key: "REVENUE_ROUTER_TREASURY_SET",
      label: CHECK_LABELS.REVENUE_ROUTER_TREASURY_SET,
      passed: snapshot.revenueTreasurySet,
      failureReason: snapshot.revenueTreasurySet ? undefined : "RevenueRouter treasury is not set"
    }
  ];
  if (snapshot.communityBinding) {
    const { ok, reason } = snapshot.communityBinding;
    baseChecks.push({
      key: "MODULES_COMMUNITY_ID",
      label: CHECK_LABELS.MODULES_COMMUNITY_ID,
      passed: ok,
      failureReason: ok ? undefined : `Modules that do not serve community ${snapshot.communityId}: ${reason ?? "unreadable"}`
    });
  }
  const checks = snapshot.membership
    ? [
        ...baseChecks,
        {
          key: "MEMBER_CREDENTIAL_TYPE_DEFINED" as const,
          label: CHECK_LABELS.MEMBER_CREDENTIAL_TYPE_DEFINED,
          passed: snapshot.membership.typeDefined,
          failureReason: snapshot.membership.typeDefined
            ? undefined
            : "CredentialManager is missing the community-member credential type"
        },
        {
          key: "MEMBER_DEPLOYER_IS_MEMBER" as const,
          label: CHECK_LABELS.MEMBER_DEPLOYER_IS_MEMBER,
          passed: snapshot.membership.deployerIsMember,
          failureReason: snapshot.membership.deployerIsMember
            ? undefined
            : "Deployer wallet is not a community member (no community-member SBT)"
        }
      ]
    : baseChecks;
  const commerce = snapshot.commerce;
  const commerceFacts: ReadonlyArray<readonly [VerificationCheckKey, boolean | undefined]> = [
    ...(commerce
      ? ([
          ["MARKETPLACE_PAYMENT_TOKEN_SET", commerce.paymentTokenSet],
          ["REVENUE_ROUTER_PAYMENT_TOKEN_SUPPORTED", commerce.paymentTokenRoutable],
          ["REVENUE_ROUTER_TREASURY_COLLECTION", commerce.treasuryCanCollect],
          ["COMMERCE_HOUSING_STOCK_PROVIDER", commerce.housingStockProvider],
          ["COMMERCE_DISPUTE_RECEIVER_SET", commerce.disputeReceiverSet],
          ["COMMERCE_ARBITRATOR_SET", commerce.arbitratorSet]
        ] as const)
      : []),
    ["ROLE_STORE_CHECKOUT_CALLER", snapshot.roles.storeCheckoutCaller],
    ["ROLE_POSITION_SANCTIONS", snapshot.roles.positionSanctionsRole],
    ...(snapshot.investors
      ? ([
          ["INVESTOR_REGISTRY_ROUTER", snapshot.investors.registryRouter],
          ["INVESTOR_REGISTRY_COHORT_MANAGER", snapshot.investors.registryCohortManager],
          ["INVESTOR_REGISTRY_APPROVAL", snapshot.investors.registryApproval],
          ["INVESTOR_MARKETPLACE_APPROVAL", snapshot.investors.marketplaceApproval],
          ["INVESTOR_MARKETPLACE_ROUTER", snapshot.investors.marketplaceRouter],
          ["ROLE_INVESTOR_APPROVAL_OBJECTION", snapshot.investors.objectionRole],
          ["INVESTMENT_ARBITRATOR_SET", snapshot.investors.arbitratorSet]
        ] as const)
      : []),
    ...(snapshot.workOffers
      ? ([
          ["WORK_OFFERS_REGISTERED", snapshot.workOffers.registered],
          ["WORK_OFFERS_TREASURY_CALL", snapshot.workOffers.treasuryCallAllowed],
          ["WORK_OFFERS_ARBITRATOR_SET", snapshot.workOffers.arbitratorSet]
        ] as const)
      : [])
  ];
  const commerceChecks: VerificationCheckResult[] = commerceFacts.flatMap(([key, passed]) =>
    passed === undefined
      ? []
      : [{ key, label: CHECK_LABELS[key], passed, failureReason: passed ? undefined : `${CHECK_LABELS[key]}: not wired` }]
  );
  const jury = snapshot.juryRandomness;
  const juryChecks: VerificationCheckResult[] = jury
    ? ([
        ["JURY_PROVIDER_SET", jury.provider],
        ["JURY_VRF_NETWORK", jury.network],
        ["JURY_ROLES", jury.roles]
      ] as const).map(([key, problems]) => {
        // The check of the other holders says it when there is one
        const gap = key === "JURY_ROLES" && !(authorityMode && snapshot.otherAuthority) ? jury.historyGap : undefined;
        const blind = gap !== undefined && options.beforeHandoff === true;
        const passed = problems.length === 0 && !blind;
        return {
          key,
          label: CHECK_LABELS[key],
          passed,
          failureReason: passed
            ? undefined
            : [...(problems.length > 0 ? [describeProblems(CHECK_LABELS[key], problems)] : []), ...(blind ? [unreadHistory(gap)] : [])].join(". "),
          ...(passed && gap !== undefined ? { warning: historyWarning(gap) } : {})
        };
      })
    : [];
  const access = snapshot.accessWiring;
  const accessChecks: VerificationCheckResult[] = access
    ? [
        {
          key: "ACCESS_SELECTOR_BINDINGS",
          label: CHECK_LABELS.ACCESS_SELECTOR_BINDINGS,
          passed: access.length === 0,
          failureReason: access.length === 0 ? undefined : describeProblems(CHECK_LABELS.ACCESS_SELECTOR_BINDINGS, access)
        }
      ]
    : [];
  const unreadable = new Set(snapshot.unreadable ?? []);
  const roleExtras: VerificationCheckResult[] =
    snapshot.roles.vaIssuerEngagements === undefined
      ? unreadable.has("vaIssuerEngagements")
        ? [
            {
              key: "ROLE_VA_ISSUER_ENGAGEMENTS",
              label: CHECK_LABELS.ROLE_VA_ISSUER_ENGAGEMENTS,
              passed: false,
              failureReason: "The Engagements issuer role could not be read from the chain"
            }
          ]
        : []
      : [
          {
            key: "ROLE_VA_ISSUER_ENGAGEMENTS",
            label: CHECK_LABELS.ROLE_VA_ISSUER_ENGAGEMENTS,
            passed: snapshot.roles.vaIssuerEngagements,
            failureReason: snapshot.roles.vaIssuerEngagements ? undefined : "Engagements missing VALUABLE_ACTION_REGISTRY_ISSUER_ROLE"
          }
        ];
  const treasury = snapshot.treasury;
  const treasuryKeys = [
    "TREASURY_SAFE_CONFIG",
    "TREASURY_GUARD_INSTALLED",
    "TREASURY_ADAPTER_GUARD",
    "TREASURY_CONSUMERS_SAFE",
    "TREASURY_GUARD_TIMELOCK",
    "TREASURY_GUARD_HELPER_PINNED",
    "TREASURY_GUARDIANS"
  ] as const;
  const treasuryChecks: VerificationCheckResult[] = treasury
    ? [
        {
          key: "TREASURY_SAFE_CONFIG",
          label: CHECK_LABELS.TREASURY_SAFE_CONFIG,
          passed: treasury.safeConfig.ok,
          failureReason: treasury.safeConfig.ok ? undefined : `Treasury Safe check failed: ${treasury.safeConfig.reason ?? "unreadable"}`
        },
        {
          key: "TREASURY_GUARD_INSTALLED",
          label: CHECK_LABELS.TREASURY_GUARD_INSTALLED,
          passed: treasury.guardInstalled,
          failureReason: treasury.guardInstalled ? undefined : "The treasury Safe does not have the policy guard installed"
        },
        {
          key: "TREASURY_ADAPTER_GUARD",
          label: CHECK_LABELS.TREASURY_ADAPTER_GUARD,
          passed: treasury.adapterGuardSet,
          failureReason: treasury.adapterGuardSet ? undefined : "TreasuryAdapter guard is not the installed guard"
        },
        (() => {
          const c = treasury.consumersAreSafe;
          const wrong = [
            c.registryVault ? null : "CommunityRegistry treasuryVault",
            c.revenueRouter ? null : "RevenueRouter"
          ].filter((name): name is string => name !== null);
          return {
            key: "TREASURY_CONSUMERS_SAFE" as const,
            label: CHECK_LABELS.TREASURY_CONSUMERS_SAFE,
            passed: wrong.length === 0,
            failureReason: wrong.length === 0 ? undefined : `Not pointing at the treasury Safe: ${wrong.join(", ")}`
          };
        })(),
        {
          key: "TREASURY_GUARD_TIMELOCK",
          label: CHECK_LABELS.TREASURY_GUARD_TIMELOCK,
          passed: treasury.guardBoundToTimelock,
          failureReason: treasury.guardBoundToTimelock ? undefined : "The treasury guard is not bound to the community timelock"
        },
        {
          key: "TREASURY_GUARD_HELPER_PINNED",
          label: CHECK_LABELS.TREASURY_GUARD_HELPER_PINNED,
          passed: treasury.guardPinsHelper,
          failureReason: treasury.guardPinsHelper ? undefined : "The treasury guard pins a different handoff helper than the audited artifact"
        },
        {
          key: "TREASURY_GUARDIANS",
          label: CHECK_LABELS.TREASURY_GUARDIANS,
          passed: !treasury.noGuardians && treasury.missingGuardians.length === 0,
          failureReason: treasury.noGuardians
            ? "No treasury guardian is configured: list at least one founder wallet, or grant the role by proposal"
            : treasury.missingGuardians.length === 0
              ? undefined
              : `Missing TREASURY_GUARDIAN_ROLE: ${treasury.missingGuardians.join(", ")}`
        }
      ]
    : snapshot.treasuryExpected
      ? treasuryKeys.map((key) => ({
          key,
          label: CHECK_LABELS[key],
          passed: false,
          failureReason: unreadable.has("treasury")
            ? "The treasury Safe facts could not be read from the chain"
            : "No treasury Safe was recorded for this run (a Safe is required unless the EOA treasury was explicitly chosen)"
        }))
      : [];
  const registryAdmin = snapshot.registryAdmin;
  const registryChecks: VerificationCheckResult[] =
    authorityMode !== "governance_managed"
      ? []
      : registryAdmin
        ? [
            {
              key: "REGISTRY_ADMIN_TIMELOCK",
              label: CHECK_LABELS.REGISTRY_ADMIN_TIMELOCK,
              passed: registryAdmin.timelockIsAdmin && !registryAdmin.deployerIsAdmin && registryAdmin.adminCount === 1,
              failureReason:
                registryAdmin.timelockIsAdmin && !registryAdmin.deployerIsAdmin && registryAdmin.adminCount === 1
                  ? undefined
                  : "CommunityRegistry admins must be exactly the timelock (the deployer is still an admin, or the admin count is not 1)"
            }
          ]
        : [
            {
              key: "REGISTRY_ADMIN_TIMELOCK",
              label: CHECK_LABELS.REGISTRY_ADMIN_TIMELOCK,
              passed: false,
              failureReason: "The CommunityRegistry admin set could not be read, so the handoff is not verified"
            }
          ];
  // Required in admin-managed: a snapshot without the fact fails, it never skips the check.
  const approver = snapshot.adminApprover;
  const approverChecks: VerificationCheckResult[] =
    authorityMode !== "admin_managed"
      ? []
      : [
          {
            key: "ADMIN_APPROVER_ROLE",
            label: CHECK_LABELS.ADMIN_APPROVER_ROLE,
            passed: approver?.held === true,
            failureReason: approver?.held
              ? undefined
              : approver
                ? `The admin wallet is missing role 16. From that wallet run: cast send ${approver.accessManager} "grantRole(uint64,address,uint32)" 16 ${approver.account} 0`
                : "Role 16 of the admin wallet was not read from the chain"
          }
        ];
  const unanswered = snapshot.unansweredReads ?? 0;
  const readChecks: VerificationCheckResult[] =
    unanswered === 0
      ? []
      : [
          {
            key: "CHAIN_READS",
            label: CHECK_LABELS.CHAIN_READS,
            passed: false,
            failureReason: `The network node did not answer ${unanswered} reads, so other checks may fail without a wrong setting. Try again in a minute`
          }
        ];
  const all = [...readChecks, ...checks, ...commerceChecks, ...juryChecks, ...accessChecks, ...approverChecks, ...roleExtras, ...treasuryChecks, ...registryChecks];
  return authorityMode ? [...all, ...evaluateAuthorityChecks(snapshot, authorityMode, options.beforeHandoff ?? false)] : all;
}

export function allVerificationChecksPassed(results: VerificationCheckResult[]): boolean {
  return results.length > 0 && results.every((result) => result.passed);
}
