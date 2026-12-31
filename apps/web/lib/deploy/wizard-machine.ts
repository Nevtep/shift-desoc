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
  | "prepareCommunity"
  | "bootstrapCommunity"
  | "installTreasuryGuard"
  | "setUpCommunity"
  | "finishGovernanceManaged";

export type PlannedTransaction = {
  id: PlannedTransactionId;
  contract: string;
  functionName: string;
};

const PLAN_PREPARE: PlannedTransaction = { id: "prepareCommunity", contract: "BootstrapCoordinator", functionName: "prepareCommunity" };
const PLAN_BOOTSTRAP_COMMUNITY: PlannedTransaction = { id: "bootstrapCommunity", contract: "CommunityRegistry", functionName: "bootstrapCommunity" };
const PLAN_INSTALL_GUARD: PlannedTransaction = { id: "installTreasuryGuard", contract: "Safe", functionName: "execTransaction" };
const PLAN_SET_UP: PlannedTransaction = { id: "setUpCommunity", contract: "BootstrapCoordinator", functionName: "multicall" };
const PLAN_FINISH_GOVERNANCE: PlannedTransaction = { id: "finishGovernanceManaged", contract: "BootstrapCoordinator", functionName: "finishGovernanceManaged" };

/**
 * Transactions that a fresh run sends in every step but DEPLOY_STACK, in order (SHI-443). Known before the first
 * signature, and the same for any number of founders, members or arbitrators.
 */
export function getPlannedTransactions(
  key: StepKey,
  authorityMode?: AuthorityMode | "",
  options?: { eoaTreasury?: boolean }
): PlannedTransaction[] {
  if (key === "PROVISION_TREASURY_SAFE") return [PLAN_PREPARE];
  if (key === "CONFIGURE_ACCESS_PERMISSIONS") {
    return [PLAN_BOOTSTRAP_COMMUNITY, ...(options?.eoaTreasury ? [] : [PLAN_INSTALL_GUARD]), PLAN_SET_UP];
  }
  // In the admin mode the setup already left the final authority: the step only checks it.
  if (key === "FINALIZE_AUTHORITY_MODE") return authorityMode === "admin_managed" ? [] : [PLAN_FINISH_GOVERNANCE];
  return [];
}

export const STEP_META: Record<StepKey, { name: string; purpose: string; expectedTxCount: number }> = {
  PRECHECKS: {
    name: "Preflight",
    purpose: "Validate wallet, network, shared infra, and funds before writes.",
    expectedTxCount: 0
  },
  PROVISION_TREASURY_SAFE: {
    name: "Create AccessManager And Treasury Safe",
    purpose: "Create the community AccessManager and its treasury Safe (v1.5.0, canonical contracts verified by code hash), both held by the deployer wallet.",
    expectedTxCount: 1
  },
  DEPLOY_STACK: {
    name: "Deploy Contract Layers",
    purpose: "Deploy governance, verification, economic, commerce, and coordination bytecode via shared layer factories.",
    expectedTxCount: 6
  },
  CONFIGURE_ACCESS_PERMISSIONS: {
    name: "Wire Registry And Permissions",
    purpose: "Register the community, install the treasury guard, then apply roles, members and module connections in one coordinator transaction.",
    expectedTxCount: getPlannedTransactions("CONFIGURE_ACCESS_PERMISSIONS").length
  },
  FINALIZE_AUTHORITY_MODE: {
    name: "Handoff Admin To Timelock",
    purpose: "Leave the timelock as the only admin, in one coordinator transaction.",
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
  purpose: "Check that the deployer is the acting admin and credential approver, and that the coordinator kept nothing.",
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
