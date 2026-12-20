import type { AuthorityMode, DeploymentStepState, DeploymentWizardSession, StepKey, StepStatus } from "./types";

export const WIZARD_STEP_ORDER: StepKey[] = [
  "PRECHECKS",
  "PROVISION_TREASURY_SAFE",
  "DEPLOY_STACK",
  "CONFIGURE_ACCESS_PERMISSIONS",
  "FINALIZE_AUTHORITY_MODE",
  "VERIFY_DEPLOYMENT"
];

export type PlannedTransactionId =
  | "bootstrapCommunity"
  | "createTreasurySafe"
  | "deployTreasuryGuard"
  | "installModuleGuard"
  | "installTransactionGuard"
  | "setAdapterGuard"
  | "bindGuardTimelock"
  | "setCohortParamController"
  | "setHousingParamController"
  | "setHousingTreasury"
  | "supportPaymentTokenRevenue"
  | "allowTreasuryCollection"
  | "setHousingStockProvider"
  | "setDisputeReceiver"
  | "setArbitrator"
  | "setCohortInvestorApproval"
  | "setCohortRevenueRouter"
  | "setCohortManager"
  | "setMarketplaceInvestorApproval"
  | "setInvestmentArbitrator"
  | "setJuryRandomness"
  | "registerWorkOffers"
  | "allowTreasuryWorkOffers"
  | "setWorkOffersArbitrator"
  | "keepCredentialApprover"
  | "handoffTreasurySafe"
  | "transferRegistryAdmin"
  | "bootstrapAccessAndRuntime"
  | "bootstrapMembership"
  | "admitFounderMember"
  | "bootstrapInitialization"
  | "setExtensionModule"
  | "grantTimelockProposer"
  | "grantTimelockExecutor"
  | "grantTimelockCanceller"
  | "renounceTimelockAdmin"
  | "grantTimelockAdmin"
  | "revokeCoordinatorAdmin"
  | "revokeDeployerAdmin";

export type PlannedTransaction = {
  id: PlannedTransactionId;
  contract: string;
  functionName: string;
};

const PLAN_BOOTSTRAP_COMMUNITY: PlannedTransaction = { id: "bootstrapCommunity", contract: "CommunityRegistry", functionName: "bootstrapCommunity" };
const PLAN_CREATE_SAFE: PlannedTransaction = { id: "createTreasurySafe", contract: "SafeProxyFactory", functionName: "createProxyWithNonce" };
const PLAN_DEPLOY_GUARD: PlannedTransaction = { id: "deployTreasuryGuard", contract: "TreasuryPolicyGuard", functionName: "constructor" };
const PLAN_INSTALL_MODULE_GUARD: PlannedTransaction = { id: "installModuleGuard", contract: "Safe", functionName: "setModuleGuard" };
const PLAN_INSTALL_TX_GUARD: PlannedTransaction = { id: "installTransactionGuard", contract: "Safe", functionName: "setGuard" };
const PLAN_ADAPTER_GUARD: PlannedTransaction = { id: "setAdapterGuard", contract: "TreasuryAdapter", functionName: "setGuard" };
const PLAN_BIND_TIMELOCK: PlannedTransaction = { id: "bindGuardTimelock", contract: "TreasuryPolicyGuard", functionName: "bindTimelock" };
const PLAN_COHORT_PARAMS: PlannedTransaction = { id: "setCohortParamController", contract: "CohortRegistry", functionName: "setParamController" };
const PLAN_HOUSING_PARAMS: PlannedTransaction = { id: "setHousingParamController", contract: "HousingManager", functionName: "setParamController" };
const PLAN_HOUSING_TREASURY: PlannedTransaction = { id: "setHousingTreasury", contract: "HousingManager", functionName: "setCommunityTreasury" };
const PLAN_ROUTER_TOKEN: PlannedTransaction = { id: "supportPaymentTokenRevenue", contract: "RevenueRouter", functionName: "setSupportedToken" };
// SHI-352: the treasury's part of the sales waits in the router until the Safe collects it.
const PLAN_ALLOW_TREASURY_COLLECTION: PlannedTransaction = { id: "allowTreasuryCollection", contract: "TreasuryAdapter", functionName: "setCallAllowed" };
const PLAN_STOCK_PROVIDER: PlannedTransaction = { id: "setHousingStockProvider", contract: "StoreCatalog", functionName: "setStockProvider" };
const PLAN_DISPUTE_RECEIVER: PlannedTransaction = { id: "setDisputeReceiver", contract: "CommerceDisputes", functionName: "setDisputeReceiver" };
const PLAN_ARBITRATOR: PlannedTransaction = { id: "setArbitrator", contract: "CommerceDisputes", functionName: "setArbitrator" };
// SHI-333: the registry learns its router, cohort manager and approval contract; the Marketplace its approval contract.
const PLAN_COHORT_APPROVAL: PlannedTransaction = { id: "setCohortInvestorApproval", contract: "CohortRegistry", functionName: "setInvestorApproval" };
const PLAN_COHORT_ROUTER: PlannedTransaction = { id: "setCohortRevenueRouter", contract: "CohortRegistry", functionName: "setRevenueRouter" };
const PLAN_COHORT_MANAGER: PlannedTransaction = { id: "setCohortManager", contract: "CohortRegistry", functionName: "setCohortManager" };
const PLAN_MARKETPLACE_APPROVAL: PlannedTransaction = { id: "setMarketplaceInvestorApproval", contract: "Marketplace", functionName: "setInvestorApproval" };
const PLAN_INVESTMENT_ARBITRATOR: PlannedTransaction = { id: "setInvestmentArbitrator", contract: "InvestmentCohortManager", functionName: "setArbitrator" };
// SHI-348: until Engagements knows its provider, no work can be submitted.
const PLAN_JURY_RANDOMNESS: PlannedTransaction = { id: "setJuryRandomness", contract: "Engagements", functionName: "setJuryRandomness" };
// SHI-337: the registry lists WorkOffers and the treasury may publish offers.
const PLAN_REGISTER_WORK_OFFERS: PlannedTransaction = { id: "registerWorkOffers", contract: "CommunityRegistry", functionName: "setExtensionModule" };
const PLAN_ALLOW_TREASURY_OFFERS: PlannedTransaction = { id: "allowTreasuryWorkOffers", contract: "TreasuryAdapter", functionName: "setCallAllowed" };
const PLAN_WORK_OFFERS_ARBITRATOR: PlannedTransaction = { id: "setWorkOffersArbitrator", contract: "WorkOffers", functionName: "setArbitrator" };
const PLAN_KEEP_APPROVER: PlannedTransaction = { id: "keepCredentialApprover", contract: "AccessManager", functionName: "grantRole" };
const PLAN_HANDOFF_SAFE: PlannedTransaction = { id: "handoffTreasurySafe", contract: "Safe", functionName: "execTransaction" };
const PLAN_TRANSFER_REGISTRY_ADMIN: PlannedTransaction = { id: "transferRegistryAdmin", contract: "CommunityRegistry", functionName: "transferCommunityAdmin" };
const PLAN_BOOTSTRAP_ACCESS: PlannedTransaction = { id: "bootstrapAccessAndRuntime", contract: "BootstrapCoordinator", functionName: "bootstrapAccessAndRuntime" };
const PLAN_BOOTSTRAP_MEMBERSHIP: PlannedTransaction = { id: "bootstrapMembership", contract: "BootstrapCoordinator", functionName: "bootstrapMembership" };
const PLAN_ADMIT_FOUNDER: PlannedTransaction = { id: "admitFounderMember", contract: "BootstrapCoordinator", functionName: "bootstrapMembership" };
const PLAN_BOOTSTRAP_INITIALIZATION: PlannedTransaction = { id: "bootstrapInitialization", contract: "BootstrapCoordinator", functionName: "bootstrapInitialization" };
const PLAN_EXTENSION_MODULE: PlannedTransaction = { id: "setExtensionModule", contract: "CommunityRegistry", functionName: "setExtensionModule" };
const PLAN_TIMELOCK_PROPOSER: PlannedTransaction = { id: "grantTimelockProposer", contract: "TimelockController", functionName: "grantRole" };
const PLAN_TIMELOCK_EXECUTOR: PlannedTransaction = { id: "grantTimelockExecutor", contract: "TimelockController", functionName: "grantRole" };
const PLAN_TIMELOCK_CANCELLER: PlannedTransaction = { id: "grantTimelockCanceller", contract: "TimelockController", functionName: "grantRole" };
const PLAN_TIMELOCK_RENOUNCE: PlannedTransaction = { id: "renounceTimelockAdmin", contract: "TimelockController", functionName: "renounceRole" };
const PLAN_GRANT_TIMELOCK: PlannedTransaction = { id: "grantTimelockAdmin", contract: "AccessManager", functionName: "grantRole" };
const PLAN_REVOKE_COORDINATOR: PlannedTransaction = { id: "revokeCoordinatorAdmin", contract: "AccessManager", functionName: "revokeRole" };
const PLAN_REVOKE_DEPLOYER: PlannedTransaction = { id: "revokeDeployerAdmin", contract: "AccessManager", functionName: "revokeRole" };

/**
 * Transactions a fresh run of steps 3 and 4 sends, in order. Known before the first signature, so the
 * UI can show a fixed total instead of discovering transactions while the executor runs.
 */
export function getPlannedTransactions(
  key: StepKey,
  authorityMode?: AuthorityMode | "",
  options?: {
    initialization?: boolean;
    founderAdmissions?: number;
    eoaTreasury?: boolean;
    arbitrator?: boolean;
    investmentArbitrator?: boolean;
    workOffersArbitrator?: boolean;
  }
): PlannedTransaction[] {
  const safeFlow = !options?.eoaTreasury;
  if (key === "PROVISION_TREASURY_SAFE") return safeFlow ? [PLAN_CREATE_SAFE] : [];
  if (key === "CONFIGURE_ACCESS_PERMISSIONS") {
    // The initialization transaction (SHI-203) is planned only when the admin filled the initialization form.
    return [
      PLAN_BOOTSTRAP_COMMUNITY,
      // SHI-245: the guard is deployed and installed on the Safe before the access wiring references it.
      ...(safeFlow
        ? [PLAN_DEPLOY_GUARD, PLAN_INSTALL_MODULE_GUARD, PLAN_INSTALL_TX_GUARD, PLAN_ADAPTER_GUARD, PLAN_BIND_TIMELOCK]
        : []),
      PLAN_BOOTSTRAP_ACCESS,
      PLAN_BOOTSTRAP_MEMBERSHIP,
      // SHI-236: every founder other than the deployer is admitted as a member with one more call each.
      ...Array.from({ length: options?.founderAdmissions ?? 0 }, () => PLAN_ADMIT_FOUNDER),
      ...(options?.initialization ? [PLAN_BOOTSTRAP_INITIALIZATION] : []),
      PLAN_EXTENSION_MODULE,
      // Freeze wiring: policy readers and the housing treasury, set while the deployer still holds ADMIN_ROLE.
      PLAN_COHORT_PARAMS,
      PLAN_HOUSING_PARAMS,
      PLAN_HOUSING_TREASURY,
      PLAN_ROUTER_TOKEN,
      PLAN_ALLOW_TREASURY_COLLECTION,
      PLAN_STOCK_PROVIDER,
      PLAN_DISPUTE_RECEIVER,
      ...(options?.arbitrator ? [PLAN_ARBITRATOR] : []),
      PLAN_COHORT_APPROVAL,
      PLAN_COHORT_ROUTER,
      PLAN_COHORT_MANAGER,
      PLAN_MARKETPLACE_APPROVAL,
      ...(options?.investmentArbitrator ? [PLAN_INVESTMENT_ARBITRATOR] : []),
      PLAN_JURY_RANDOMNESS,
      PLAN_REGISTER_WORK_OFFERS,
      PLAN_ALLOW_TREASURY_OFFERS,
      ...(options?.workOffersArbitrator ? [PLAN_WORK_OFFERS_ARBITRATOR] : [])
    ];
  }
  if (key === "FINALIZE_AUTHORITY_MODE") {
    return authorityMode === "admin_managed"
      ? [PLAN_REVOKE_COORDINATOR, PLAN_KEEP_APPROVER]
      : [
          PLAN_TIMELOCK_PROPOSER,
          PLAN_TIMELOCK_EXECUTOR,
          PLAN_TIMELOCK_CANCELLER,
          PLAN_TIMELOCK_RENOUNCE,
          // SHI-245/SHI-286: the Safe and the registry admin move to the timelock while the deployer still holds both.
          ...(safeFlow ? [PLAN_HANDOFF_SAFE] : []),
          PLAN_TRANSFER_REGISTRY_ADMIN,
          PLAN_GRANT_TIMELOCK,
          PLAN_REVOKE_COORDINATOR,
          PLAN_REVOKE_DEPLOYER
        ];
  }
  return [];
}

export const STEP_META: Record<StepKey, { name: string; purpose: string; expectedTxCount: number }> = {
  PRECHECKS: {
    name: "Preflight",
    purpose: "Validate wallet, network, shared infra, and funds before writes.",
    expectedTxCount: 0
  },
  PROVISION_TREASURY_SAFE: {
    name: "Create Treasury Safe",
    purpose: "Create the community treasury Safe (v1.5.0, canonical contracts verified by code hash) owned by the deployer wallet.",
    expectedTxCount: 1
  },
  DEPLOY_STACK: {
    name: "Deploy Contract Layers",
    purpose: "Deploy community AccessManager, then governance, verification, economic, commerce, and coordination bytecode via shared layer factories.",
    expectedTxCount: 7
  },
  CONFIGURE_ACCESS_PERMISSIONS: {
    name: "Wire Registry And Permissions",
    purpose: "Bootstrap the community registry, then apply access roles and runtime setup in one coordinator transaction.",
    expectedTxCount: getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS").length
  },
  FINALIZE_AUTHORITY_MODE: {
    name: "Handoff Admin To Timelock",
    purpose: "Transfer admin authority from bootstrap wallet to timelock governance.",
    expectedTxCount: getPlannedTransactions("FINALIZE_AUTHORITY_MODE", "governance_managed").length
  },
  VERIFY_DEPLOYMENT: {
    name: "Verify Community Deployment",
    purpose: "Run deterministic script-parity checks.",
    expectedTxCount: 0
  }
};

const ADMIN_MANAGED_FINALIZE_META = {
  name: "Keep Admin-Managed Authority",
  purpose: "Keep the deployer as acting admin and credential approver, and revoke the deploy-time bootstrap coordinator.",
  expectedTxCount: getPlannedTransactions("FINALIZE_AUTHORITY_MODE", "admin_managed").length
};

/** Step metadata for a step; FINALIZE_AUTHORITY_MODE depends on the selected authority mode. */
export function getStepMeta(key: StepKey, authorityMode?: AuthorityMode | ""): { name: string; purpose: string; expectedTxCount: number } {
  if (key === "FINALIZE_AUTHORITY_MODE" && authorityMode === "admin_managed") return ADMIN_MANAGED_FINALIZE_META;
  return STEP_META[key];
}

export function createInitialSteps(authorityMode?: AuthorityMode | ""): DeploymentStepState[] {
  return WIZARD_STEP_ORDER.map((key) => {
    const meta = getStepMeta(key, authorityMode);
    return {
      key,
      name: meta.name,
      purpose: meta.purpose,
      status: "pending",
      expectedTxCount: meta.expectedTxCount,
      confirmedTxCount: 0,
      txHashes: []
    };
  });
}

/** Re-labels the finalization step for the mode while preserving all progress fields. */
export function applyAuthorityModeToSteps(
  steps: DeploymentStepState[],
  authorityMode: AuthorityMode | ""
): DeploymentStepState[] {
  return steps.map((step) => {
    if (step.key !== "FINALIZE_AUTHORITY_MODE") return step;
    const meta = getStepMeta(step.key, authorityMode);
    return { ...step, name: meta.name, purpose: meta.purpose, expectedTxCount: meta.expectedTxCount };
  });
}

export function createInitialSession(deployerAddress: `0x${string}`, chainId: number): DeploymentWizardSession {
  const now = new Date().toISOString();
  return {
    sessionId: `${deployerAddress.toLowerCase()}-${Date.now()}`,
    deployerAddress,
    chainId,
    targetType: "pre-registration",
    status: "idle",
    createdAt: now,
    updatedAt: now,
    steps: createInitialSteps()
  };
}

export function transitionStep(
  steps: DeploymentStepState[],
  key: StepKey,
  status: StepStatus,
  patch?: Partial<DeploymentStepState>
): DeploymentStepState[] {
  return steps.map((step) => {
    if (step.key !== key) return step;
    const base: DeploymentStepState = {
      ...step,
      status,
      ...patch
    };
    if (status === "running") base.startedAt = base.startedAt ?? new Date().toISOString();
    if (status === "succeeded" || status === "failed") base.endedAt = new Date().toISOString();
    return base;
  });
}

export function firstIncompleteStep(steps: DeploymentStepState[]): StepKey {
  const pending = steps.find((s) => s.status !== "succeeded");
  return pending?.key ?? "VERIFY_DEPLOYMENT";
}

export function allRequiredChecksPassed(verificationStep: DeploymentStepState | undefined): boolean {
  return Boolean(verificationStep && verificationStep.status === "succeeded");
}

export function isCreatedState(session: DeploymentWizardSession): boolean {
  if (!session.communityId) return false;
  const verifyStep = session.steps.find((s) => s.key === "VERIFY_DEPLOYMENT");
  return allRequiredChecksPassed(verifyStep);
}

export function nextRunnableStep(steps: DeploymentStepState[]): StepKey | null {
  for (const step of steps) {
    if (step.status === "pending" || step.status === "failed") return step.key;
  }
  return null;
}

export function recordStepTx(
  steps: DeploymentStepState[],
  key: StepKey,
  txHash: `0x${string}`
): DeploymentStepState[] {
  return steps.map((step) => {
    if (step.key !== key) return step;
    const isNewHash = !step.txHashes.includes(txHash);
    const txHashes = isNewHash ? [...step.txHashes, txHash] : step.txHashes;
    return {
      ...step,
      txHashes,
      confirmedTxCount: step.confirmedTxCount + (isNewHash ? 1 : 0)
    };
  });
}
