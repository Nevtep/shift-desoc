import type { CommunityDeploymentConfig } from "./config";

export type StepKey =
  | "PRECHECKS"
  | "PROVISION_TREASURY_SAFE"
  | "DEPLOY_STACK"
  | "CONFIGURE_ACCESS_PERMISSIONS"
  | "FINALIZE_AUTHORITY_MODE"
  | "VERIFY_DEPLOYMENT";

export type AuthorityMode = "admin_managed" | "governance_managed";

export const AUTHORITY_MODES: readonly AuthorityMode[] = ["admin_managed", "governance_managed"];

export type StepStatus = "pending" | "running" | "succeeded" | "failed" | "skipped";

export type WizardStatus = "idle" | "preflight-blocked" | "in-progress" | "failed" | "completed";

export type VerificationCheckKey =
  | "TREASURY_SAFE_CONFIG"
  | "TREASURY_GUARD_INSTALLED"
  | "TREASURY_ADAPTER_GUARD"
  | "TREASURY_CONSUMERS_SAFE"
  | "TREASURY_GUARD_TIMELOCK"
  | "TREASURY_GUARD_HELPER_PINNED"
  | "TREASURY_GUARDIANS"
  | "REGISTRY_ADMIN_TIMELOCK"
  | "ROLE_VA_ISSUER_ENGAGEMENTS"
  | "MEMBER_CREDENTIAL_TYPE_DEFINED"
  | "MEMBER_DEPLOYER_IS_MEMBER"
  | "MODULE_WIRING_VALUABLE_ACTION_REGISTRY"
  | "VPT_COMMUNITY_INITIALIZED"
  | "ROLE_RR_POSITION_MANAGER"
  | "ROLE_VERIFIER_MANAGER_CALLER_ENGAGEMENTS"
  | "ROLE_RR_DISTRIBUTOR"
  | "ROLE_COMMERCE_DISPUTES_CALLER"
  | "ROLE_COHORT_REVENUE_ROUTER"
  | "ROLE_HOUSING_MARKETPLACE_CALLER"
  | "ROLE_COHORT_INVESTMENT_RECORDER"
  | "ROLE_VA_ISSUER_POSITION_MANAGER"
  | "ROLE_VA_ISSUER_INVESTMENT_COHORT_MANAGER"
  | "ROLE_VA_ISSUER_CREDENTIAL_MANAGER"
  | "ROLE_MEMBERSHIP_MINTER_ENGAGEMENTS"
  | "ROLE_VA_SBT_MANAGER_REGISTRY"
  | "MARKETPLACE_COMMUNITY_ACTIVE"
  | "ROLE_STORE_CHECKOUT_CALLER"
  | "ROLE_POSITION_SANCTIONS"
  | "COMMERCE_HOUSING_STOCK_PROVIDER"
  | "MARKETPLACE_PAYMENT_TOKEN_SET"
  | "REVENUE_ROUTER_PAYMENT_TOKEN_SUPPORTED"
  | "REVENUE_ROUTER_TREASURY_COLLECTION"
  | "COMMERCE_DISPUTE_RECEIVER_SET"
  | "COMMERCE_ARBITRATOR_SET"
  | "INVESTOR_REGISTRY_ROUTER"
  | "INVESTOR_REGISTRY_COHORT_MANAGER"
  | "INVESTOR_REGISTRY_APPROVAL"
  | "INVESTOR_MARKETPLACE_APPROVAL"
  | "INVESTOR_MARKETPLACE_ROUTER"
  | "ROLE_INVESTOR_APPROVAL_OBJECTION"
  | "INVESTMENT_ARBITRATOR_SET"
  | "MODULES_COMMUNITY_ID"
  | "WORK_OFFERS_REGISTERED"
  | "WORK_OFFERS_TREASURY_CALL"
  | "WORK_OFFERS_ARBITRATOR_SET"
  | "JURY_PROVIDER_SET"
  | "JURY_VRF_NETWORK"
  | "JURY_ROLES"
  | "ADMIN_APPROVER_ROLE"
  | "REVENUE_ROUTER_TREASURY_SET"
  | "AUTHORITY_DEPLOYER_ADMIN"
  | "AUTHORITY_TIMELOCK_ADMIN"
  | "AUTHORITY_BOOTSTRAP_ADMIN"
  | "AUTHORITY_DEPLOYER_MINTER"
  | "ACCESS_SELECTOR_BINDINGS"
  | "AUTHORITY_OTHER_HOLDERS"
  | "CHAIN_READS"
  | "AUTHORITY_DEPLOYER_APPROVER"
  | "TIMELOCK_GOVERNOR_PROPOSER"
  | "TIMELOCK_GOVERNOR_EXECUTOR"
  | "TIMELOCK_GOVERNOR_CANCELLER"
  | "TIMELOCK_DEPLOYER_ADMIN"
  | "TIMELOCK_DEPLOYER_ROLES"
  | "FOUNDER_VOTING_POWER";

export type DeploymentRunAddresses = {
  communityRegistry: `0x${string}`;
  paramController: `0x${string}`;
  accessManager: `0x${string}`;
  membershipToken?: `0x${string}`;
  governor: `0x${string}`;
  timelock: `0x${string}`;
  countingMultiChoice?: `0x${string}`;
  requestHub: `0x${string}`;
  draftsManager: `0x${string}`;
  membershipInvites?: `0x${string}`;
  /** SHI-337: one-off work paid from escrow (absent in runs deployed before SHI-337). */
  workOffers?: `0x${string}`;
  /** SHI-348: the community's Chainlink VRF provider (absent in runs deployed before SHI-348). */
  juryRandomness?: `0x${string}`;
  engagements: `0x${string}`;
  positionManager?: `0x${string}`;
  credentialManager?: `0x${string}`;
  valuableActionRegistry: `0x${string}`;
  verifierPowerToken: `0x${string}`;
  verifierElection: `0x${string}`;
  verifierManager: `0x${string}`;
  valuableActionSBT: `0x${string}`;
  cohortRegistry?: `0x${string}`;
  investmentCohortManager?: `0x${string}`;
  /** SHI-333: investor approvals and currency objections (absent in runs deployed before SHI-333). */
  investorApproval?: `0x${string}`;
  treasuryAdapter: `0x${string}`;
  /** SHI-245: the treasury Safe, its TreasuryPolicyGuard and the SafeHandoffHelper (absent only in the EOA flow). */
  treasurySafe?: `0x${string}`;
  treasuryGuard?: `0x${string}`;
  safeHandoffHelper?: `0x${string}`;
  revenueRouter: `0x${string}`;
  commerceDisputes?: `0x${string}`;
  marketplace: `0x${string}`;
  housingManager?: `0x${string}`;
  projectFactory?: `0x${string}`;
  storeCatalog?: `0x${string}`;
  sbtPermissions?: `0x${string}`;
  positionSanctions?: `0x${string}`;
};

export type DeploymentStepState = {
  key: StepKey;
  name: string;
  purpose: string;
  status: StepStatus;
  expectedTxCount: number;
  confirmedTxCount: number;
  txHashes: `0x${string}`[];
  startedAt?: string;
  endedAt?: string;
  failureReason?: string;
  nextActionHint?: string;
};

export type DeploymentWizardSession = {
  sessionId: string;
  deployerAddress: `0x${string}`;
  chainId: number;
  communityId?: number;
  deploymentAddresses?: DeploymentRunAddresses;
  deploymentConfig?: CommunityDeploymentConfig;
  /** BootstrapCoordinator that received ADMIN for this run; finalization and verification use it, not the current env. */
  bootstrapCoordinator?: `0x${string}`;
  targetType: "pre-registration" | "registered";
  status: WizardStatus;
  createdAt: string;
  updatedAt: string;
  steps: DeploymentStepState[];
  lastError?: { code: string; message: string; stepKey?: StepKey };
};

export type ProbeStatus = {
  address?: `0x${string}`;
  hasCode: boolean;
  abiProbePassed: boolean;
  /** Layer factories: it runs other code than the one bundled with the wizard. */
  outdated?: boolean;
  reason?: string;
};

export type SharedInfraStatus = {
  addressesPresent: boolean;
  paramController: ProbeStatus;
  communityRegistry: ProbeStatus;
  governanceLayerFactory: ProbeStatus;
  verificationLayerFactory: ProbeStatus;
  economicLayerFactory: ProbeStatus;
  commerceLayerFactory: ProbeStatus;
  coordinationLayerFactory: ProbeStatus;
  isUsable: boolean;
};

export type FundingAssessment = {
  requiredWei: bigint;
  currentBalanceWei: bigint;
  bufferMultiplierBps: number;
  estimatedTxCount: number;
  estimatedGasPerTx: bigint;
  maxFeePerGasWei: bigint;
  isSufficient: boolean;
  recommendedAdditionalWei?: bigint;
};

export type PreflightAssessment = {
  walletConnected: boolean;
  connectedAddress?: `0x${string}`;
  supportedNetwork: boolean;
  chainId: number;
  sharedInfra: SharedInfraStatus;
  funding: FundingAssessment;
  blockingReasons: string[];
};

export type VerificationCheckResult = {
  key: VerificationCheckKey;
  label: string;
  passed: boolean;
  failureReason?: string;
  /** The check passed, and the reader still has to know this. Always shown. */
  warning?: string;
  /** Set on authority-mode checks: positive = must hold ADMIN, negative = must not. */
  polarity?: "positive" | "negative";
};

/** ADMIN_ROLE membership of the three authority-relevant wallets. */
export type AuthorityAdminHolders = {
  deployer: boolean;
  timelock: boolean;
  /** Absent when no bootstrap coordinator is configured. */
  bootstrapCoordinator?: boolean;
  /** The deployer wallet still holds MEMBERSHIP_TOKEN_MINTER_ROLE (absent when not read). */
  deployerMinter?: boolean;
  /** The deployer has any ADMIN grant, pending (delayed) ones included (getAccess since != 0). Absent when not read. */
  deployerAdminGrant?: boolean;
  /** The deployer wallet still holds (or has a pending grant of) CREDENTIAL_MANAGER_APPROVER_ROLE (absent when not read). */
  deployerApprover?: boolean;
  /** Execution delay (seconds) of the timelock's ADMIN grant; non-zero fails governance-managed verification. */
  timelockAdminDelay?: number;
  /** TimelockController roles (SHI-179). Absent when they could not be read: governance-managed then fails closed. */
  timelockRoles?: TimelockRoleHolders;
};

export type TimelockRoleHolders = {
  governorProposer: boolean;
  governorExecutor: boolean;
  governorCanceller: boolean;
  /** The deployer must NOT keep the timelock's DEFAULT_ADMIN_ROLE after a governance handoff. */
  deployerTimelockAdmin: boolean;
  /** SHI-348: proposer, executor or canceller roles of the deployer. The design gives it none, in either mode. */
  deployerOtherRoles?: string[];
};

export type VerificationSnapshot = {
  communityId: number;
  /** SHI-337: every module was built for this community and for its registry. Always set by `readVerificationSnapshot`. */
  communityBinding?: { ok: boolean; reason?: string };
  modules: {
    valuableActionRegistryMatches: boolean;
  };
  vptInitialized: boolean;
  roles: {
    rrPositionManager: boolean;
    verifierManagerCallerEngagements: boolean;
    rrDistributor: boolean;
    commerceDisputesCaller: boolean;
    cohortRevenueRouter: boolean;
    housingMarketplaceCaller: boolean;
    cohortInvestmentRecorder: boolean;
    vaIssuerPositionManager: boolean;
    vaIssuerInvestmentCohortManager: boolean;
    vaIssuerCredentialManager: boolean;
    membershipMinterEngagements: boolean;
    vaSbtManagerRegistry: boolean;
    /** SHI-284: Engagements mints verified-engagement SBTs through the registry (issuer role). Read only when known. */
    vaIssuerEngagements?: boolean;
    /** The Marketplace may take and restore store units. Read only when known. */
    storeCheckoutCaller?: boolean;
    /** PositionSanctions may suspend positions in the RevenueRouter. Read only when known. */
    positionSanctionsRole?: boolean;
  };
  /** The store catalog is open for the community. */
  marketplaceActive: boolean;
  revenueTreasurySet: boolean;
  /** Commerce wiring read from chain; a fact that cannot be read is `false` and fails its check. */
  commerce?: {
    paymentTokenSet: boolean;
    paymentTokenRoutable: boolean;
    /** The TreasuryAdapter lets the Safe withdraw the treasury's part of the sales from the router (SHI-352). */
    treasuryCanCollect: boolean;
    /** HousingManager is an approved stock provider of the catalog. */
    housingStockProvider?: boolean;
    disputeReceiverSet: boolean;
    /** Only when the run configured an arbitrator (it is optional). */
    arbitratorSet?: boolean;
  };
  /**
   * SHI-333 investor wiring read from chain (each fact fails closed): the registry pays and records only through the
   * exact router and cohort manager it stores, and the Marketplace routes through the same router.
   */
  investors?: {
    registryRouter: boolean;
    registryCohortManager: boolean;
    registryApproval: boolean;
    marketplaceApproval: boolean;
    marketplaceRouter: boolean;
    /** The Marketplace holds INVESTOR_APPROVAL_OBJECTION_ROLE (opens currency objection windows). */
    objectionRole: boolean;
    /** Only when the run configured an investment arbitrator (it is optional). */
    arbitratorSet?: boolean;
  };
  /** SHI-337 work offers wiring read from chain (each fact fails closed). Absent when the community has no module. */
  workOffers?: {
    /** The registry lists the module under its extension key. */
    registered: boolean;
    /** The TreasuryAdapter lets the treasury publish offers. */
    treasuryCallAllowed: boolean;
    /** Only when the run configured a work offers arbitrator (it is optional). */
    arbitratorSet?: boolean;
  };
  /** SHI-348: what stops the community from drawing juries, read from chain. Absent when Engagements predates the provider. */
  juryRandomness?: { provider: string[]; network: string[]; roles: string[]; historyGap?: string };
  /** SHI-348: what differs from the access matrix (function roles, closed modules, admins and holders of the roles). */
  accessWiring?: string[];
  /** SHI-348: other wallets with the powers of the timelock. Read with the authority probe when the Governor is known. */
  otherAuthority?: { problems: string[]; historyGap?: string };
  /** SHI-348: reads the node never answered. Any check can fail because of them, so the result is not final. */
  unansweredReads?: number;
  /** SHI-327 (R-07): does the admin wallet hold role 16? Checked in admin-managed mode only. */
  adminApprover?: { held: boolean; accessManager: string; account: string };
  /** MembershipToken totalSupply when readable (SHI-231); governance-managed needs it above zero. */
  membershipTokenSupply?: bigint;
  /** SHI-236: `community-member` credential type defined, and the deployer holds the member SBT. Read with the authority probe. */
  membership?: { typeDefined: boolean; deployerIsMember: boolean };
  /** SHI-245: Safe treasury facts. Present only for runs that created a Safe (not the EOA flow). */
  treasury?: {
    /** Owners, threshold, singleton, fallback handler, module guard and tx guard read live against the expectation. */
    safeConfig: { ok: boolean; reason?: string };
    guardInstalled: boolean;
    adapterGuardSet: boolean;
    /** Registry `treasuryVault` and RevenueRouter treasury both equal the Safe. */
    consumersAreSafe: { registryVault: boolean; revenueRouter: boolean };
    /** The guard's bound timelock is the community timelock. */
    guardBoundToTimelock: boolean;
    /** The guard pins the audited SafeHandoffHelper code hash and the recorded helper address. */
    guardPinsHelper: boolean;
    /** Expected guardians that do not hold TREASURY_GUARDIAN_ROLE. */
    missingGuardians: string[];
    /** The run granted the guardian role to nobody, so no one can pause treasury outflows. */
    noGuardians?: boolean;
  };
  /** True for runs that must carry Safe facts (everything but the explicit EOA-treasury opt-in): missing facts then fail. */
  treasuryExpected?: boolean;
  /** Facts the reader tried to read and could not (RPC error); each one fails its check instead of being skipped. */
  unreadable?: Array<"vaIssuerEngagements" | "registryAdmin" | "treasury">;
  /** SHI-286: CommunityRegistry admin set, read with the authority probe. */
  registryAdmin?: { timelockIsAdmin: boolean; deployerIsAdmin: boolean; adminCount: number };
  /** Present only when the reader was given the wallets to probe (mode-aware verification). */
  authority?: AuthorityAdminHolders;
};
