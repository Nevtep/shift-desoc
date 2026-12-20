import type { Abi, PublicClient } from "viem";
import { assertChainEnabled, getDefaultChainId, getMaxTxGas } from "../chains/registry";
import { decodeEventLog, encodeDeployData, encodeFunctionData, keccak256, stringToBytes } from "viem";
import { getAddress } from "viem";

import { buildInitializationPlan, founderAdmissionAddresses, hasInitialization, treasuryGuardianAddresses } from "./initialization";
import type { StepExecutor, StepExecutionResult, WriteContractAsync } from "./step-executor-types";
import { ACCESS_MATRIX, accessRoleId, type AccessRoleName } from "./access-matrix";
import {
  ACCESS_MANAGED_AUTHORITY_ABI,
  BOOTSTRAP_COORDINATOR_ABI,
  COHORT_REGISTRY_ABI,
  COMMERCE_DISPUTES_ABI,
  HOUSING_MANAGER_ABI,
  INVESTMENT_COHORT_MANAGER_ABI,
  SHIFT_GOVERNOR_ABI,
  SHIFT_TIMELOCK_ABI,
  COMMUNITY_REGISTRY_ABI,
  MARKETPLACE_ABI,
  STORE_CATALOG_ABI,
  PARAM_CONTROLLER_ABI,
  REVENUE_ROUTER_ABI,
  SHIFT_ACCESS_MANAGER_ABI,
  TREASURY_ADAPTER_ABI,
  VALUABLE_ACTION_REGISTRY_ABI,
  VERIFIER_POWER_TOKEN_ABI,
  WORK_OFFERS_ABI,
  ENGAGEMENTS_ABI,
  JURY_RANDOMNESS_ABI,
} from "./compiled-abis";
import { MEMBERSHIP_INVITES_KEY, WORK_OFFERS_KEY, readExtensionModule } from "../community-extension-modules";
import { WITHDRAW_TREASURY_SELECTOR, WORK_OFFERS_PUBLISH_SELECTOR } from "./treasury-calls";
import { assertSafeFlowChainAllowed, loadSafeConstants } from "./safe-treasury";
import {
  type SafeStepDeps,
  completeTreasuryHandoff,
  ensureHandoffHelperStep,
  provisionTreasurySafeStep,
  setupTreasuryGuardStep,
} from "./safe-treasury-steps";
import {
  CommunityIdMismatchError,
  assertBindings,
  readBuiltCommunityId,
  readCommunityBindings,
  readCommunityIdStatus,
  requireCommunityOfThisRun,
} from "./community-binding";
import { readJuryRandomnessProblems, requireJuryVrfNetwork } from "./jury-randomness";
import { readAccessWiringProblems } from "./access-wiring";
import { readOtherAuthorityHolders } from "./authority-holders";
import { readRoleGrants, unreadHistory, type RoleGrants } from "./role-history";
import { isNodeFailure, listProblems, splitUnread, steadyClient } from "./steady-client";
import { resolveRevenuePolicy, type CommunityDeploymentConfig } from "./config";
import type {
  DeploymentRunAddresses,
  DeploymentWizardSession,
  PreflightAssessment,
} from "./types";

const UNSUPPORTED_MODE_ENV_FLAGS = [
  "NEXT_PUBLIC_SHIFT_ENABLE_BACKFILL",
  "NEXT_PUBLIC_SHIFT_ENABLE_MIXED_MODE"
] as const;

const FACTORY_ENV_KEYS = {
  governance: "NEXT_PUBLIC_GOVERNANCE_LAYER_FACTORY",
  verification: "NEXT_PUBLIC_VERIFICATION_LAYER_FACTORY",
  economic: "NEXT_PUBLIC_ECONOMIC_LAYER_FACTORY",
  commerce: "NEXT_PUBLIC_COMMERCE_LAYER_FACTORY",
  coordination: "NEXT_PUBLIC_COORDINATION_LAYER_FACTORY",
  bootstrapCoordinator: "NEXT_PUBLIC_BOOTSTRAP_COORDINATOR",
} as const;

const FACTORY_ENV_VALUES = {
  governance: process.env.NEXT_PUBLIC_GOVERNANCE_LAYER_FACTORY,
  verification: process.env.NEXT_PUBLIC_VERIFICATION_LAYER_FACTORY,
  economic: process.env.NEXT_PUBLIC_ECONOMIC_LAYER_FACTORY,
  commerce: process.env.NEXT_PUBLIC_COMMERCE_LAYER_FACTORY,
  coordination: process.env.NEXT_PUBLIC_COORDINATION_LAYER_FACTORY,
  bootstrapCoordinator: process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR,
} as const;

const FORCE_MANUAL_NONCE = process.env.NEXT_PUBLIC_SHIFT_FORCE_MANUAL_NONCE === "1";

type FactoryAddresses = {
  governance: `0x${string}`;
  verification: `0x${string}`;
  economic: `0x${string}`;
  commerce: `0x${string}`;
  coordination: `0x${string}`;
};

type DeployContext = {
  config: CommunityDeploymentConfig;
  chainId: number;
  preflight: PreflightAssessment;
  onTxConfirmed?: (txHash: `0x${string}`) => void;
  onDeploymentAddresses?: (addresses: Partial<DeploymentRunAddresses>) => void;
};

type SharedInfra = {
  communityRegistry: `0x${string}`;
  paramController: `0x${string}`;
};

/**
 * SHI-245/SHI-303: the community treasury is the Safe this run created. An EOA/free-form vault is honoured only behind
 * the explicit EOA-treasury flag; otherwise the run must have provisioned the Safe first.
 */
export function resolveTreasuryVault(
  addresses: { treasurySafe?: `0x${string}` } | undefined,
  context: Pick<DeployContext, "config" | "chainId">,
): `0x${string}` {
  if (addresses?.treasurySafe && isNonZeroAddress(addresses.treasurySafe)) return addresses.treasurySafe;
  if (context.config.allowEoaTreasury) {
    // The opt-in never reaches a production chain: the same refusal as the Safe flow.
    assertSafeFlowChainAllowed(context.chainId);
    return requireAddressArg(context.config.treasuryVault, "treasury vault");
  }
  throw new Error(
    "The treasury Safe has not been created for this run. Run the PROVISION_TREASURY_SAFE step first (an EOA treasury needs the explicit EOA-treasury flag).",
  );
}










function isNonZeroAddress(value: unknown): value is `0x${string}` {
  if (typeof value !== "string") return false;
  if (!value.startsWith("0x") || value.length !== 42) return false;
  return value.toLowerCase() !== ZERO_ADDRESS;
}


const ACCESS_MANAGED_UNAUTHORIZED_SELECTOR = "0x068ca9d8";
// Role ids come from the canonical access matrix registry (SHI-233).
const ROLES = Object.fromEntries(
  Object.keys(ACCESS_MATRIX.roles).map((name) => [name, accessRoleId(name)])
) as Record<AccessRoleName, bigint>;
const VPT_ELECTION_POWER_ROLE = ROLES.VPT_ELECTION_POWER_ROLE;

const BASE_DEPLOY_FALLBACK_GAS = 900000n;
const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";
const WIZARD_REQUIRED_CONFIRMATIONS = 3;
const GAS_FALLBACK_BY_FUNCTION: Record<string, bigint> = {
  initializeCommunity: 350000n,
  setValuableActionSBT: 250000n,
  setIssuanceModule: 250000n,
  addFounder: 250000n,
  setCommunityTreasury: 250000n,
  setSupportedToken: 250000n,
  setTokenAllowed: 250000n,
  setCapBps: 250000n,
  setDestinationAllowed: 250000n,
  setCallAllowed: 250000n,
  setCommunityActive: 250000n,
  setDisputeReceiver: 250000n,
  setStockProvider: 250000n,
  setArbitrator: 250000n,
  setJuryRandomness: 250000n,
  configureAccessManager: 800000n,
  bootstrapAccessAndRuntime: 1800000n,
  grantRole: 250000n,
  revokeRole: 250000n
};

function requireAddressArg(
  value: unknown,
  label: string,
  options?: { allowZero?: boolean }
): `0x${string}` {
  if (typeof value !== "string" || !/^0x[a-fA-F0-9]{40}$/.test(value)) {
    throw new Error(`Invalid ${label}: expected 20-byte 0x address, received ${String(value)}.`);
  }
  if (value.toLowerCase() === ZERO_ADDRESS && !options?.allowZero) {
    throw new Error(`Invalid ${label}: received zero address.`);
  }
  return value as `0x${string}`;
}

function selector(signature: string): `0x${string}` {
  return `0x${keccak256(stringToBytes(signature)).slice(2, 10)}` as `0x${string}`;
}

function requireRunScopedAddresses(session: DeploymentWizardSession): DeploymentRunAddresses {
  if (!session.deploymentAddresses) {
    throw new Error(
      "Missing run-scoped deployment addresses. DEPLOY_STACK must complete and persist addresses before mutable steps."
    );
  }
  return session.deploymentAddresses;
}

function pickAddress(
  raw: unknown,
  key: string,
  index: number,
  label: string,
  options?: { allowZero?: boolean }
): `0x${string}` {
  const value = (raw as Record<string, unknown>)?.[key] ?? (raw as unknown[] | undefined)?.[index];
  return requireAddressArg(value, label, options);
}

function normalizeGovernanceDeployment(raw: unknown): {
  membershipToken: `0x${string}`;
  timelock: `0x${string}`;
  governor: `0x${string}`;
  countingMultiChoice: `0x${string}`;
} {
  return {
    membershipToken: pickAddress(raw, "membershipToken", 0, "governance.membershipToken"),
    timelock: pickAddress(raw, "timelock", 1, "governance.timelock"),
    governor: pickAddress(raw, "governor", 2, "governance.governor"),
    // Vestigial field: the factory no longer deploys a counter, so zero is the expected value.
    countingMultiChoice: pickAddress(raw, "countingMultiChoice", 3, "governance.countingMultiChoice", {
      allowZero: true,
    }),
  };
}

function normalizeVerificationDeployment(raw: unknown): {
  verifierPowerToken: `0x${string}`;
  verifierElection: `0x${string}`;
  verifierManager: `0x${string}`;
  valuableActionRegistry: `0x${string}`;
  valuableActionSBT: `0x${string}`;
  engagements: `0x${string}`;
  positionManager: `0x${string}`;
  credentialManager: `0x${string}`;
} {
  return {
    verifierPowerToken: pickAddress(raw, "verifierPowerToken", 0, "verification.verifierPowerToken"),
    verifierElection: pickAddress(raw, "verifierElection", 1, "verification.verifierElection"),
    verifierManager: pickAddress(raw, "verifierManager", 2, "verification.verifierManager"),
    valuableActionRegistry: pickAddress(raw, "valuableActionRegistry", 3, "verification.valuableActionRegistry"),
    valuableActionSBT: pickAddress(raw, "valuableActionSBT", 4, "verification.valuableActionSBT"),
    engagements: pickAddress(raw, "engagements", 5, "verification.engagements"),
    positionManager: pickAddress(raw, "positionManager", 6, "verification.positionManager"),
    credentialManager: pickAddress(raw, "credentialManager", 7, "verification.credentialManager"),
  };
}

function normalizeEconomicDeployment(raw: unknown): {
  cohortRegistry: `0x${string}`;
  investmentCohortManager: `0x${string}`;
  revenueRouter: `0x${string}`;
  treasuryAdapter: `0x${string}`;
  investorApproval: `0x${string}`;
} {
  return {
    cohortRegistry: pickAddress(raw, "cohortRegistry", 0, "economic.cohortRegistry"),
    investmentCohortManager: pickAddress(raw, "investmentCohortManager", 1, "economic.investmentCohortManager"),
    revenueRouter: pickAddress(raw, "revenueRouter", 2, "economic.revenueRouter"),
    treasuryAdapter: pickAddress(raw, "treasuryAdapter", 3, "economic.treasuryAdapter"),
    investorApproval: pickAddress(raw, "investorApproval", 4, "economic.investorApproval"),
  };
}

function normalizeCommerceDeployment(raw: unknown): {
  commerceDisputes: `0x${string}`;
  marketplace: `0x${string}`;
  housingManager: `0x${string}`;
  projectFactory: `0x${string}`;
  storeCatalog: `0x${string}`;
  sbtPermissions: `0x${string}`;
  positionSanctions: `0x${string}`;
} {
  return {
    commerceDisputes: pickAddress(raw, "commerceDisputes", 0, "commerce.commerceDisputes"),
    marketplace: pickAddress(raw, "marketplace", 1, "commerce.marketplace"),
    housingManager: pickAddress(raw, "housingManager", 2, "commerce.housingManager"),
    projectFactory: pickAddress(raw, "projectFactory", 3, "commerce.projectFactory"),
    storeCatalog: pickAddress(raw, "storeCatalog", 4, "commerce.storeCatalog"),
    sbtPermissions: pickAddress(raw, "sbtPermissions", 5, "commerce.sbtPermissions"),
    positionSanctions: pickAddress(raw, "positionSanctions", 6, "commerce.positionSanctions"),
  };
}

function normalizeCoordinationDeployment(raw: unknown): {
  requestHub: `0x${string}`;
  draftsManager: `0x${string}`;
  membershipInvites: `0x${string}`;
  workOffers: `0x${string}`;
  juryRandomness: `0x${string}`;
} {
  return {
    requestHub: pickAddress(raw, "requestHub", 0, "coordination.requestHub"),
    draftsManager: pickAddress(raw, "draftsManager", 1, "coordination.draftsManager"),
    membershipInvites: pickAddress(raw, "membershipInvites", 2, "coordination.membershipInvites"),
    workOffers: pickAddress(raw, "workOffers", 3, "coordination.workOffers"),
    juryRandomness: pickAddress(raw, "juryRandomness", 4, "coordination.juryRandomness"),
  };
}

function decodeCommerceDeploymentFromReceipt(
  abi: Abi,
  receipt: { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
): {
  commerceDisputes: `0x${string}`;
  marketplace: `0x${string}`;
  housingManager: `0x${string}`;
  projectFactory: `0x${string}`;
  storeCatalog: `0x${string}`;
  sbtPermissions: `0x${string}`;
  positionSanctions: `0x${string}`;
} | null {
  const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
  for (const log of logs) {
    try {
      const decoded = decodeEventLog({
        abi,
        data: log.data,
        topics: log.topics as any,
      });
      if (decoded.eventName !== "CommerceLayerDeployed") continue;
      const args = decoded.args as {
        commerceDisputes?: unknown;
        marketplace?: unknown;
        housingManager?: unknown;
        projectFactory?: unknown;
        storeCatalog?: unknown;
        sbtPermissions?: unknown;
        positionSanctions?: unknown;
      };
      return {
        commerceDisputes: requireAddressArg(args.commerceDisputes, "commerce.commerceDisputes"),
        marketplace: requireAddressArg(args.marketplace, "commerce.marketplace"),
        housingManager: requireAddressArg(args.housingManager, "commerce.housingManager"),
        projectFactory: requireAddressArg(args.projectFactory, "commerce.projectFactory"),
        storeCatalog: requireAddressArg(args.storeCatalog, "commerce.storeCatalog"),
        sbtPermissions: requireAddressArg(args.sbtPermissions, "commerce.sbtPermissions"),
        positionSanctions: requireAddressArg(args.positionSanctions, "commerce.positionSanctions"),
      };
    } catch {
      // Ignore unrelated logs.
    }
  }
  return null;
}

function decodeGovernanceDeploymentFromReceipt(
  factoryAbi: Abi,
  receipt: { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
): {
  membershipToken: `0x${string}`;
  timelock: `0x${string}`;
  governor: `0x${string}`;
  countingMultiChoice: `0x${string}`;
} | null {
  const logs = receipt.logs ?? [];
  for (const rawLog of logs) {
    try {
      const decoded = decodeEventLog({
        abi: factoryAbi,
        data: rawLog.data,
        topics: rawLog.topics as [`0x${string}`, ...`0x${string}`[]],
      });
      if (decoded.eventName !== "GovernanceLayerDeployed") continue;
      const args = decoded.args as {
        membershipToken?: unknown;
        timelock?: unknown;
        governor?: unknown;
        countingMultiChoice?: unknown;
      };
      return {
        membershipToken: requireAddressArg(args.membershipToken, "governance.event.membershipToken"),
        timelock: requireAddressArg(args.timelock, "governance.event.timelock"),
        governor: requireAddressArg(args.governor, "governance.event.governor"),
        countingMultiChoice: requireAddressArg(args.countingMultiChoice, "governance.event.countingMultiChoice", {
          allowZero: true,
        }),
      };
    } catch {
      // Ignore unrelated logs.
    }
  }
  return null;
}

type VerificationCore = {
  verifierPowerToken: `0x${string}`;
  verifierElection: `0x${string}`;
  verifierManager: `0x${string}`;
  valuableActionRegistry: `0x${string}`;
};

function decodeVerificationCoreFromReceipt(
  factoryAbi: Abi,
  receipt: { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
): VerificationCore | null {
  for (const rawLog of receipt.logs ?? []) {
    try {
      const decoded = decodeEventLog({
        abi: factoryAbi,
        data: rawLog.data,
        topics: rawLog.topics as [`0x${string}`, ...`0x${string}`[]],
      });
      if (decoded.eventName !== "VerificationCoreDeployed") continue;
      const args = decoded.args as unknown as Record<string, unknown>;
      return {
        verifierPowerToken: requireAddressArg(args.verifierPowerToken, "verification.core.verifierPowerToken"),
        verifierElection: requireAddressArg(args.verifierElection, "verification.core.verifierElection"),
        verifierManager: requireAddressArg(args.verifierManager, "verification.core.verifierManager"),
        valuableActionRegistry: requireAddressArg(args.valuableActionRegistry, "verification.core.valuableActionRegistry"),
      };
    } catch {
      // Ignore unrelated logs.
    }
  }
  return null;
}

function decodeVerificationDeploymentFromReceipt(
  factoryAbi: Abi,
  receipt: { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
): {
  verifierPowerToken: `0x${string}`;
  verifierElection: `0x${string}`;
  verifierManager: `0x${string}`;
  valuableActionRegistry: `0x${string}`;
  valuableActionSBT: `0x${string}`;
  engagements: `0x${string}`;
  positionManager: `0x${string}`;
  credentialManager: `0x${string}`;
} | null {
  const logs = receipt.logs ?? [];
  for (const rawLog of logs) {
    try {
      const decoded = decodeEventLog({
        abi: factoryAbi,
        data: rawLog.data,
        topics: rawLog.topics as [`0x${string}`, ...`0x${string}`[]],
      });
      if (decoded.eventName !== "VerificationLayerDeployed") continue;
      const args = decoded.args as {
        verifierPowerToken?: unknown;
        verifierElection?: unknown;
        verifierManager?: unknown;
        valuableActionRegistry?: unknown;
        valuableActionSBT?: unknown;
        engagements?: unknown;
        positionManager?: unknown;
        credentialManager?: unknown;
      };
      return {
        verifierPowerToken: requireAddressArg(args.verifierPowerToken, "verification.event.verifierPowerToken"),
        verifierElection: requireAddressArg(args.verifierElection, "verification.event.verifierElection"),
        verifierManager: requireAddressArg(args.verifierManager, "verification.event.verifierManager"),
        valuableActionRegistry: requireAddressArg(args.valuableActionRegistry, "verification.event.valuableActionRegistry"),
        valuableActionSBT: requireAddressArg(args.valuableActionSBT, "verification.event.valuableActionSBT"),
        engagements: requireAddressArg(args.engagements, "verification.event.engagements"),
        positionManager: requireAddressArg(args.positionManager, "verification.event.positionManager"),
        credentialManager: requireAddressArg(args.credentialManager, "verification.event.credentialManager"),
      };
    } catch {
      // Ignore unrelated logs.
    }
  }
  return null;
}

function decodeEconomicDeploymentFromReceipt(
  factoryAbi: Abi,
  receipt: { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
): {
  cohortRegistry: `0x${string}`;
  investmentCohortManager: `0x${string}`;
  revenueRouter: `0x${string}`;
  treasuryAdapter: `0x${string}`;
  investorApproval: `0x${string}`;
} | null {
  const logs = receipt.logs ?? [];
  for (const rawLog of logs) {
    try {
      const decoded = decodeEventLog({
        abi: factoryAbi,
        data: rawLog.data,
        topics: rawLog.topics as [`0x${string}`, ...`0x${string}`[]],
      });
      if (decoded.eventName !== "EconomicLayerDeployed") continue;
      const args = decoded.args as {
        cohortRegistry?: unknown;
        investmentCohortManager?: unknown;
        revenueRouter?: unknown;
        treasuryAdapter?: unknown;
        investorApproval?: unknown;
      };
      return {
        cohortRegistry: requireAddressArg(args.cohortRegistry, "economic.event.cohortRegistry"),
        investmentCohortManager: requireAddressArg(args.investmentCohortManager, "economic.event.investmentCohortManager"),
        revenueRouter: requireAddressArg(args.revenueRouter, "economic.event.revenueRouter"),
        treasuryAdapter: requireAddressArg(args.treasuryAdapter, "economic.event.treasuryAdapter"),
        investorApproval: requireAddressArg(args.investorApproval, "economic.event.investorApproval"),
      };
    } catch {
      // Ignore unrelated logs.
    }
  }
  return null;
}

function decodeCoordinationDeploymentFromReceipt(
  abi: Abi,
  receipt: { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
): {
  requestHub: `0x${string}`;
  draftsManager: `0x${string}`;
  membershipInvites: `0x${string}`;
  workOffers: `0x${string}`;
  juryRandomness: `0x${string}`;
} | null {
  const logs = Array.isArray(receipt.logs) ? receipt.logs : [];
  for (const log of logs) {
    try {
      const decoded = decodeEventLog({
        abi,
        data: log.data,
        topics: log.topics as any,
      });
      if (decoded.eventName !== "CoordinationLayerDeployed") continue;
      const args = decoded.args as {
        requestHub?: unknown;
        draftsManager?: unknown;
        membershipInvites?: unknown;
        workOffers?: unknown;
        juryRandomness?: unknown;
      };
      return {
        requestHub: requireAddressArg(args.requestHub, "coordination.requestHub"),
        draftsManager: requireAddressArg(args.draftsManager, "coordination.draftsManager"),
        membershipInvites: requireAddressArg(args.membershipInvites, "coordination.membershipInvites"),
        workOffers: requireAddressArg(args.workOffers, "coordination.workOffers"),
        juryRandomness: requireAddressArg(args.juryRandomness, "coordination.juryRandomness"),
      };
    } catch {
      // Ignore unrelated logs.
    }
  }
  return null;
}

function hasAddresses(
  source: Partial<DeploymentRunAddresses>,
  keys: Array<keyof DeploymentRunAddresses>,
): boolean {
  return keys.every((key) => {
    const value = source[key];
    return typeof value === "string" && value.toLowerCase() !== ZERO_ADDRESS;
  });
}

function assertStrictStagingMode(chainId: number): void {
  // Strict mode only acts on chains this deployment explicitly enables (the default network of the list;
  // production chains require NEXT_PUBLIC_CHAIN_IDS to list them).
  assertChainEnabled(chainId);

  const enabledUnsupportedFlags = UNSUPPORTED_MODE_ENV_FLAGS.filter((flag) => {
    const value = process.env[flag];
    if (!value) return false;
    const normalized = value.trim().toLowerCase();
    return normalized === "1" || normalized === "true" || normalized === "yes";
  });
  if (enabledUnsupportedFlags.length > 0) {
    throw new Error(
      `Unsupported deploy modes are disabled in strict staging mode. Unset: ${enabledUnsupportedFlags.join(", ")}.`,
    );
  }
}

function requiredAddress(value: string | undefined, label: string): `0x${string}` {
  if (!value) {
    throw new Error(`Missing ${label}. Set the corresponding NEXT_PUBLIC_* env var for wizard factory deploy.`);
  }
  try {
    return getAddress(value) as `0x${string}`;
  } catch {
    throw new Error(`Invalid ${label}. Set a valid 20-byte EVM address in the corresponding NEXT_PUBLIC_* env var.`);
  }
}

function resolveFactoryAddresses(): FactoryAddresses {
  return {
    governance: requiredAddress(FACTORY_ENV_VALUES.governance, FACTORY_ENV_KEYS.governance),
    verification: requiredAddress(FACTORY_ENV_VALUES.verification, FACTORY_ENV_KEYS.verification),
    economic: requiredAddress(FACTORY_ENV_VALUES.economic, FACTORY_ENV_KEYS.economic),
    commerce: requiredAddress(FACTORY_ENV_VALUES.commerce, FACTORY_ENV_KEYS.commerce),
    coordination: requiredAddress(FACTORY_ENV_VALUES.coordination, FACTORY_ENV_KEYS.coordination),
  };
}

function resolveFactoryAddressesFromPreflight(preflight: PreflightAssessment): FactoryAddresses {
  const governance = preflight.sharedInfra.governanceLayerFactory.address;
  const verification = preflight.sharedInfra.verificationLayerFactory.address;
  const economic = preflight.sharedInfra.economicLayerFactory.address;
  const commerce = preflight.sharedInfra.commerceLayerFactory.address;
  const coordination = preflight.sharedInfra.coordinationLayerFactory.address;

  if (!governance || !verification || !economic || !commerce || !coordination) {
    return resolveFactoryAddresses();
  }

  return {
    governance: governance as `0x${string}`,
    verification: verification as `0x${string}`,
    economic: economic as `0x${string}`,
    commerce: commerce as `0x${string}`,
    coordination: coordination as `0x${string}`,
  };
}

/**
 * The coordinator persisted with the session (the one that received ADMIN when the run deployed)
 * wins over the current env value, which can change between sessions.
 */
function resolveBootstrapCoordinatorAddress(persisted?: string): `0x${string}` | undefined {
  const value = persisted || (process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR ?? FACTORY_ENV_VALUES.bootstrapCoordinator);
  if (!value) {
    return undefined;
  }
  try {
    return getAddress(value) as `0x${string}`;
  } catch {
    return undefined;
  }
}

function resolveSharedInfra(preflight: PreflightAssessment): SharedInfra {
  const communityRegistry = preflight.sharedInfra.communityRegistry.address;
  const paramController = preflight.sharedInfra.paramController.address;

  if (!communityRegistry || !paramController) {
    throw new Error("Preflight did not provide required shared infra addresses for factory deploy.");
  }

  return {
    communityRegistry: communityRegistry as `0x${string}`,
    paramController: paramController as `0x${string}`,
  };
}

function parseAddresses(csv: string): `0x${string}`[] {
  return csv
    .split(",")
    .map((value) => value.trim())
    .filter(Boolean) as `0x${string}`[];
}

async function isUsableAccessManager(
  publicClient: PublicClient,
  candidate: `0x${string}`,
): Promise<boolean> {
  const bytecode = await publicClient.getBytecode({ address: candidate });
  if (!bytecode || bytecode === "0x") return false;

  try {
    await publicClient.readContract({
      address: candidate,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "ADMIN_ROLE",
    });
    return true;
  } catch {
    return false;
  }
}

const ACCESS_MANAGER_READY_RETRIES = 10;
const ACCESS_MANAGER_READY_DELAY_MS = 1200;
const FACTORY_DEPLOYMENT_READ_RETRIES = 8;
const FACTORY_DEPLOYMENT_READ_DELAY_MS = 1200;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function isZeroAddressNormalizationError(error: unknown): boolean {
  const message = String(error ?? "").toLowerCase();
  return message.includes("received zero address");
}

async function readFactoryDeploymentWithRetry<T>(
  publicClient: PublicClient,
  factoryAddress: `0x${string}`,
  factoryAbi: Abi,
  sender: `0x${string}`,
  normalize: (raw: unknown) => T,
  opts?: { retries?: number; delayMs?: number }
): Promise<T> {
  const retries = opts?.retries ?? FACTORY_DEPLOYMENT_READ_RETRIES;
  const delayMs = opts?.delayMs ?? FACTORY_DEPLOYMENT_READ_DELAY_MS;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      const raw = await publicClient.readContract({
        address: factoryAddress,
        abi: factoryAbi,
        functionName: "lastDeploymentByCaller",
        args: [sender],
      });
      return normalize(raw);
    } catch (error) {
      lastError = error;
      if (!isZeroAddressNormalizationError(error) || attempt === retries) {
        break;
      }
      await sleep(delayMs);
    }
  }

  throw lastError instanceof Error ? lastError : new Error(String(lastError));
}

async function readHasRoleWithRetry(
  publicClient: PublicClient,
  accessManager: `0x${string}`,
  role: bigint,
  account: `0x${string}`,
  opts?: { retries?: number; delayMs?: number }
): Promise<boolean> {
  const retries = opts?.retries ?? ACCESS_MANAGER_READY_RETRIES;
  const delayMs = opts?.delayMs ?? ACCESS_MANAGER_READY_DELAY_MS;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    const hasRole = ((await publicClient.readContract({
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "hasRole",
      args: [role, account]
    })) as readonly [boolean, number])[0];

    if (hasRole || attempt === retries) return hasRole;
    await sleep(delayMs);
  }

  return false;
}

async function readAccessManagerAdminRoleWithRetry(
  publicClient: PublicClient,
  accessManager: `0x${string}`,
  opts?: { retries?: number; delayMs?: number }
): Promise<bigint> {
  const retries = opts?.retries ?? ACCESS_MANAGER_READY_RETRIES;
  const delayMs = opts?.delayMs ?? ACCESS_MANAGER_READY_DELAY_MS;
  let lastError: unknown;

  for (let attempt = 0; attempt <= retries; attempt += 1) {
    try {
      return (await publicClient.readContract({
        address: accessManager,
        abi: SHIFT_ACCESS_MANAGER_ABI,
        functionName: "ADMIN_ROLE",
      })) as bigint;
    } catch (error) {
      lastError = error;

      if (attempt === retries) break;

      // Freshly deployed contracts can be temporarily unavailable on some RPC backends.
      await sleep(delayMs);
    }
  }

  const bytecode = await publicClient.getBytecode({ address: accessManager }).catch(() => undefined);
  const bytecodeState = !bytecode || bytecode === "0x" ? "no-code" : "has-code";
  throw new Error(
    `Invalid AccessManager at ${accessManager}. Failed reading ADMIN_ROLE after ${retries + 1} attempts (${bytecodeState}). Last error: ${String(lastError)}`
  );
}

async function initializeNonceCursor(
  publicClient: PublicClient,
  connectedAddress?: `0x${string}`
): Promise<bigint | undefined> {
  if (!connectedAddress || !FORCE_MANUAL_NONCE) {
    return undefined;
  }

  const pendingNonce = await publicClient.getTransactionCount({
    address: connectedAddress,
    blockTag: "pending",
  });
  return BigInt(pendingNonce);
}

/** The +20% margin never pushes a limit past the most gas the network takes in one transaction. */
function withGasMargin(publicClient: PublicClient, estimated: bigint): bigint {
  const padded = (estimated * 12n) / 10n;
  const ceiling = getMaxTxGas(publicClient.chain?.id ?? getDefaultChainId());
  return padded > ceiling ? ceiling : padded;
}

/** First line of an estimate failure that names the revert reason or the transport error. */
function estimateFailureReason(error: unknown): string {
  const record = error as { shortMessage?: unknown; message?: unknown } | undefined;
  const raw = String(record?.shortMessage ?? record?.message ?? error ?? "");
  return raw.split("\n")[0].trim() || "unknown error";
}

function isNoDataRevert(error: unknown): boolean {
  const raw = String((error as { message?: unknown } | undefined)?.message ?? error ?? "");
  return /returned no data|AbiFunctionNotFound|function selector was not recognized/i.test(raw);
}

/**
 * Gas for a contract write. Only the documented stale-RPC case (AccessManagedUnauthorized right after role
 * wiring, for bootstrapAccessAndRuntime/configureAccessManager) keeps a fixed fallback gas. Any other estimate
 * failure stops the step before signing, with the decoded reason in the message.
 */
async function resolveGasLimit(
  publicClient: PublicClient,
  args: {
    address: `0x${string}`;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  },
  account?: `0x${string}`,
): Promise<bigint> {
  try {
    const estimated = (await publicClient.estimateContractGas({
      ...args,
      account,
    } as never)) as bigint;
    return withGasMargin(publicClient, estimated);
  } catch (error) {
    const rawError = String(error ?? "");
    if (
      rawError.includes(ACCESS_MANAGED_UNAUTHORIZED_SELECTOR) ||
      rawError.includes("AccessManagedUnauthorized")
    ) {
      if (args.functionName === "bootstrapAccessAndRuntime" || args.functionName === "configureAccessManager") {
        // Public RPC nodes can return stale authorization state during estimation right after role wiring.
        // Send with fallback gas and let the receipt determine success/failure.
        return GAS_FALLBACK_BY_FUNCTION[args.functionName] ?? BASE_DEPLOY_FALLBACK_GAS;
      }
      throw new Error(
        `Unauthorized call for ${args.functionName}. Connected wallet lacks required AccessManager permission for this step.`
      );
    }

    if (isNoDataRevert(error)) {
      throw new Error(`Gas estimation failed for ${args.functionName}: function not found on ${args.address}.`);
    }
    throw new Error(`Gas estimation failed for ${args.functionName}: ${estimateFailureReason(error)}`);
  }
}

async function writeAndConfirm(
  writeContractAsync: WriteContractAsync,
  publicClient: PublicClient,
  txHashes: `0x${string}`[],
  args: {
    address: `0x${string}`;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  },
  account?: `0x${string}`,
  nonce?: bigint,
  onTxConfirmed?: (txHash: `0x${string}`) => void,
) {
  const gas = await resolveGasLimit(publicClient, args, account);
  const encodedData = (() => {
    try {
      return encodeFunctionData({
        abi: args.abi,
        functionName: args.functionName,
        args: args.args as readonly unknown[] | undefined,
      });
    } catch {
      return "<encode-failed>";
    }
  })();

  console.log("[DeployWizard] Wallet tx request", {
    kind: "contract-write",
    address: args.address,
    functionName: args.functionName,
    args: args.args,
    account,
    manualNonceMode: FORCE_MANUAL_NONCE,
    nonce: typeof nonce === "bigint" ? nonce.toString() : undefined,
    gas: gas.toString(),
    data: encodedData,
  });
  const hash = await writeContractAsync({ ...args, gas, nonce });
  const receipt = await publicClient.waitForTransactionReceipt({
    hash,
    confirmations: WIZARD_REQUIRED_CONFIRMATIONS,
    timeout: 300_000,
    retryCount: 24,
  });
  if (receipt.status !== "success") {
    throw new Error(`Transaction reverted for ${args.functionName} (${hash}).`);
  }
  txHashes.push(hash);
  onTxConfirmed?.(hash);
  return { hash, receipt };
}

type DeployContractAsync = (args: {
  abi: Abi;
  bytecode: `0x${string}`;
  args?: readonly unknown[];
  gas?: bigint;
  nonce?: bigint;
}) => Promise<`0x${string}`>;

async function resolveCreateGasLimit(
  publicClient: PublicClient,
  args: {
    abi: Abi;
    bytecode: `0x${string}`;
    args?: readonly unknown[];
  },
  account?: `0x${string}`,
): Promise<bigint> {
  try {
    const data = encodeDeployData({
      abi: args.abi,
      bytecode: args.bytecode,
      args: args.args,
    });
    const estimated = await publicClient.estimateGas({ account, data });
    return withGasMargin(publicClient, estimated);
  } catch (error) {
    throw new Error(`Gas estimation failed for contract deployment: ${estimateFailureReason(error)}`);
  }
}

async function deployAndConfirm(
  deployContractAsync: DeployContractAsync,
  publicClient: PublicClient,
  txHashes: `0x${string}`[],
  args: {
    abi: Abi;
    bytecode: `0x${string}`;
    args?: readonly unknown[];
  },
  account?: `0x${string}`,
  nonce?: bigint,
  onTxConfirmed?: (txHash: `0x${string}`) => void,
): Promise<`0x${string}`> {
  const gas = await resolveCreateGasLimit(publicClient, args, account);
  const encodedData = (() => {
    try {
      return encodeDeployData({
        abi: args.abi,
        bytecode: args.bytecode,
        args: args.args,
      });
    } catch {
      return "<encode-failed>";
    }
  })();

  console.log("[DeployWizard] Wallet tx request", {
    kind: "contract-deploy",
    account,
    manualNonceMode: FORCE_MANUAL_NONCE,
    nonce: typeof nonce === "bigint" ? nonce.toString() : undefined,
    gas: gas.toString(),
    bytecodeLength: args.bytecode.length,
    args: args.args,
    data: encodedData,
  });
  const hash = await deployContractAsync({ ...args, gas, nonce });
  const receipt = await publicClient.waitForTransactionReceipt({
    hash,
    confirmations: WIZARD_REQUIRED_CONFIRMATIONS,
    timeout: 300_000,
    retryCount: 24,
  });
  if (receipt.status !== "success") {
    throw new Error(`Contract deployment reverted (${hash}).`);
  }
  if (!receipt.contractAddress) {
    throw new Error(`Deployment receipt missing contractAddress (${hash}).`);
  }
  txHashes.push(hash);
  onTxConfirmed?.(hash);
  return receipt.contractAddress;
}

let factoryArtifactsPromise: Promise<{
  governanceAbi: Abi;
  verificationAbi: Abi;
  economicAbi: Abi;
  commerceAbi: Abi;
  coordinationAbi: Abi;
  creationCodes: {
    membershipToken: `0x${string}`;
    timelock: `0x${string}`;
    governor: `0x${string}`;
    verifierPowerToken: `0x${string}`;
    verifierElection: `0x${string}`;
    verifierManager: `0x${string}`;
    valuableActionRegistry: `0x${string}`;
    valuableActionSBT: `0x${string}`;
    engagements: `0x${string}`;
    positionManager: `0x${string}`;
    credentialManager: `0x${string}`;
    cohortRegistry: `0x${string}`;
    investmentCohortManager: `0x${string}`;
    revenueRouter: `0x${string}`;
    treasuryAdapter: `0x${string}`;
    investorApproval: `0x${string}`;
    commerceDisputes: `0x${string}`;
    marketplace: `0x${string}`;
    housingManager: `0x${string}`;
    projectFactory: `0x${string}`;
    storeCatalog: `0x${string}`;
    sbtPermissions: `0x${string}`;
    positionSanctions: `0x${string}`;
    requestHub: `0x${string}`;
    draftsManager: `0x${string}`;
    membershipInvites: `0x${string}`;
    workOffers: `0x${string}`;
    juryRandomness: `0x${string}`;
    shiftAccessManager: `0x${string}`;
  };
}> | null = null;

async function loadFactoryArtifacts() {
  if (!factoryArtifactsPromise) {
    factoryArtifactsPromise = (async () => {
      const [
        governanceFactory,
        verificationFactory,
        economicFactory,
        commerceFactory,
        coordinationFactory,
        membershipToken,
        timelock,
        governor,
        verifierPowerToken,
        verifierElection,
        verifierManager,
        valuableActionRegistry,
        valuableActionSBT,
        engagements,
        positionManager,
        credentialManager,
        cohortRegistry,
        investmentCohortManager,
        revenueRouter,
        treasuryAdapter,
        investorApproval,
        commerceDisputes,
        marketplace,
        housingManager,
        projectFactory,
        storeCatalog,
        sbtPermissions,
        positionSanctions,
        requestHub,
        draftsManager,
        membershipInvites,
        workOffers,
        juryRandomness,
        shiftAccessManager,
      ] = await Promise.all([
        import("./bundled-contracts/GovernanceLayerFactory.json"),
        import("./bundled-contracts/VerificationLayerFactory.json"),
        import("./bundled-contracts/EconomicLayerFactory.json"),
        import("./bundled-contracts/CommerceLayerFactory.json"),
        import("./bundled-contracts/CoordinationLayerFactory.json"),
        import("./bundled-contracts/MembershipTokenERC20Votes.json"),
        import("./bundled-contracts/ShiftTimelockController.json"),
        import("./bundled-contracts/ShiftGovernor.json"),
        import("./bundled-contracts/VerifierPowerToken1155.json"),
        import("./bundled-contracts/VerifierElection.json"),
        import("./bundled-contracts/VerifierManager.json"),
        import("./bundled-contracts/ValuableActionRegistry.json"),
        import("./bundled-contracts/ValuableActionSBT.json"),
        import("./bundled-contracts/Engagements.json"),
        import("./bundled-contracts/PositionManager.json"),
        import("./bundled-contracts/CredentialManager.json"),
        import("./bundled-contracts/CohortRegistry.json"),
        import("./bundled-contracts/InvestmentCohortManager.json"),
        import("./bundled-contracts/RevenueRouter.json"),
        import("./bundled-contracts/TreasuryAdapter.json"),
        import("./bundled-contracts/InvestorApproval.json"),
        import("./bundled-contracts/CommerceDisputes.json"),
        import("./bundled-contracts/Marketplace.json"),
        import("./bundled-contracts/HousingManager.json"),
        import("./bundled-contracts/ProjectFactory.json"),
        import("./bundled-contracts/StoreCatalog.json"),
        import("./bundled-contracts/SBTPermissions.json"),
        import("./bundled-contracts/PositionSanctions.json"),
        import("./bundled-contracts/RequestHub.json"),
        import("./bundled-contracts/DraftsManager.json"),
        import("./bundled-contracts/MembershipInvites.json"),
        import("./bundled-contracts/WorkOffers.json"),
        import("./bundled-contracts/JuryRandomness.json"),
        import("./bundled-contracts/ShiftAccessManager.json"),
      ]);

      return {
        governanceAbi: governanceFactory.abi as Abi,
        verificationAbi: verificationFactory.abi as Abi,
        economicAbi: economicFactory.abi as Abi,
        commerceAbi: commerceFactory.abi as Abi,
        coordinationAbi: coordinationFactory.abi as Abi,
        creationCodes: {
          membershipToken: membershipToken.bytecode as `0x${string}`,
          timelock: timelock.bytecode as `0x${string}`,
          governor: governor.bytecode as `0x${string}`,
          verifierPowerToken: verifierPowerToken.bytecode as `0x${string}`,
          verifierElection: verifierElection.bytecode as `0x${string}`,
          verifierManager: verifierManager.bytecode as `0x${string}`,
          valuableActionRegistry: valuableActionRegistry.bytecode as `0x${string}`,
          valuableActionSBT: valuableActionSBT.bytecode as `0x${string}`,
          engagements: engagements.bytecode as `0x${string}`,
          positionManager: positionManager.bytecode as `0x${string}`,
          credentialManager: credentialManager.bytecode as `0x${string}`,
          cohortRegistry: cohortRegistry.bytecode as `0x${string}`,
          investmentCohortManager: investmentCohortManager.bytecode as `0x${string}`,
          revenueRouter: revenueRouter.bytecode as `0x${string}`,
          treasuryAdapter: treasuryAdapter.bytecode as `0x${string}`,
          investorApproval: investorApproval.bytecode as `0x${string}`,
          commerceDisputes: commerceDisputes.bytecode as `0x${string}`,
          marketplace: marketplace.bytecode as `0x${string}`,
          housingManager: housingManager.bytecode as `0x${string}`,
          projectFactory: projectFactory.bytecode as `0x${string}`,
          storeCatalog: storeCatalog.bytecode as `0x${string}`,
          sbtPermissions: sbtPermissions.bytecode as `0x${string}`,
          positionSanctions: positionSanctions.bytecode as `0x${string}`,
          requestHub: requestHub.bytecode as `0x${string}`,
          draftsManager: draftsManager.bytecode as `0x${string}`,
          membershipInvites: membershipInvites.bytecode as `0x${string}`,
          workOffers: workOffers.bytecode as `0x${string}`,
          juryRandomness: juryRandomness.bytecode as `0x${string}`,
          shiftAccessManager: shiftAccessManager.bytecode as `0x${string}`,
        },
      };
    })();
  }

  return factoryArtifactsPromise;
}

let safeArtifactsPromise: Promise<{
  guard: { abi: Abi; bytecode: `0x${string}` };
  helper: { abi: Abi; bytecode: `0x${string}`; deployedBytecode: `0x${string}` };
}> | null = null;

async function loadSafeArtifacts() {
  if (!safeArtifactsPromise) {
    safeArtifactsPromise = (async () => {
      const [guard, helper] = await Promise.all([
        import("./bundled-contracts/TreasuryPolicyGuard.json"),
        import("./bundled-contracts/SafeHandoffHelper.json"),
      ]);
      return {
        guard: { abi: guard.abi as Abi, bytecode: guard.bytecode as `0x${string}` },
        helper: {
          abi: helper.abi as Abi,
          bytecode: helper.bytecode as `0x${string}`,
          deployedBytecode: (helper as unknown as { deployedBytecode: `0x${string}` }).deployedBytecode,
        },
      };
    })();
  }
  return safeArtifactsPromise;
}

/**
 * SHI-245/SHI-303: creates the community treasury Safe (and the SafeHandoffHelper the guard pins) BEFORE the stack is
 * deployed, because the economic layer, the registry and the access wiring all reference the treasury address.
 * Canonical Safe contracts are verified by code hash first, and an existing Safe is verified before reuse.
 */
async function executeProvisionTreasurySafe(
  params: {
    publicClient: PublicClient;
    writeContractAsync: WriteContractAsync;
    deployContractAsync?: DeployContractAsync;
    connectedAddress?: `0x${string}`;
  },
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<StepExecutionResult> {
  assertSafeFlowChainAllowed(context.chainId);
  if (context.config.allowEoaTreasury) return { txHashes: [] };
  if (!params.deployContractAsync) throw new Error("Wallet deploy client unavailable. Reconnect wallet and retry deployment.");
  const deployContractAsync = params.deployContractAsync;
  const txHashes: `0x${string}`[] = [];
  const { publicClient, writeContractAsync, connectedAddress } = params;
  const sender = requireAddressArg(connectedAddress ?? session.deployerAddress, "deployment sender");
  const sharedInfra = resolveSharedInfra(context.preflight);
  const constants = loadSafeConstants(context.chainId);
  const nextCommunityId = (await publicClient.readContract({
    address: sharedInfra.communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "nextCommunityId",
  })) as bigint;

  const nonceCursor = { next: await initializeNonceCursor(publicClient, connectedAddress) };
  const consumeNonce = () => {
    if (typeof nonceCursor.next !== "bigint") return undefined;
    const current = nonceCursor.next;
    nonceCursor.next += 1n;
    return current;
  };
  const deps: SafeStepDeps = {
    publicClient,
    connected: sender,
    write: async (action) => {
      await writeAndConfirm(writeContractAsync, publicClient, txHashes, action, connectedAddress, consumeNonce(), context.onTxConfirmed);
    },
    deploy: (action) => deployAndConfirm(deployContractAsync, publicClient, txHashes, action, connectedAddress, consumeNonce(), context.onTxConfirmed),
  };

  // A resumed run reuses the Safe it already created (the next community id has not moved if no registry write happened).
  const { safe } = await provisionTreasurySafeStep(deps, {
    infra: { safeL2: constants.safeL2, safeProxyFactory: constants.safeProxyFactory, fallbackHandler: constants.fallbackHandler },
    codeHashes: constants.codeHashes,
    communityId: nextCommunityId,
  });
  const artifacts = await loadSafeArtifacts();
  const { helper } = await ensureHandoffHelperStep(deps, {
    existing: session.deploymentAddresses?.safeHandoffHelper ?? constants.safeHandoffHelper,
    artifact: artifacts.helper,
  });
  const patch = { treasurySafe: safe, safeHandoffHelper: helper };
  context.onDeploymentAddresses?.(patch);
  return { txHashes };
}

async function executeDeployStackWithFactories(
  params: {
    publicClient: PublicClient;
    writeContractAsync: WriteContractAsync;
    deployContractAsync?: DeployContractAsync;
    connectedAddress?: `0x${string}`;
  },
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<StepExecutionResult> {
  const txHashes: `0x${string}`[] = [];
  const { publicClient, writeContractAsync, connectedAddress } = params;
  const sharedInfra = resolveSharedInfra(context.preflight);
  const factories = resolveFactoryAddressesFromPreflight(context.preflight);
  if (!params.deployContractAsync) {
    throw new Error("Wallet deploy client unavailable. Reconnect wallet and retry deployment.");
  }
  const artifacts = await loadFactoryArtifacts();
  let runAddresses: Partial<DeploymentRunAddresses> = {
    ...(session.deploymentAddresses ?? {}),
    communityRegistry: sharedInfra.communityRegistry,
    paramController: sharedInfra.paramController,
  };
  const publishAddresses = (patch: Partial<DeploymentRunAddresses>) => {
    runAddresses = {
      ...runAddresses,
      ...patch,
    };
    context.onDeploymentAddresses?.(patch);
  };

  const priorDeployStepTxHashes =
    session.steps.find((step) => step.key === "DEPLOY_STACK")?.txHashes ?? [];
  const hasPriorDeployProgress = priorDeployStepTxHashes.length > 0;

  const priorTouchedAddresses = new Set<string>();
  const priorContractDeployments: `0x${string}`[] = [];
  if (priorDeployStepTxHashes.length > 0) {
    for (const hash of priorDeployStepTxHashes) {
      try {
        const tx = await publicClient.getTransaction({ hash });
        if (tx.to) {
          priorTouchedAddresses.add(String(tx.to).toLowerCase());
        }
      } catch {
        // Ignore unavailable tx details and continue best-effort recovery.
      }

      try {
        const receipt = await publicClient.getTransactionReceipt({ hash });
        if (receipt.contractAddress && receipt.contractAddress !== ZERO_ADDRESS) {
          priorContractDeployments.push(receipt.contractAddress as `0x${string}`);
        }
      } catch {
        // Ignore unavailable receipts and continue best-effort recovery.
      }
    }
  }

  const wasAddressTouchedInPriorTx = (address: `0x${string}`): boolean =>
    priorTouchedAddresses.has(address.toLowerCase());

  let nextNonce: bigint | undefined;
  const sender = requireAddressArg(
    connectedAddress ?? session.deployerAddress,
    "deployment sender",
  );
  nextNonce = await initializeNonceCursor(publicClient, connectedAddress);
  const consumeNonce = () => {
    if (typeof nextNonce !== "bigint") return undefined;
    const current = nextNonce;
    nextNonce += 1n;
    return current;
  };

  let accessManager: `0x${string}`;
  let accessManagerFromPriorDeployProgress = false;
  const reuseAccessManager = hasPriorDeployProgress && hasAddresses(runAddresses, ["accessManager"])
    ? requireAddressArg(runAddresses.accessManager, "run.accessManager")
    : undefined;

  if (reuseAccessManager && (await isUsableAccessManager(publicClient, reuseAccessManager))) {
    accessManager = reuseAccessManager;
    accessManagerFromPriorDeployProgress = true;
    console.log("[DeployWizard] AccessManager selected from prior DEPLOY_STACK progress", {
      accessManager,
      hasPriorDeployProgress,
    });
  } else {
    let recoveredAccessManager: `0x${string}` | undefined;
    if (priorContractDeployments.length > 0) {
      for (const deployedAddress of priorContractDeployments) {
        if (await isUsableAccessManager(publicClient, deployedAddress)) {
          recoveredAccessManager = deployedAddress;
          break;
        }
      }
    }

    if (recoveredAccessManager) {
      console.log("[DeployWizard] Recovered AccessManager from prior DEPLOY_STACK tx receipts", {
        accessManager: recoveredAccessManager,
      });
      accessManager = recoveredAccessManager;
      accessManagerFromPriorDeployProgress = true;
      publishAddresses({ accessManager });
    } else {
    if (reuseAccessManager) {
      console.warn("[DeployWizard] Stored accessManager is not usable; redeploying", {
        storedAddress: reuseAccessManager,
      });
    }

    accessManager = await deployAndConfirm(
      params.deployContractAsync,
      publicClient,
      txHashes,
      {
        abi: SHIFT_ACCESS_MANAGER_ABI,
        bytecode: artifacts.creationCodes.shiftAccessManager,
        args: [sender],
      },
      connectedAddress,
      consumeNonce(),
      context.onTxConfirmed,
    );
    publishAddresses({ accessManager });
    if (hasPriorDeployProgress) {
      console.warn("[DeployWizard] Prior DEPLOY_STACK progress exists but AccessManager was freshly redeployed; skipping prior layer recovery to avoid mixed authorities", {
        accessManager,
      });
    }
    console.log("[DeployWizard] AccessManager deployed", {
      accessManager,
      source: "deploy-contract",
    });
    }
  }

  // Layers kept from before the interruption are useless once their id is taken: stop before paying for the rest.
  if (accessManagerFromPriorDeployProgress) {
    const builtId = await readBuiltCommunityId(publicClient, runAddresses, sharedInfra.communityRegistry);
    if (
      builtId !== undefined &&
      (await readCommunityIdStatus(publicClient, sharedInfra.communityRegistry, builtId)) === "taken"
    ) {
      throw new CommunityIdMismatchError(
        `the layers already deployed were built for community ${builtId}, but that community was registered before they could use it`,
      );
    }
  }

  const bootstrapCoordinator = resolveBootstrapCoordinatorAddress(session.bootstrapCoordinator);
  if (bootstrapCoordinator) {
    const coordinatorCode = await publicClient.getBytecode({ address: bootstrapCoordinator });
    if (coordinatorCode && coordinatorCode !== "0x") {
      const adminRole = await readAccessManagerAdminRoleWithRetry(publicClient, accessManager);

      const coordinatorHasAdmin = ((await publicClient.readContract({
        address: accessManager,
        abi: SHIFT_ACCESS_MANAGER_ABI,
        functionName: "hasRole",
        args: [adminRole, bootstrapCoordinator],
      })) as readonly [boolean, number])[0];

      if (!coordinatorHasAdmin) {
        await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
          address: accessManager,
          abi: SHIFT_ACCESS_MANAGER_ABI,
          functionName: "grantRole",
          args: [adminRole, bootstrapCoordinator, 0],
        }, connectedAddress, consumeNonce(), context.onTxConfirmed);
      }
    }
  }

  const nextCommunityId = (await publicClient.readContract({
    address: sharedInfra.communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "nextCommunityId",
  })) as bigint;

  console.log("[DeployWizard] AccessManager selected for layer deploy args", {
    accessManager,
    nextCommunityId: Number(nextCommunityId),
  });

  let governance:
    | {
      membershipToken: `0x${string}`;
      timelock: `0x${string}`;
      governor: `0x${string}`;
      countingMultiChoice: `0x${string}`;
    }
    | undefined;

  if (accessManagerFromPriorDeployProgress && hasAddresses(runAddresses, ["membershipToken", "timelock", "governor"])) {
    governance = {
      membershipToken: requireAddressArg(runAddresses.membershipToken, "run.membershipToken"),
      timelock: requireAddressArg(runAddresses.timelock, "run.timelock"),
      governor: requireAddressArg(runAddresses.governor, "run.governor"),
      countingMultiChoice: ZERO_ADDRESS as `0x${string}`,
    };
  } else {
    if (accessManagerFromPriorDeployProgress && wasAddressTouchedInPriorTx(factories.governance)) {
      try {
        governance = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.governance,
          artifacts.governanceAbi,
          sender,
          normalizeGovernanceDeployment
        );
        console.log("[DeployWizard] Recovered governance layer from prior factory deployment mapping", {
          membershipToken: governance.membershipToken,
          timelock: governance.timelock,
          governor: governance.governor,
        });
        publishAddresses({
          membershipToken: governance.membershipToken,
          timelock: governance.timelock,
          governor: governance.governor,
        });
      } catch {
        // Fall through to normal deploy path.
      }
    }

    if (!governance) {
    const governanceDeployResult = await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: factories.governance,
      abi: artifacts.governanceAbi,
      functionName: "deployLayer",
      args: [
        nextCommunityId,
        context.config.communityName,
        accessManager,
        // SHI-285: the membership token reads the voting-cap and quorum params from the shared ParamController
        sharedInfra.paramController,
        21600n,
        sender,
        artifacts.creationCodes.membershipToken,
        artifacts.creationCodes.timelock,
        artifacts.creationCodes.governor,
      ],
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);

    const fromEvent = decodeGovernanceDeploymentFromReceipt(
      artifacts.governanceAbi,
      governanceDeployResult.receipt as { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
    );
    if (fromEvent) {
      governance = fromEvent;
    } else {
      governance = await readFactoryDeploymentWithRetry(
        publicClient,
        factories.governance,
        artifacts.governanceAbi,
        sender,
        normalizeGovernanceDeployment
      );
    }
    publishAddresses({
      membershipToken: governance.membershipToken,
      timelock: governance.timelock,
      governor: governance.governor,
    });
    console.log("[DeployWizard] Governance layer deployed", {
      membershipToken: governance.membershipToken,
      timelock: governance.timelock,
      governor: governance.governor,
      countingMultiChoice: governance.countingMultiChoice,
    });
    }
  }

  let verification:
    | {
      verifierPowerToken: `0x${string}`;
      verifierElection: `0x${string}`;
      verifierManager: `0x${string}`;
      valuableActionRegistry: `0x${string}`;
      valuableActionSBT: `0x${string}`;
      engagements: `0x${string}`;
      positionManager: `0x${string}`;
      credentialManager: `0x${string}`;
    }
    | undefined;

  if (
    accessManagerFromPriorDeployProgress &&
    hasAddresses(runAddresses, [
      "verifierPowerToken",
      "verifierElection",
      "verifierManager",
      "valuableActionRegistry",
      "valuableActionSBT",
      "engagements",
      "positionManager",
      "credentialManager",
    ])
  ) {
    verification = {
      verifierPowerToken: requireAddressArg(runAddresses.verifierPowerToken, "run.verifierPowerToken"),
      verifierElection: requireAddressArg(runAddresses.verifierElection, "run.verifierElection"),
      verifierManager: requireAddressArg(runAddresses.verifierManager, "run.verifierManager"),
      valuableActionRegistry: requireAddressArg(runAddresses.valuableActionRegistry, "run.valuableActionRegistry"),
      valuableActionSBT: requireAddressArg(runAddresses.valuableActionSBT, "run.valuableActionSBT"),
      engagements: requireAddressArg(runAddresses.engagements, "run.engagements"),
      positionManager: requireAddressArg(runAddresses.positionManager, "run.positionManager"),
      credentialManager: requireAddressArg(runAddresses.credentialManager, "run.credentialManager"),
    };
  } else {
    if (accessManagerFromPriorDeployProgress && wasAddressTouchedInPriorTx(factories.verification)) {
      try {
        const remembered = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.verification,
          artifacts.verificationAbi,
          sender,
          normalizeVerificationDeployment
        );
        // The factory records the layer only in its second transaction. After an interruption between both it still
        // remembers the previous community of this wallet, whose modules answer to another AccessManager.
        const authority = await publicClient.readContract({
          address: remembered.valuableActionRegistry,
          abi: ACCESS_MANAGED_AUTHORITY_ABI,
          functionName: "authority",
        });
        if (String(authority).toLowerCase() !== accessManager.toLowerCase()) {
          throw new Error("The factory remembers a verification layer of another deployment.");
        }
        verification = remembered;
        console.log("[DeployWizard] Recovered verification layer from prior factory deployment mapping", {
          verifierPowerToken: verification.verifierPowerToken,
          verifierElection: verification.verifierElection,
          verifierManager: verification.verifierManager,
        });
        publishAddresses({
          verifierPowerToken: verification.verifierPowerToken,
          verifierElection: verification.verifierElection,
          verifierManager: verification.verifierManager,
          positionManager: verification.positionManager,
          credentialManager: verification.credentialManager,
          valuableActionRegistry: verification.valuableActionRegistry,
          valuableActionSBT: verification.valuableActionSBT,
          engagements: verification.engagements,
        });
      } catch {
        // Fall through to normal deploy path.
      }
    }

    if (!verification) {
    // The layer deploys in two transactions so each stays well under the EIP-7825 gas cap (see SHI-150).
    // The core addresses are published right away so a resume after the first transaction skips it.
    let core: VerificationCore | undefined;
    if (
      accessManagerFromPriorDeployProgress &&
      hasAddresses(runAddresses, [
        "verifierPowerToken",
        "verifierElection",
        "verifierManager",
        "valuableActionRegistry",
      ])
    ) {
      core = {
        verifierPowerToken: requireAddressArg(runAddresses.verifierPowerToken, "run.verifierPowerToken"),
        verifierElection: requireAddressArg(runAddresses.verifierElection, "run.verifierElection"),
        verifierManager: requireAddressArg(runAddresses.verifierManager, "run.verifierManager"),
        valuableActionRegistry: requireAddressArg(runAddresses.valuableActionRegistry, "run.valuableActionRegistry"),
      };
    } else {
      const coreResult = await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
        address: factories.verification,
        abi: artifacts.verificationAbi,
        functionName: "deployCore",
        args: [
          nextCommunityId,
          accessManager,
          sharedInfra.communityRegistry,
          governance.timelock,
          sharedInfra.paramController,
          "ipfs://shift/vpt",
          artifacts.creationCodes.verifierPowerToken,
          artifacts.creationCodes.verifierElection,
          artifacts.creationCodes.verifierManager,
          artifacts.creationCodes.valuableActionRegistry,
        ],
      }, connectedAddress, consumeNonce(), context.onTxConfirmed);
      const decodedCore = decodeVerificationCoreFromReceipt(
        artifacts.verificationAbi,
        coreResult.receipt as { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
      );
      if (!decodedCore) {
        throw new Error("Verification core deployment did not emit VerificationCoreDeployed.");
      }
      core = decodedCore;
      publishAddresses({ ...core });
    }

    const verificationDeployResult = await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: factories.verification,
      abi: artifacts.verificationAbi,
      functionName: "deployOperations",
      args: [
        nextCommunityId,
        accessManager,
        governance.membershipToken,
        core,
        artifacts.creationCodes.valuableActionSBT,
        artifacts.creationCodes.engagements,
        artifacts.creationCodes.positionManager,
        artifacts.creationCodes.credentialManager,
      ],
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);

    const fromEvent = decodeVerificationDeploymentFromReceipt(
      artifacts.verificationAbi,
      verificationDeployResult.receipt as { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
    );
    if (fromEvent) {
      verification = fromEvent;
    } else {
      verification = await readFactoryDeploymentWithRetry(
        publicClient,
        factories.verification,
        artifacts.verificationAbi,
        sender,
        normalizeVerificationDeployment
      );
    }
    publishAddresses({
      verifierPowerToken: verification.verifierPowerToken,
      verifierElection: verification.verifierElection,
      verifierManager: verification.verifierManager,
      positionManager: verification.positionManager,
      credentialManager: verification.credentialManager,
      valuableActionRegistry: verification.valuableActionRegistry,
      valuableActionSBT: verification.valuableActionSBT,
      engagements: verification.engagements,
    });
    console.log("[DeployWizard] Verification layer deployed", {
      verifierPowerToken: verification.verifierPowerToken,
      verifierElection: verification.verifierElection,
      verifierManager: verification.verifierManager,
      valuableActionRegistry: verification.valuableActionRegistry,
      valuableActionSBT: verification.valuableActionSBT,
      engagements: verification.engagements,
      positionManager: verification.positionManager,
      credentialManager: verification.credentialManager,
    });
    }
  }

  const supportedTokens = parseAddresses(context.config.supportedTokensCsv);
  const treasuryStableToken = requireAddressArg(
    supportedTokens[0] ?? context.config.treasuryStableToken,
    "treasury stable token",
  );
  const treasuryVault = resolveTreasuryVault(runAddresses, context);

  let economic:
    | {
      cohortRegistry: `0x${string}`;
      investmentCohortManager: `0x${string}`;
      revenueRouter: `0x${string}`;
      treasuryAdapter: `0x${string}`;
      investorApproval: `0x${string}`;
    }
    | undefined;

  if (
    accessManagerFromPriorDeployProgress &&
    hasAddresses(runAddresses, ["cohortRegistry", "investmentCohortManager", "revenueRouter", "treasuryAdapter", "investorApproval"])
  ) {
    economic = {
      cohortRegistry: requireAddressArg(runAddresses.cohortRegistry, "run.cohortRegistry"),
      investmentCohortManager: requireAddressArg(runAddresses.investmentCohortManager, "run.investmentCohortManager"),
      revenueRouter: requireAddressArg(runAddresses.revenueRouter, "run.revenueRouter"),
      treasuryAdapter: requireAddressArg(runAddresses.treasuryAdapter, "run.treasuryAdapter"),
      investorApproval: requireAddressArg(runAddresses.investorApproval, "run.investorApproval"),
    };
  } else {
    if (accessManagerFromPriorDeployProgress && wasAddressTouchedInPriorTx(factories.economic)) {
      try {
        economic = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.economic,
          artifacts.economicAbi,
          sender,
          normalizeEconomicDeployment
        );
        console.log("[DeployWizard] Recovered economic layer from prior factory deployment mapping", {
          revenueRouter: economic.revenueRouter,
          treasuryAdapter: economic.treasuryAdapter,
        });
        publishAddresses({
          cohortRegistry: economic.cohortRegistry,
          investmentCohortManager: economic.investmentCohortManager,
          revenueRouter: economic.revenueRouter,
          treasuryAdapter: economic.treasuryAdapter,
          investorApproval: economic.investorApproval,
        });
      } catch {
        // Fall through to normal deploy path.
      }
    }

    if (!economic) {
    const economicDeployResult = await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: factories.economic,
      abi: artifacts.economicAbi,
      functionName: "deployLayer",
      args: [
        nextCommunityId,
        accessManager,
        sharedInfra.paramController,
        sharedInfra.communityRegistry,
        verification.valuableActionRegistry,
        verification.valuableActionSBT,
        treasuryStableToken,
        treasuryVault,
        artifacts.creationCodes.cohortRegistry,
        artifacts.creationCodes.investmentCohortManager,
        artifacts.creationCodes.revenueRouter,
        artifacts.creationCodes.treasuryAdapter,
        artifacts.creationCodes.investorApproval,
      ],
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);

    const fromEvent = decodeEconomicDeploymentFromReceipt(
      artifacts.economicAbi,
      economicDeployResult.receipt as { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
    );
    if (fromEvent) {
      economic = fromEvent;
    } else {
      economic = await readFactoryDeploymentWithRetry(
        publicClient,
        factories.economic,
        artifacts.economicAbi,
        sender,
        normalizeEconomicDeployment
      );
    }
    publishAddresses({
      cohortRegistry: economic.cohortRegistry,
      investmentCohortManager: economic.investmentCohortManager,
      revenueRouter: economic.revenueRouter,
      treasuryAdapter: economic.treasuryAdapter,
      investorApproval: economic.investorApproval,
    });
    console.log("[DeployWizard] Economic layer deployed", {
      cohortRegistry: economic.cohortRegistry,
      investmentCohortManager: economic.investmentCohortManager,
      revenueRouter: economic.revenueRouter,
      treasuryAdapter: economic.treasuryAdapter,
      investorApproval: economic.investorApproval,
    });
    }
  }

  let commerce:
    | {
      commerceDisputes: `0x${string}`;
      marketplace: `0x${string}`;
      housingManager: `0x${string}`;
      projectFactory: `0x${string}`;
      storeCatalog: `0x${string}`;
      sbtPermissions: `0x${string}`;
      positionSanctions: `0x${string}`;
    }
    | undefined;

  if (
    accessManagerFromPriorDeployProgress &&
    hasAddresses(runAddresses, [
      "commerceDisputes",
      "marketplace",
      "housingManager",
      "projectFactory",
      "storeCatalog",
      "sbtPermissions",
      "positionSanctions",
    ])
  ) {
    commerce = {
      commerceDisputes: requireAddressArg(runAddresses.commerceDisputes, "run.commerceDisputes"),
      marketplace: requireAddressArg(runAddresses.marketplace, "run.marketplace"),
      housingManager: requireAddressArg(runAddresses.housingManager, "run.housingManager"),
      projectFactory: requireAddressArg(runAddresses.projectFactory, "run.projectFactory"),
      storeCatalog: requireAddressArg(runAddresses.storeCatalog, "run.storeCatalog"),
      sbtPermissions: requireAddressArg(runAddresses.sbtPermissions, "run.sbtPermissions"),
      positionSanctions: requireAddressArg(runAddresses.positionSanctions, "run.positionSanctions"),
    };
  } else {
    if (accessManagerFromPriorDeployProgress && wasAddressTouchedInPriorTx(factories.commerce)) {
      try {
        commerce = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.commerce,
          artifacts.commerceAbi,
          sender,
          normalizeCommerceDeployment
        );
        console.log("[DeployWizard] Recovered commerce layer from prior factory deployment mapping", {
          marketplace: commerce.marketplace,
        });
        publishAddresses({ marketplace: commerce.marketplace });
        publishAddresses({
          commerceDisputes: commerce.commerceDisputes,
          housingManager: commerce.housingManager,
          projectFactory: commerce.projectFactory,
          storeCatalog: commerce.storeCatalog,
          sbtPermissions: commerce.sbtPermissions,
          positionSanctions: commerce.positionSanctions,
        });
      } catch {
        // Fall through to normal deploy path.
      }
    }

    if (!commerce) {
    const commerceDeployResult = await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: factories.commerce,
      abi: artifacts.commerceAbi,
      functionName: "deployLayer",
      args: [
        nextCommunityId,
        accessManager,
        treasuryStableToken,
        economic.revenueRouter,
        verification.valuableActionSBT,
        sharedInfra.paramController,
        artifacts.creationCodes.commerceDisputes,
        artifacts.creationCodes.marketplace,
        artifacts.creationCodes.housingManager,
        artifacts.creationCodes.projectFactory,
        artifacts.creationCodes.storeCatalog,
        artifacts.creationCodes.sbtPermissions,
        artifacts.creationCodes.positionSanctions,
      ],
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);

    const fromEvent = decodeCommerceDeploymentFromReceipt(
      artifacts.commerceAbi,
      commerceDeployResult.receipt as { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
    );
    if (fromEvent) {
      commerce = fromEvent;
    } else {
      commerce = await readFactoryDeploymentWithRetry(
        publicClient,
        factories.commerce,
        artifacts.commerceAbi,
        sender,
        normalizeCommerceDeployment
      );
    }
    publishAddresses({
      commerceDisputes: commerce.commerceDisputes,
      marketplace: commerce.marketplace,
      housingManager: commerce.housingManager,
      projectFactory: commerce.projectFactory,
      storeCatalog: commerce.storeCatalog,
      sbtPermissions: commerce.sbtPermissions,
      positionSanctions: commerce.positionSanctions,
    });
    console.log("[DeployWizard] Commerce layer deployed", {
      commerceDisputes: commerce.commerceDisputes,
      marketplace: commerce.marketplace,
      housingManager: commerce.housingManager,
      projectFactory: commerce.projectFactory,
      storeCatalog: commerce.storeCatalog,
      sbtPermissions: commerce.sbtPermissions,
      positionSanctions: commerce.positionSanctions,
    });
    }
  }

  let coordination:
    | {
      requestHub: `0x${string}`;
      draftsManager: `0x${string}`;
      membershipInvites: `0x${string}`;
      workOffers: `0x${string}`;
      juryRandomness: `0x${string}`;
    }
    | undefined;

  if (
    accessManagerFromPriorDeployProgress &&
    hasAddresses(runAddresses, ["requestHub", "draftsManager", "membershipInvites", "workOffers", "juryRandomness"])
  ) {
    coordination = {
      requestHub: requireAddressArg(runAddresses.requestHub, "run.requestHub"),
      draftsManager: requireAddressArg(runAddresses.draftsManager, "run.draftsManager"),
      membershipInvites: requireAddressArg(runAddresses.membershipInvites, "run.membershipInvites"),
      workOffers: requireAddressArg(runAddresses.workOffers, "run.workOffers"),
      juryRandomness: requireAddressArg(runAddresses.juryRandomness, "run.juryRandomness"),
    };
  } else {
    if (accessManagerFromPriorDeployProgress && wasAddressTouchedInPriorTx(factories.coordination)) {
      try {
        coordination = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.coordination,
          artifacts.coordinationAbi,
          sender,
          normalizeCoordinationDeployment
        );
        console.log("[DeployWizard] Recovered coordination layer from prior factory deployment mapping", {
          requestHub: coordination.requestHub,
          draftsManager: coordination.draftsManager,
        });
        publishAddresses({
          requestHub: coordination.requestHub,
          draftsManager: coordination.draftsManager,
          membershipInvites: coordination.membershipInvites,
          workOffers: coordination.workOffers,
          juryRandomness: coordination.juryRandomness,
        });
      } catch {
        // Fall through to normal deploy path.
      }
    }

    if (!coordination) {
    const juryNetwork = await requireJuryVrfNetwork(publicClient, context.chainId);
    const coordinationDeployResult = await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: factories.coordination,
      abi: artifacts.coordinationAbi,
      functionName: "deployLayer",
      args: [
        nextCommunityId,
        sharedInfra.communityRegistry,
        governance.governor,
        accessManager,
        verification.credentialManager,
        sharedInfra.paramController,
        commerce.sbtPermissions,
        artifacts.creationCodes.requestHub,
        artifacts.creationCodes.draftsManager,
        artifacts.creationCodes.membershipInvites,
        artifacts.creationCodes.workOffers,
        {
          creationCode: artifacts.creationCodes.juryRandomness,
          wrapper: juryNetwork.wrapper,
          confirmations: juryNetwork.confirmations,
        },
      ],
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);

    const fromEvent = decodeCoordinationDeploymentFromReceipt(
      artifacts.coordinationAbi,
      coordinationDeployResult.receipt as { logs?: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> },
    );
    if (fromEvent) {
      coordination = fromEvent;
    } else {
      coordination = await readFactoryDeploymentWithRetry(
        publicClient,
        factories.coordination,
        artifacts.coordinationAbi,
        sender,
        normalizeCoordinationDeployment
      );
    }
    publishAddresses({
      requestHub: coordination.requestHub,
      draftsManager: coordination.draftsManager,
      membershipInvites: coordination.membershipInvites,
      workOffers: coordination.workOffers,
      juryRandomness: coordination.juryRandomness,
    });
    console.log("[DeployWizard] Coordination layer deployed", {
      requestHub: coordination.requestHub,
      draftsManager: coordination.draftsManager,
      membershipInvites: coordination.membershipInvites,
      workOffers: coordination.workOffers,
      juryRandomness: coordination.juryRandomness,
    });
    }
  }

  const deploymentAddresses: DeploymentRunAddresses = {
    communityRegistry: sharedInfra.communityRegistry,
    paramController: sharedInfra.paramController,
    accessManager,
    membershipToken: governance.membershipToken,
    governor: governance.governor,
    timelock: governance.timelock,
    requestHub: coordination.requestHub,
    draftsManager: coordination.draftsManager,
    membershipInvites: coordination.membershipInvites,
    workOffers: coordination.workOffers,
    juryRandomness: coordination.juryRandomness,
    engagements: verification.engagements,
    positionManager: verification.positionManager,
    credentialManager: verification.credentialManager,
    valuableActionRegistry: verification.valuableActionRegistry,
    verifierPowerToken: verification.verifierPowerToken,
    verifierElection: verification.verifierElection,
    verifierManager: verification.verifierManager,
    valuableActionSBT: verification.valuableActionSBT,
    cohortRegistry: economic.cohortRegistry,
    investmentCohortManager: economic.investmentCohortManager,
    treasuryAdapter: economic.treasuryAdapter,
    revenueRouter: economic.revenueRouter,
    investorApproval: economic.investorApproval,
    commerceDisputes: commerce.commerceDisputes,
    marketplace: commerce.marketplace,
    housingManager: commerce.housingManager,
    projectFactory: commerce.projectFactory,
    storeCatalog: commerce.storeCatalog,
    sbtPermissions: commerce.sbtPermissions,
    positionSanctions: commerce.positionSanctions,
  };
  publishAddresses(deploymentAddresses);

  return {
    txHashes,
    // keep what earlier steps published (treasury Safe, handoff helper) next to the layer addresses
    deploymentAddresses: { ...runAddresses, ...deploymentAddresses },
  };
}

function buildModulePayload(
  runAddresses: DeploymentRunAddresses,
  treasuryVault: `0x${string}`,
): Record<string, `0x${string}`> {
  return {
    accessManager: runAddresses.accessManager,
    membershipToken: runAddresses.membershipToken ?? ZERO_ADDRESS,
    governor: runAddresses.governor,
    timelock: runAddresses.timelock,
    countingMultiChoice: runAddresses.countingMultiChoice ?? ZERO_ADDRESS,
    requestHub: runAddresses.requestHub,
    draftsManager: runAddresses.draftsManager,
    engagementsManager: runAddresses.engagements,
    valuableActionRegistry: runAddresses.valuableActionRegistry,
    verifierPowerToken: runAddresses.verifierPowerToken,
    verifierElection: runAddresses.verifierElection,
    verifierManager: runAddresses.verifierManager,
    valuableActionSBT: runAddresses.valuableActionSBT,
    positionManager: runAddresses.positionManager ?? ZERO_ADDRESS,
    credentialManager: runAddresses.credentialManager ?? ZERO_ADDRESS,
    cohortRegistry: runAddresses.cohortRegistry ?? ZERO_ADDRESS,
    investmentCohortManager: runAddresses.investmentCohortManager ?? ZERO_ADDRESS,
    revenueRouter: runAddresses.revenueRouter,
    treasuryVault,
    treasuryAdapter: runAddresses.treasuryAdapter,
    paramController: runAddresses.paramController,
    commerceDisputes: runAddresses.commerceDisputes ?? ZERO_ADDRESS,
    marketplace: runAddresses.marketplace,
    housingManager: runAddresses.housingManager ?? ZERO_ADDRESS,
    projectFactory: runAddresses.projectFactory ?? ZERO_ADDRESS,
    storeCatalog: runAddresses.storeCatalog ?? ZERO_ADDRESS,
    sbtPermissions: runAddresses.sbtPermissions ?? ZERO_ADDRESS,
    positionSanctions: runAddresses.positionSanctions ?? ZERO_ADDRESS,
  };
}

async function registerAndWireCommunity(
  params: {
    publicClient: PublicClient;
    writeContractAsync: WriteContractAsync;
    connectedAddress?: `0x${string}`;
  },
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<StepExecutionResult> {
  const txHashes: `0x${string}`[] = [];
  const { publicClient, writeContractAsync, connectedAddress } = params;
  const sharedInfra = resolveSharedInfra(context.preflight);
  const runAddresses = session.deploymentAddresses;

  const decodeCommunityIdFromReceipt = (receipt: { logs?: unknown }): number | null => {
    const logs = Array.isArray((receipt as { logs?: unknown }).logs)
      ? ((receipt as { logs: Array<{ data: `0x${string}`; topics: readonly `0x${string}`[] }> }).logs)
      : [];
    for (const rawLog of logs) {
      try {
        const decoded = decodeEventLog({
          abi: COMMUNITY_REGISTRY_ABI,
          data: rawLog.data,
          topics: rawLog.topics as [`0x${string}`, ...`0x${string}`[]],
        });
        if (decoded.eventName === "CommunityRegistered") {
          return Number((decoded.args as unknown as { communityId: bigint }).communityId);
        }
      } catch {
        // Ignore unrelated logs.
      }
    }
    return null;
  };

  if (!runAddresses) {
    throw new Error("DEPLOY_STACK must complete before wiring. Missing run-scoped deployment addresses.");
  }

  const treasuryVault = resolveTreasuryVault(runAddresses, context);
  const modulePayload = buildModulePayload(runAddresses, treasuryVault);

  // The modules keep the community id they were built with, so that is the only id this run may use: never the one of
  // the session, nor whatever a new registration would get.
  const builtId = await readBuiltCommunityId(publicClient, runAddresses, sharedInfra.communityRegistry);
  if (builtId === undefined) {
    throw new Error("DEPLOY_STACK must complete before wiring. Missing run-scoped deployment addresses.");
  }
  const requireOwnCommunity = () =>
    requireCommunityOfThisRun(publicClient, {
      communityRegistry: sharedInfra.communityRegistry,
      communityId: builtId,
      deployer: requireAddressArg(connectedAddress ?? session.deployerAddress, "deployment sender"),
      modules: modulePayload,
    });

  // Resume idempotency: if bootstrapCommunity already succeeded in this step, do not submit it again.
  const priorHashes = session.steps.find((step) => step.key === "CONFIGURE_ACCESS_PERMISSIONS")?.txHashes ?? [];
  for (const hash of priorHashes) {
    try {
      const receipt = await publicClient.getTransactionReceipt({ hash });
      if (decodeCommunityIdFromReceipt(receipt as { logs?: unknown }) === Number(builtId)) {
        return { txHashes, communityId: Number(builtId) };
      }
    } catch {
      // An unavailable receipt is handled below: nothing is sent without a confirmed community id.
    }
  }

  if ((await readCommunityIdStatus(publicClient, sharedInfra.communityRegistry, builtId)) === "taken") {
    // The registration may be ours with its receipt lost before the hash was saved.
    await requireOwnCommunity();
    return { txHashes, communityId: Number(builtId) };
  }
  if (priorHashes.length > 0) {
    throw new Error(
      "Cannot confirm which community this deployment registered: the registration receipt is unavailable or has no CommunityRegistered event. Retry once the transaction receipt can be read; nothing was sent.",
    );
  }

  let nextNonce: bigint | undefined;
  nextNonce = await initializeNonceCursor(publicClient, connectedAddress);
  const consumeNonce = () => {
    if (typeof nextNonce !== "bigint") return undefined;
    const current = nextNonce;
    nextNonce += 1n;
    return current;
  };

  // The Governor deployed in the previous step is the source of its own voting times, in seconds (SHI-347).
  const [votingDelay, votingPeriod] = await Promise.all([
    publicClient.readContract({ address: runAddresses.governor, abi: SHIFT_GOVERNOR_ABI, functionName: "votingDelay" }),
    publicClient.readContract({ address: runAddresses.governor, abi: SHIFT_GOVERNOR_ABI, functionName: "votingPeriod" }),
  ]);

  const bootstrapCall = {
    address: sharedInfra.communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "bootstrapCommunity",
    args: [
      context.config.communityName,
      context.config.communityDescription,
      context.config.communityMetadataUri,
      0n,
      {
        verifierPanelSize: 5n,
        verifierMin: 3n,
        maxPanelsPerEpoch: 20n,
        useVPTWeighting: true,
        maxWeightPerVerifier: 1000n,
        cooldownAfterFraud: 86400n,
        debateWindow: BigInt(votingDelay as bigint),
        voteWindow: BigInt(votingPeriod as bigint),
        executionDelay: 21600n,
        // SHI-333: investor cap and work/treasury split (wizard defaults 50% and 50/50; governance can change them).
        ...resolveRevenuePolicy(context.config),
      },
      modulePayload,
    ],
  };

  // Simulate first so a revert surfaces the node's real reason and nothing is sent.
  const simulated = (await publicClient.simulateContract({ ...bootstrapCall, account: connectedAddress } as never)) as {
    result?: unknown;
  };
  if (typeof simulated?.result === "bigint" && simulated.result !== builtId) {
    await requireOwnCommunity();
    return { txHashes, communityId: Number(builtId) };
  }

  const bootstrapResult = await writeAndConfirm(writeContractAsync, publicClient, txHashes, bootstrapCall, connectedAddress, consumeNonce(), context.onTxConfirmed);

  // The id comes only from this transaction's own CommunityRegistered event: another community may have registered
  // between the simulation and this transaction.
  const registeredCommunityId = decodeCommunityIdFromReceipt(bootstrapResult.receipt as { logs?: unknown });
  if (!registeredCommunityId || registeredCommunityId <= 0) {
    throw new Error(
      "Cannot confirm which community this deployment registered: the registration receipt has no CommunityRegistered event. Retry once the transaction receipt can be read.",
    );
  }

  // Race lost. Nothing else has been sent yet, so no role or money can reach modules that serve another community.
  if (registeredCommunityId !== Number(builtId)) await requireOwnCommunity();

  return { txHashes, communityId: Number(builtId) };
}

async function executeConfigureAccessPermissions(
  params: {
    publicClient: PublicClient;
    writeContractAsync: WriteContractAsync;
    deployContractAsync?: DeployContractAsync;
    connectedAddress?: `0x${string}`;
  },
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<StepExecutionResult> {
  const txHashes: `0x${string}`[] = [];
  const { publicClient, writeContractAsync, connectedAddress } = params;
  const communityId = session.communityId;
  if (!communityId) {
    throw new Error("Cannot configure access permissions without a registered community ID.");
  }

  console.log("[DeployWizard] Configure step detail", {
    communityId,
    note: "bootstrapCommunity sets registry/policy/module wiring; bootstrapAccessAndRuntime applies access + runtime initialization in one coordinator transaction.",
  });

  const runAddresses = requireRunScopedAddresses(session);
  const hydratedRunAddresses = await (async () => {
    const sender = requireAddressArg(connectedAddress ?? session.deployerAddress, "deployment sender");
    const factories = resolveFactoryAddressesFromPreflight(context.preflight);
    const artifacts = await loadFactoryArtifacts();
    let nextAddresses: DeploymentRunAddresses = { ...runAddresses };

    const needsVerificationHydration = [
      nextAddresses.verifierPowerToken,
      nextAddresses.verifierElection,
      nextAddresses.verifierManager,
      nextAddresses.valuableActionRegistry,
      nextAddresses.valuableActionSBT,
      nextAddresses.engagements,
      nextAddresses.positionManager,
      nextAddresses.credentialManager,
    ].some((value) => !isNonZeroAddress(value));

    if (needsVerificationHydration) {
      try {
        const verification = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.verification,
          artifacts.verificationAbi,
          sender,
          normalizeVerificationDeployment
        );
        const patch: Partial<DeploymentRunAddresses> = {
          verifierPowerToken: verification.verifierPowerToken,
          verifierElection: verification.verifierElection,
          verifierManager: verification.verifierManager,
          valuableActionRegistry: verification.valuableActionRegistry,
          valuableActionSBT: verification.valuableActionSBT,
          engagements: verification.engagements,
          positionManager: verification.positionManager,
          credentialManager: verification.credentialManager,
        };
        nextAddresses = { ...nextAddresses, ...patch };
        context.onDeploymentAddresses?.(patch);
        console.log("[DeployWizard] Hydrated verification addresses for configure step", patch);
      } catch (error) {
        console.warn("[DeployWizard] Unable to hydrate verification addresses for configure step", {
          error: String(error),
        });
      }
    }

    const needsEconomicHydration = [
      nextAddresses.cohortRegistry,
      nextAddresses.investmentCohortManager,
      nextAddresses.revenueRouter,
      nextAddresses.treasuryAdapter,
      nextAddresses.investorApproval,
    ].some((value) => !isNonZeroAddress(value));

    if (needsEconomicHydration) {
      try {
        const economic = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.economic,
          artifacts.economicAbi,
          sender,
          normalizeEconomicDeployment
        );
        const patch: Partial<DeploymentRunAddresses> = {
          cohortRegistry: economic.cohortRegistry,
          investmentCohortManager: economic.investmentCohortManager,
          revenueRouter: economic.revenueRouter,
          treasuryAdapter: economic.treasuryAdapter,
          investorApproval: economic.investorApproval,
        };
        nextAddresses = { ...nextAddresses, ...patch };
        context.onDeploymentAddresses?.(patch);
        console.log("[DeployWizard] Hydrated economic addresses for configure step", patch);
      } catch (error) {
        console.warn("[DeployWizard] Unable to hydrate economic addresses for configure step", {
          error: String(error),
        });
      }
    }

    const needsCommerceHydration = [
      nextAddresses.commerceDisputes,
      nextAddresses.marketplace,
      nextAddresses.housingManager,
      nextAddresses.storeCatalog,
      nextAddresses.sbtPermissions,
      nextAddresses.positionSanctions,
    ].some((value) => !isNonZeroAddress(value));

    if (needsCommerceHydration) {
      try {
        const commerce = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.commerce,
          artifacts.commerceAbi,
          sender,
          normalizeCommerceDeployment
        );
        const patch: Partial<DeploymentRunAddresses> = {
          commerceDisputes: commerce.commerceDisputes,
          marketplace: commerce.marketplace,
          housingManager: commerce.housingManager,
          storeCatalog: commerce.storeCatalog,
          sbtPermissions: commerce.sbtPermissions,
          positionSanctions: commerce.positionSanctions,
        };
        nextAddresses = { ...nextAddresses, ...patch };
        context.onDeploymentAddresses?.(patch);
        console.log("[DeployWizard] Hydrated commerce addresses for configure step", patch);
      } catch (error) {
        console.warn("[DeployWizard] Unable to hydrate commerce addresses for configure step", {
          error: String(error),
        });
      }
    }

    const needsCoordinationHydration = [nextAddresses.membershipInvites, nextAddresses.workOffers, nextAddresses.juryRandomness].some(
      (value) => !isNonZeroAddress(value)
    );

    if (needsCoordinationHydration) {
      try {
        const coordination = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.coordination,
          artifacts.coordinationAbi,
          sender,
          normalizeCoordinationDeployment
        );
        const patch: Partial<DeploymentRunAddresses> = {
          requestHub: coordination.requestHub,
          draftsManager: coordination.draftsManager,
          membershipInvites: coordination.membershipInvites,
          workOffers: coordination.workOffers,
          juryRandomness: coordination.juryRandomness,
        };
        nextAddresses = { ...nextAddresses, ...patch };
        context.onDeploymentAddresses?.(patch);
        console.log("[DeployWizard] Hydrated coordination addresses for configure step", patch);
      } catch (error) {
        console.warn("[DeployWizard] Unable to hydrate coordination addresses for configure step", {
          error: String(error),
        });
      }
    }

    const needsGovernanceHydration = [
      nextAddresses.membershipToken,
      nextAddresses.governor,
      nextAddresses.timelock,
    ].some((value) => !isNonZeroAddress(value));

    if (needsGovernanceHydration) {
      try {
        const governance = await readFactoryDeploymentWithRetry(
          publicClient,
          factories.governance,
          artifacts.governanceAbi,
          sender,
          normalizeGovernanceDeployment
        );
        const patch: Partial<DeploymentRunAddresses> = {
          membershipToken: governance.membershipToken,
          governor: governance.governor,
          timelock: governance.timelock,
        };
        nextAddresses = { ...nextAddresses, ...patch };
        context.onDeploymentAddresses?.(patch);
        console.log("[DeployWizard] Hydrated governance addresses for configure step", patch);
      } catch (error) {
        console.warn("[DeployWizard] Unable to hydrate governance addresses for configure step", {
          error: String(error),
        });
      }
    }

    return nextAddresses;
  })();
  // Again after the registration, now with every recovered address and before any role or money moves.
  assertBindings(
    await readCommunityBindings(publicClient, hydratedRunAddresses),
    BigInt(communityId),
    resolveSharedInfra(context.preflight).communityRegistry,
  );
  const positionManager = requireAddressArg(hydratedRunAddresses.positionManager, "run.positionManager");
  const verifierManager = hydratedRunAddresses.verifierManager;
  const engagements = hydratedRunAddresses.engagements;
  const credentialManager = requireAddressArg(hydratedRunAddresses.credentialManager, "run.credentialManager");
  const cohortRegistry = requireAddressArg(hydratedRunAddresses.cohortRegistry, "run.cohortRegistry");
  const investmentCohortManager = requireAddressArg(hydratedRunAddresses.investmentCohortManager, "run.investmentCohortManager");
  const investorApproval = requireAddressArg(hydratedRunAddresses.investorApproval, "run.investorApproval");
  const valuableActionRegistry = hydratedRunAddresses.valuableActionRegistry;
  const verifierPowerToken = hydratedRunAddresses.verifierPowerToken;
  const verifierElection = hydratedRunAddresses.verifierElection;
  const valuableActionSBT = hydratedRunAddresses.valuableActionSBT;
  const treasuryAdapter = hydratedRunAddresses.treasuryAdapter;
  const revenueRouter = hydratedRunAddresses.revenueRouter;
  const membershipToken = requireAddressArg(hydratedRunAddresses.membershipToken, "run.membershipToken");
  const commerceDisputes = requireAddressArg(hydratedRunAddresses.commerceDisputes, "run.commerceDisputes");
  const marketplace = hydratedRunAddresses.marketplace;
  const housingManager = requireAddressArg(hydratedRunAddresses.housingManager, "run.housingManager");
  const storeCatalog = requireAddressArg(hydratedRunAddresses.storeCatalog, "run.storeCatalog");
  const sbtPermissions = requireAddressArg(hydratedRunAddresses.sbtPermissions, "run.sbtPermissions");
  const positionSanctions = requireAddressArg(hydratedRunAddresses.positionSanctions, "run.positionSanctions");
  const workOffers = requireAddressArg(hydratedRunAddresses.workOffers, "run.workOffers");
  const juryRandomness = requireAddressArg(hydratedRunAddresses.juryRandomness, "run.juryRandomness");
  // SHI-348: it stores no community id; its AccessManager, one per community, proves that it belongs to this run.
  const juryAuthority = (await publicClient.readContract({ address: juryRandomness, abi: JURY_RANDOMNESS_ABI, functionName: "authority" })) as string;
  if (juryAuthority.toLowerCase() !== hydratedRunAddresses.accessManager.toLowerCase()) {
    throw new CommunityIdMismatchError(`JuryRandomness ${juryRandomness} obeys the AccessManager ${juryAuthority}, not the one of this deployment`);
  }
  const timelock = hydratedRunAddresses.timelock;

  const founder = connectedAddress ?? session.deployerAddress;
  const accessManager = hydratedRunAddresses.accessManager;

  try {
    const registryAuthority = await publicClient.readContract({
      address: valuableActionRegistry,
      abi: ACCESS_MANAGED_AUTHORITY_ABI,
      functionName: "authority"
    });
    const marketplaceAuthority = await publicClient.readContract({
      address: marketplace,
      abi: ACCESS_MANAGED_AUTHORITY_ABI,
      functionName: "authority"
    });
    console.log("[DeployWizard] Configure authority check", {
      valuableActionRegistry,
      marketplace,
      runAccessManager: accessManager,
      valuableActionRegistryAuthority:
        typeof registryAuthority === "string" ? registryAuthority : String(registryAuthority),
      marketplaceAuthority:
        typeof marketplaceAuthority === "string" ? marketplaceAuthority : String(marketplaceAuthority),
    });
    if (isNonZeroAddress(registryAuthority) && registryAuthority.toLowerCase() !== accessManager.toLowerCase()) {
      throw new Error(
        `AccessManager mismatch detected in configure step. Wizard run address (${accessManager}) must match module authority (${registryAuthority}) on ValuableActionRegistry (${valuableActionRegistry}). Resume from DEPLOY_STACK with the same session to keep a single AccessManager reference.`
      );
    }
    if (isNonZeroAddress(marketplaceAuthority) && marketplaceAuthority.toLowerCase() !== accessManager.toLowerCase()) {
      throw new Error(
        `AccessManager mismatch detected in configure step. Wizard run address (${accessManager}) must match module authority (${marketplaceAuthority}) on Marketplace (${marketplace}). Resume from DEPLOY_STACK with the same session to keep a single AccessManager reference.`
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("AccessManager mismatch detected in configure step")) {
      throw error;
    }
    console.warn("[DeployWizard] Unable to resolve module authority; using run-scoped accessManager", {
      accessManager,
      valuableActionRegistry,
      error: String(error),
    });
  }

  let nextNonce: bigint | undefined;
  nextNonce = await initializeNonceCursor(publicClient, connectedAddress);
  const consumeNonce = () => {
    if (typeof nextNonce !== "bigint") return undefined;
    const current = nextNonce;
    nextNonce += 1n;
    return current;
  };

  const executeRestrictedWrite = async (action: {
    address: `0x${string}`;
    abi: Abi;
    functionName: string;
    args?: readonly unknown[];
  }) => {
    await writeAndConfirm(
      writeContractAsync,
      publicClient,
      txHashes,
      action,
      connectedAddress,
      consumeNonce(),
      context.onTxConfirmed,
    );
  };

  const adminRole = await readAccessManagerAdminRoleWithRetry(publicClient, accessManager).catch(() => {
    throw new Error(
      `Invalid AccessManager at ${accessManager}. The stored run address is stale, unavailable on RPC, or not a ShiftAccessManager. Re-run DEPLOY_STACK to refresh addresses.`
    );
  });
  const walletHasAdminRole = connectedAddress
    ? (
        ((await publicClient.readContract({
          address: accessManager,
          abi: SHIFT_ACCESS_MANAGER_ABI,
          functionName: "hasRole",
          args: [adminRole, connectedAddress]
        })) as readonly [boolean, number])[0]
      )
    : false;
  if (!walletHasAdminRole) {
    throw new Error(
      "Connected wallet must hold AccessManager ADMIN_ROLE for strict staging wiring. Governance proposal fallback is disabled."
    );
  }

  // SHI-245: the guard is deployed and installed on the Safe BEFORE the access wiring references it. Every step reads the
  // chain first, so a resumed run only sends what is missing.
  let treasuryGuard = hydratedRunAddresses.treasuryGuard;
  if (hydratedRunAddresses.treasurySafe) {
    if (!params.deployContractAsync) throw new Error("Wallet deploy client unavailable. Reconnect wallet and retry.");
    const safeArtifacts = await loadSafeArtifacts();
    const deployContractAsync = params.deployContractAsync;
    const safeDeps: SafeStepDeps = {
      publicClient,
      connected: requireAddressArg(connectedAddress ?? session.deployerAddress, "deployment sender"),
      write: executeRestrictedWrite,
      deploy: (action) =>
        deployAndConfirm(deployContractAsync, publicClient, txHashes, action, connectedAddress, consumeNonce(), context.onTxConfirmed),
    };
    const guardResult = await setupTreasuryGuardStep(safeDeps, {
      safe: hydratedRunAddresses.treasurySafe,
      communityId: BigInt(communityId),
      accessManager,
      adapter: requireAddressArg(treasuryAdapter, "run.treasuryAdapter"),
      paramController: resolveSharedInfra(context.preflight).paramController,
      timelock: requireAddressArg(timelock, "run.timelock"),
      helper: requireAddressArg(hydratedRunAddresses.safeHandoffHelper, "run.safeHandoffHelper"),
      helperCodehash: keccak256(safeArtifacts.helper.deployedBytecode),
      guardArtifact: safeArtifacts.guard,
      existingGuard: treasuryGuard,
      // Persist the guard the moment it exists: a rejected later transaction must not make Resume deploy a replacement.
      onGuardDeployed: (deployedGuard) => {
        context.onDeploymentAddresses?.({ treasuryGuard: deployedGuard });
      },
    });
    treasuryGuard = guardResult.guard;
    context.onDeploymentAddresses?.({ treasuryGuard });
  }

  // Canonical matrix: apps/web/lib/deploy/access-matrix.json (SHI-233). Add restricted functions there only.
  const matrixTargets: Record<string, `0x${string}`> = {
    // Safe flow only: the EOA treasury deploys no guard, so its matrix rows are skipped below.
    ...(treasuryGuard ? { treasuryGuard } : {}),
    valuableActionRegistry,
    engagements,
    verifierElection,
    verifierManager,
    verifierPowerToken,
    revenueRouter,
    positionManager,
    cohortRegistry,
    investmentCohortManager,
    investorApproval,
    credentialManager,
    treasuryAdapter,
    marketplace,
    membershipToken,
    valuableActionSBT,
    commerceDisputes,
    housingManager,
    storeCatalog,
    sbtPermissions,
    positionSanctions,
    workOffers,
    juryRandomness
  };
  const selectorRoleAssignments = ACCESS_MATRIX.entries.filter((entry) => matrixTargets[entry.target] || entry.target !== "treasuryGuard").map((entry) => {
    const target = matrixTargets[entry.target];
    if (!target) throw new Error(`Access matrix target ${entry.target} has no deployed address in the wizard run.`);
    return {
      target,
      role: entry.role === "ADMIN" ? adminRole : accessRoleId(entry.role),
      signatures: entry.signatures
    };
  });

  const roleGrants = [
    { role: VPT_ELECTION_POWER_ROLE, account: verifierElection as `0x${string}`, executionDelay: 0 },
    { role: ROLES.VERIFIER_MANAGER_CALLER_ROLE, account: engagements as `0x${string}`, executionDelay: 0 },
    {
      role: ROLES.REVENUE_ROUTER_POSITION_MANAGER_ROLE,
      account: positionManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.COHORT_REVENUE_ROUTER_ROLE,
      account: revenueRouter as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.COHORT_INVESTMENT_RECORDER_ROLE,
      account: investmentCohortManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.REVENUE_ROUTER_DISTRIBUTOR_ROLE,
      account: marketplace as `0x${string}`,
      executionDelay: 0
    },
    // The disputes module holds and closes orders; the Marketplace is its only entry point for both
    {
      role: ROLES.COMMERCE_DISPUTES_HOLDER_ROLE,
      account: commerceDisputes as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.COMMERCE_DISPUTES_RESOLVER_ROLE,
      account: commerceDisputes as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.STORE_CHECKOUT_CALLER_ROLE,
      account: marketplace as `0x${string}`,
      executionDelay: 0
    },
    // SHI-333: the Marketplace opens the investor objection window for a proposed currency
    {
      role: ROLES.INVESTOR_APPROVAL_OBJECTION_ROLE,
      account: marketplace as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.REVENUE_ROUTER_SANCTIONS_ROLE,
      account: positionSanctions as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.HOUSING_MARKETPLACE_CALLER_ROLE,
      account: marketplace as `0x${string}`,
      executionDelay: 0
    },
    // SHI-246: founding admins may pause treasury outflows (never unpause or spend); changed later by proposal.
    ...treasuryGuardianAddresses(context.config, founder).map((account) => ({
      role: ROLES.TREASURY_GUARDIAN_ROLE,
      account: account as `0x${string}`,
      executionDelay: 0
    })),
    // SHI-348: only Engagements asks for the number of a jury, and only the provider answers with it.
    {
      role: ROLES.JURY_RANDOMNESS_CALLER_ROLE,
      account: engagements as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.ENGAGEMENTS_JURY_ASSIGNER_ROLE,
      account: juryRandomness,
      executionDelay: 0
    },
    // SHI-284: verified engagements mint their SBT through ValuableActionRegistry.issueVerifiedEngagement.
    {
      role: ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE,
      account: engagements as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE,
      account: positionManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE,
      account: investmentCohortManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE,
      account: credentialManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE,
      account: timelock as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.MEMBERSHIP_TOKEN_MINTER_ROLE,
      account: engagements as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.MEMBERSHIP_TOKEN_MINTER_ROLE,
      account: positionManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_SBT_MANAGER_ROLE,
      account: valuableActionRegistry as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_SBT_MANAGER_ROLE,
      account: positionManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_SBT_MANAGER_ROLE,
      account: investmentCohortManager as `0x${string}`,
      executionDelay: 0
    },
    {
      role: ROLES.VALUABLE_ACTION_SBT_MANAGER_ROLE,
      account: credentialManager as `0x${string}`,
      executionDelay: 0
    }
  ] as const;

  const bootstrapCoordinator = resolveBootstrapCoordinatorAddress(session.bootstrapCoordinator);
  if (!bootstrapCoordinator) {
    throw new Error(
      "Strict configure flow requires NEXT_PUBLIC_BOOTSTRAP_COORDINATOR. Refusing direct role-by-role fallback to preserve minimal transactions."
    );
  }

  console.log("[DeployWizard] BootstrapCoordinator detected for access wiring", {
    bootstrapCoordinator,
    accessManager,
  });

  const coordinatorCode = await publicClient.getBytecode({ address: bootstrapCoordinator });
  if (!coordinatorCode || coordinatorCode === "0x") {
    throw new Error(
      `BootstrapCoordinator has no bytecode at ${bootstrapCoordinator}. Refusing direct selector/role fallback.`
    );
  }

  const coordinatorHasAdminRole = ((await publicClient.readContract({
    address: accessManager,
    abi: SHIFT_ACCESS_MANAGER_ABI,
    functionName: "hasRole",
    args: [adminRole, bootstrapCoordinator]
  })) as readonly [boolean, number])[0];

  console.log("[DeployWizard] BootstrapCoordinator admin check", {
    bootstrapCoordinator,
    coordinatorHasAdminRole,
  });

  if (!coordinatorHasAdminRole) {
    throw new Error(
      `BootstrapCoordinator ${bootstrapCoordinator} is missing ADMIN_ROLE on AccessManager ${accessManager}. Re-run DEPLOY_STACK to grant coordinator admin and retry.`
    );
  }

  const tokens = parseAddresses(context.config.supportedTokensCsv);
  await executeRestrictedWrite({
    address: bootstrapCoordinator,
    abi: BOOTSTRAP_COORDINATOR_ABI,
    functionName: "bootstrapAccessAndRuntime",
    args: [
      accessManager,
      selectorRoleAssignments.map((assignment) => ({
        target: assignment.target,
        selectors: assignment.signatures.map((signature) => selector(signature)),
        role: Number(assignment.role)
      })),
      roleGrants.map((grant) => ({
        role: Number(grant.role),
        account: grant.account,
        executionDelay: grant.executionDelay
      })),
      {
        communityId: BigInt(communityId),
        valuableActionRegistry,
        verifierPowerToken,
        founder,
        valuableActionSBT,
        revenueRouter,
        treasuryAdapter,
        storeCatalog,
        treasuryVault: resolveTreasuryVault(hydratedRunAddresses, context),
        supportedTokens: tokens,
        // D4: spend limits are optional and OFF by default for a Safe treasury; only the EOA flow keeps the 10% cap.
        tokenCapBps: hydratedRunAddresses.treasurySafe ? 0 : 1000,
        verifierMetadataURI: "ipfs://shift/vpt"
      }
    ]
  });

  // SHI-210: admit the founder as the first community member and let MembershipInvites admit invitees.
  const membershipInvites = requireAddressArg(hydratedRunAddresses.membershipInvites, "run.membershipInvites");
  await executeRestrictedWrite({
    address: bootstrapCoordinator,
    abi: BOOTSTRAP_COORDINATOR_ABI,
    functionName: "bootstrapMembership",
    args: [
      accessManager,
      {
        credentialManager,
        membershipInvites,
        founder,
        approverRole: Number(ROLES.CREDENTIAL_MANAGER_APPROVER_ROLE),
      },
    ],
  });

  // SHI-236: every founder wallet becomes a member too, still before the coordinator's ADMIN is revoked.
  // bootstrapMembership is idempotent, so the type, the invites role and earlier members are left as they are.
  for (const founderWallet of founderAdmissionAddresses(context.config, founder)) {
    await executeRestrictedWrite({
      address: bootstrapCoordinator,
      abi: BOOTSTRAP_COORDINATOR_ABI,
      functionName: "bootstrapMembership",
      args: [
        accessManager,
        {
          credentialManager,
          membershipInvites,
          founder: founderWallet,
          approverRole: Number(ROLES.CREDENTIAL_MANAGER_APPROVER_ROLE),
        },
      ],
    });
  }

  // SHI-203: optional initial members (auto-delegated), verifier roster and starter valuable action, applied
  // while the coordinator still holds ADMIN_ROLE. Skipped (and not planned) when the admin left the form empty.
  const initialization = buildInitializationPlan(context.config, founder);
  if (hasInitialization(context.config)) {
    await executeRestrictedWrite({
      address: bootstrapCoordinator,
      abi: BOOTSTRAP_COORDINATOR_ABI,
      functionName: "bootstrapInitialization",
      args: [
        accessManager,
        {
          communityId: BigInt(communityId),
          membershipToken: requireAddressArg(hydratedRunAddresses.membershipToken, "run.membershipToken"),
          members: initialization.members,
          memberAmounts: initialization.memberAmounts,
          memberReason: "community bootstrap",
          verifierElection: requireAddressArg(hydratedRunAddresses.verifierElection, "run.verifierElection"),
          verifiers: initialization.verifiers,
          verifierWeights: initialization.verifierWeights,
          verifierReason: "community bootstrap",
          valuableActionRegistry,
          actions: initialization.actions,
        },
      ],
    });
  }

  // Registered as an extension module so the indexer discovers the contract through ModuleAddressUpdated.
  await executeRestrictedWrite({
    address: resolveSharedInfra(context.preflight).communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "setExtensionModule",
    args: [BigInt(communityId), MEMBERSHIP_INVITES_KEY, membershipInvites],
  });

  // Freeze wiring: policy readers and the housing treasury, set while the deployer still holds ADMIN_ROLE.
  const paramController = resolveSharedInfra(context.preflight).paramController;
  const readAddress = async (address: `0x${string}`, abi: Abi, functionName: string) =>
    String(await publicClient.readContract({ address, abi, functionName }));
  if ((await readAddress(cohortRegistry, COHORT_REGISTRY_ABI, "paramController")).toLowerCase() !== paramController.toLowerCase()) {
    await executeRestrictedWrite({ address: cohortRegistry, abi: COHORT_REGISTRY_ABI, functionName: "setParamController", args: [paramController] });
  }
  if ((await readAddress(housingManager, HOUSING_MANAGER_ABI, "paramController")).toLowerCase() !== paramController.toLowerCase()) {
    await executeRestrictedWrite({ address: housingManager, abi: HOUSING_MANAGER_ABI, functionName: "setParamController", args: [paramController] });
  }
  const communityTreasury = resolveTreasuryVault(hydratedRunAddresses, context);
  if ((await readAddress(housingManager, HOUSING_MANAGER_ABI, "communityTreasury")).toLowerCase() !== communityTreasury.toLowerCase()) {
    await executeRestrictedWrite({ address: housingManager, abi: HOUSING_MANAGER_ABI, functionName: "setCommunityTreasury", args: [communityTreasury] });
  }

  // Commerce wiring. The coordinator already activates the store catalog and registers the supported tokens. What is
  // left: orders are paid in USDC, so the router must accept it (purchases revert `RoutingUnavailable` otherwise),
  // the housing module sells through the store as a stock provider, and dispute rulings need the Marketplace as
  // receiver (`NoReceiver` otherwise).
  // The store sells in the stablecoin the Marketplace was deployed with: the first supported token, as at deploy time.
  const orderToken = requireAddressArg(
    tokens[0] ?? context.config.treasuryStableToken,
    "treasury stable token"
  );
  const router = requireAddressArg(revenueRouter, "run.revenueRouter");
  const routable = await publicClient.readContract({
    address: router,
    abi: REVENUE_ROUTER_ABI,
    functionName: "supportedTokens",
    args: [orderToken]
  });
  if (!routable) {
    await executeRestrictedWrite({ address: router, abi: REVENUE_ROUTER_ABI, functionName: "setSupportedToken", args: [orderToken, true] });
  }
  // SHI-352: the treasury's part of every sale waits in the router until the Safe withdraws it, and the Safe only sends
  // registered calls. The router is not made an allowed destination: tokens sent straight to it are lost.
  const adapter = requireAddressArg(treasuryAdapter, "run.treasuryAdapter");
  const allowTreasuryCall = async (target: `0x${string}`, selector: `0x${string}`) => {
    const allowed = await publicClient.readContract({
      address: adapter,
      abi: TREASURY_ADAPTER_ABI,
      functionName: "callAllowed",
      args: [target, selector]
    });
    if (!allowed) {
      await executeRestrictedWrite({
        address: adapter,
        abi: TREASURY_ADAPTER_ABI,
        functionName: "setCallAllowed",
        args: [target, selector, true]
      });
    }
  };
  await allowTreasuryCall(router, WITHDRAW_TREASURY_SELECTOR);
  const isHousingProvider = await publicClient.readContract({
    address: storeCatalog,
    abi: STORE_CATALOG_ABI,
    functionName: "stockProviders",
    args: [housingManager]
  });
  if (!isHousingProvider) {
    await executeRestrictedWrite({ address: storeCatalog, abi: STORE_CATALOG_ABI, functionName: "setStockProvider", args: [housingManager, true] });
  }
  const sameAddress = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const receiver = await readAddress(commerceDisputes, COMMERCE_DISPUTES_ABI, "disputeReceiver");
  if (!sameAddress(receiver, marketplace)) {
    await executeRestrictedWrite({ address: commerceDisputes, abi: COMMERCE_DISPUTES_ABI, functionName: "setDisputeReceiver", args: [marketplace] });
  }
  // SHI-295: the arbitrator is optional and no provider is assumed; it is set only when the admin gave one.
  const arbitrator = (context.config.commerceArbitrator ?? "").trim();
  if (arbitrator && !sameAddress(await readAddress(commerceDisputes, COMMERCE_DISPUTES_ABI, "arbitrator"), arbitrator)) {
    await executeRestrictedWrite({
      address: commerceDisputes,
      abi: COMMERCE_DISPUTES_ABI,
      functionName: "setArbitrator",
      args: [requireAddressArg(arbitrator, "commerce arbitrator"), "0x"]
    });
  }

  // SHI-333 investor wiring. The registry accepts investments and payments only from the exact cohort manager and router
  // it stores, and both the registry and the Marketplace ask the approval contract before replacing them. Each setter
  // reads first, so a resumed run only sends what is missing; the approval contract is set once.
  if (!isNonZeroAddress(await readAddress(cohortRegistry, COHORT_REGISTRY_ABI, "investorApproval"))) {
    await executeRestrictedWrite({ address: cohortRegistry, abi: COHORT_REGISTRY_ABI, functionName: "setInvestorApproval", args: [investorApproval] });
  }
  if (!sameAddress(await readAddress(cohortRegistry, COHORT_REGISTRY_ABI, "revenueRouter"), router)) {
    await executeRestrictedWrite({ address: cohortRegistry, abi: COHORT_REGISTRY_ABI, functionName: "setRevenueRouter", args: [router] });
  }
  if (!sameAddress(await readAddress(cohortRegistry, COHORT_REGISTRY_ABI, "cohortManager"), investmentCohortManager)) {
    await executeRestrictedWrite({
      address: cohortRegistry,
      abi: COHORT_REGISTRY_ABI,
      functionName: "setCohortManager",
      args: [investmentCohortManager]
    });
  }
  if (!isNonZeroAddress(await readAddress(marketplace, MARKETPLACE_ABI, "investorApproval"))) {
    await executeRestrictedWrite({ address: marketplace, abi: MARKETPLACE_ABI, functionName: "setInvestorApproval", args: [investorApproval] });
  }
  // Optional, like the commerce arbitrator: without one, rounds with milestones cannot be created.
  const investmentArbitrator = (context.config.investmentArbitrator ?? "").trim();
  if (
    investmentArbitrator &&
    !sameAddress(await readAddress(investmentCohortManager, INVESTMENT_COHORT_MANAGER_ABI, "arbitrator"), investmentArbitrator)
  ) {
    await executeRestrictedWrite({
      address: investmentCohortManager,
      abi: INVESTMENT_COHORT_MANAGER_ABI,
      functionName: "setArbitrator",
      args: [requireAddressArg(investmentArbitrator, "investment arbitrator"), "0x"]
    });
  }

  // SHI-348: Engagements needs its provider before anybody can submit work; after the handoff only a vote could set it.
  if (!sameAddress(await readAddress(engagements, ENGAGEMENTS_ABI, "juryRandomness"), juryRandomness)) {
    await executeRestrictedWrite({
      address: engagements,
      abi: ENGAGEMENTS_ABI,
      functionName: "setJuryRandomness",
      args: [juryRandomness]
    });
  }

  // SHI-337 work offers: the community finds the module in the registry and the treasury may publish offers through the
  // Safe, both while this wallet still holds the authority. Reads first, so a resumed run only sends what is missing.
  const { communityRegistry } = resolveSharedInfra(context.preflight);
  const registeredWorkOffers = await readExtensionModule(publicClient, communityRegistry, communityId, WORK_OFFERS_KEY);
  if (!registeredWorkOffers || !sameAddress(registeredWorkOffers, workOffers)) {
    await executeRestrictedWrite({
      address: communityRegistry,
      abi: COMMUNITY_REGISTRY_ABI,
      functionName: "setExtensionModule",
      args: [BigInt(communityId), WORK_OFFERS_KEY, workOffers]
    });
  }
  await allowTreasuryCall(workOffers, WORK_OFFERS_PUBLISH_SELECTOR);
  // Optional, like the other arbitrators: without one, no offer can be published until it is set.
  const workOffersArbitrator = (context.config.workOffersArbitrator ?? "").trim();
  if (workOffersArbitrator && !sameAddress(await readAddress(workOffers, WORK_OFFERS_ABI, "arbitrator"), workOffersArbitrator)) {
    await executeRestrictedWrite({
      address: workOffers,
      abi: WORK_OFFERS_ABI,
      functionName: "setArbitrator",
      args: [requireAddressArg(workOffersArbitrator, "work offers arbitrator"), "0x"]
    });
  }

  return { txHashes };
}

async function readTimelockRole(
  publicClient: PublicClient,
  timelock: `0x${string}`,
  role: `0x${string}`,
  account: `0x${string}`
): Promise<boolean> {
  return Boolean(
    await publicClient.readContract({
      address: timelock,
      abi: SHIFT_TIMELOCK_ABI,
      functionName: "hasRole",
      args: [role, account]
    })
  );
}

async function executeGovernanceManagedFinalization(
  params: {
    publicClient: PublicClient;
    writeContractAsync: WriteContractAsync;
    deployContractAsync?: DeployContractAsync;
    connectedAddress?: `0x${string}`;
  },
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<StepExecutionResult> {
  const txHashes: `0x${string}`[] = [];
  const { publicClient, writeContractAsync, connectedAddress } = params;
  const communityId = session.communityId;
  if (!communityId) {
    throw new Error("Cannot handoff admin without a registered community ID.");
  }

  const runAddresses = requireRunScopedAddresses(session);
  const accessManager = runAddresses.accessManager;
  const timelock = runAddresses.timelock;
  const handoffFrom = connectedAddress ?? session.deployerAddress;

  try {
    const moduleAuthority = await publicClient.readContract({
      address: runAddresses.valuableActionRegistry,
      abi: ACCESS_MANAGED_AUTHORITY_ABI,
      functionName: "authority"
    });
    if (isNonZeroAddress(moduleAuthority) && moduleAuthority.toLowerCase() !== accessManager.toLowerCase()) {
      throw new Error(
        `AccessManager mismatch detected in handoff step. Wizard run address (${accessManager}) must match module authority (${moduleAuthority}) on ValuableActionRegistry (${runAddresses.valuableActionRegistry}). Resume from DEPLOY_STACK with the same session to keep a single AccessManager reference.`
      );
    }
  } catch (error) {
    if (error instanceof Error && error.message.includes("AccessManager mismatch detected in handoff step")) {
      throw error;
    }
    console.warn("[DeployWizard] Unable to resolve module authority for handoff; using run-scoped accessManager", {
      accessManager,
      valuableActionRegistry: runAddresses.valuableActionRegistry,
      error: String(error),
    });
  }

  let nextNonce: bigint | undefined;
  nextNonce = await initializeNonceCursor(publicClient, connectedAddress);
  const consumeNonce = () => {
    if (typeof nextNonce !== "bigint") return undefined;
    const current = nextNonce;
    nextNonce += 1n;
    return current;
  };

  const adminRole = await readAccessManagerAdminRoleWithRetry(publicClient, accessManager).catch(() => {
    throw new Error(
      `Invalid AccessManager at ${accessManager}. The stored run address is stale, unavailable on RPC, or not a ShiftAccessManager. Re-run DEPLOY_STACK to refresh addresses.`
    );
  });

  // SHI-179: the community Governor must be able to propose, execute and cancel through the TimelockController,
  // and the deployer must not keep the timelock's DEFAULT_ADMIN_ROLE. Every step is guarded by a fresh on-chain
  // role read, so a resume never duplicates a grant and nothing is renounced before all grants are confirmed.
  const governor = runAddresses.governor;
  for (const roleGetter of ["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE"] as const) {
    const roleId = (await publicClient.readContract({
      address: timelock,
      abi: SHIFT_TIMELOCK_ABI,
      functionName: roleGetter
    })) as `0x${string}`;
    const governorHolds = await readTimelockRole(publicClient, timelock, roleId, governor);
    if (!governorHolds) {
      await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
        address: timelock,
        abi: SHIFT_TIMELOCK_ABI,
        functionName: "grantRole",
        args: [roleId, governor]
      }, connectedAddress, consumeNonce(), context.onTxConfirmed);
    }
  }
  // The design only gives the deployer the last one; any other it was given is dropped too.
  for (const roleGetter of ["PROPOSER_ROLE", "EXECUTOR_ROLE", "CANCELLER_ROLE", "DEFAULT_ADMIN_ROLE"] as const) {
    const roleId = (await publicClient.readContract({
      address: timelock,
      abi: SHIFT_TIMELOCK_ABI,
      functionName: roleGetter
    })) as `0x${string}`;
    if (await readTimelockRole(publicClient, timelock, roleId, handoffFrom)) {
      if (roleGetter === "DEFAULT_ADMIN_ROLE") await assertNobodyElseGotPower(params, session, context);
      await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
        address: timelock,
        abi: SHIFT_TIMELOCK_ABI,
        functionName: "renounceRole",
        args: [roleId, handoffFrom]
      }, connectedAddress, consumeNonce(), context.onTxConfirmed);
    }
  }

  // SHI-245/SHI-286: the Safe and the registry admin move to the timelock while the deployer still holds both. Both
  // steps read the chain first, so a resume never repeats them.
  if (runAddresses.treasurySafe) {
    if (!params.deployContractAsync) throw new Error("Wallet deploy client unavailable. Reconnect wallet and retry.");
    const deployContractAsync = params.deployContractAsync;
    await completeTreasuryHandoff(
      {
        publicClient,
        connected: requireAddressArg(connectedAddress ?? session.deployerAddress, "deployment sender"),
        write: async (action) => {
          await writeAndConfirm(writeContractAsync, publicClient, txHashes, action, connectedAddress, consumeNonce(), context.onTxConfirmed);
        },
        deploy: (action) =>
          deployAndConfirm(deployContractAsync, publicClient, txHashes, action, connectedAddress, consumeNonce(), context.onTxConfirmed),
      },
      { safe: runAddresses.treasurySafe, helper: requireAddressArg(runAddresses.safeHandoffHelper, "run.safeHandoffHelper"), timelock },
    );
  }
  const registry = resolveSharedInfra(context.preflight).communityRegistry;
  const timelockIsRegistryAdmin = (await publicClient.readContract({
    address: registry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "communityAdmins",
    args: [BigInt(communityId), timelock]
  })) as boolean;
  if (!timelockIsRegistryAdmin) {
    await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: registry,
      abi: COMMUNITY_REGISTRY_ABI,
      functionName: "transferCommunityAdmin",
      args: [BigInt(communityId), timelock]
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);
  }

  const timelockHasAdmin = ((await publicClient.readContract({
    address: accessManager,
    abi: SHIFT_ACCESS_MANAGER_ABI,
    functionName: "hasRole",
    args: [adminRole, timelock]
  })) as readonly [boolean, number])[0];

  if (!timelockHasAdmin) {
    await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "grantRole",
      args: [adminRole, timelock, 0]
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);
  }

  const bootstrapCoordinator = resolveBootstrapCoordinatorAddress(session.bootstrapCoordinator);
  if (bootstrapCoordinator) {
    const coordinatorHasAdmin = ((await publicClient.readContract({
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "hasRole",
      args: [adminRole, bootstrapCoordinator]
    })) as readonly [boolean, number])[0];

    if (coordinatorHasAdmin) {
      await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
        address: accessManager,
        abi: SHIFT_ACCESS_MANAGER_ABI,
        functionName: "revokeRole",
        args: [adminRole, bootstrapCoordinator]
      }, connectedAddress, consumeNonce(), context.onTxConfirmed);
    }
  }

  const handoffFromHasAdmin = ((await publicClient.readContract({
    address: accessManager,
    abi: SHIFT_ACCESS_MANAGER_ABI,
    functionName: "hasRole",
    args: [adminRole, handoffFrom]
  })) as readonly [boolean, number])[0];

  if (handoffFromHasAdmin) {
    await assertNobodyElseGotPower(params, session, context);
    await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "revokeRole",
      args: [adminRole, handoffFrom]
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);
  }

  const timelockAdminAfter = ((await publicClient.readContract({
    address: accessManager,
    abi: SHIFT_ACCESS_MANAGER_ABI,
    functionName: "hasRole",
    args: [adminRole, timelock]
  })) as readonly [boolean, number])[0];
  if (!timelockAdminAfter) {
    throw new Error("Admin handoff failed: timelock missing admin role after handoff.");
  }

  let handoffFromAdminAfter = await readHasRoleWithRetry(
    publicClient,
    accessManager,
    adminRole,
    handoffFrom,
    { retries: 4, delayMs: 1200 }
  );

  if (handoffFromAdminAfter) {
    // Some RPC backends can lag role-index updates; retry one more revoke before failing hard.
    await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "revokeRole",
      args: [adminRole, handoffFrom]
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);

    handoffFromAdminAfter = await readHasRoleWithRetry(
      publicClient,
      accessManager,
      adminRole,
      handoffFrom,
      { retries: 4, delayMs: 1200 }
    );
  }

  if (handoffFromAdminAfter) {
    throw new Error("Admin handoff failed: deployer wallet still has admin role.");
  }

  return { txHashes };
}

type FinalizeParams = {
  publicClient: PublicClient;
  writeContractAsync: WriteContractAsync;
  deployContractAsync?: DeployContractAsync;
  connectedAddress?: `0x${string}`;
};

/**
 * Admin-managed outcome: the deployer keeps ADMIN, the timelock must not hold it, and the
 * deploy-time bootstrap coordinator loses it. Fails closed on any other end state.
 */
async function executeAdminManagedFinalization(
  params: FinalizeParams,
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<StepExecutionResult> {
  const txHashes: `0x${string}`[] = [];
  const { publicClient, writeContractAsync, connectedAddress } = params;
  if (!session.communityId) {
    throw new Error("Cannot finalize authority without a registered community ID.");
  }

  const runAddresses = requireRunScopedAddresses(session);
  const accessManager = runAddresses.accessManager;
  const timelock = runAddresses.timelock;
  const deployer = connectedAddress ?? session.deployerAddress;

  const adminRole = await readAccessManagerAdminRoleWithRetry(publicClient, accessManager).catch(() => {
    throw new Error(
      `Invalid AccessManager at ${accessManager}. The stored run address is stale, unavailable on RPC, or not a ShiftAccessManager. Re-run DEPLOY_STACK to refresh addresses.`
    );
  });

  const hasAdmin = async (account: `0x${string}`) =>
    ((await publicClient.readContract({
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "hasRole",
      args: [adminRole, account]
    })) as readonly [boolean, number])[0];

  if (await hasAdmin(timelock)) {
    throw new Error("Admin-managed finalization failed: timelock holds admin role.");
  }

  const nonceCursor = await initializeNonceCursor(publicClient, connectedAddress);
  let nextNonce = nonceCursor;
  const consumeNonce = () => {
    if (typeof nextNonce !== "bigint") return undefined;
    const current = nextNonce;
    nextNonce += 1n;
    return current;
  };

  const bootstrapCoordinator = resolveBootstrapCoordinatorAddress(session.bootstrapCoordinator);
  if (bootstrapCoordinator && (await hasAdmin(bootstrapCoordinator))) {
    await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "revokeRole",
      args: [adminRole, bootstrapCoordinator]
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);
  }

  if (!(await hasAdmin(deployer))) {
    throw new Error("Admin-managed finalization failed: deployer wallet does not hold admin role.");
  }

  // SHI-327 (R-07): the admin wallet approves credential applications itself while the community is Admin-managed.
  const [isApprover] = (await publicClient.readContract({
    address: accessManager,
    abi: SHIFT_ACCESS_MANAGER_ABI,
    functionName: "hasRole",
    args: [ROLES.CREDENTIAL_MANAGER_APPROVER_ROLE, deployer]
  })) as readonly [boolean, number];
  if (!isApprover) {
    await writeAndConfirm(writeContractAsync, publicClient, txHashes, {
      address: accessManager,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "grantRole",
      args: [ROLES.CREDENTIAL_MANAGER_APPROVER_ROLE, deployer, 0]
    }, connectedAddress, consumeNonce(), context.onTxConfirmed);
  }

  return { txHashes };
}

/**
 * The roles of the jury draw, and while this step hands power over, also the wallets that would keep the powers of the
 * timelock. Through the same client, a second read of the grants asks only for the new blocks.
 */
async function readPowersOfOthers(
  publicClient: PublicClient,
  params: FinalizeParams,
  session: DeploymentWizardSession,
  context: DeployContext,
  handsPowerOver: boolean,
) {
  const runAddresses = requireRunScopedAddresses(session);
  const known = [...Object.values(runAddresses), session.deployerAddress, params.connectedAddress].filter(
    (value): value is `0x${string}` => typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value),
  );
  const accessManager = requireAddressArg(runAddresses.accessManager, "run.accessManager");
  const grants = await readRoleGrants(publicClient, {
    accessManager,
    timelock: requireAddressArg(runAddresses.timelock, "run.timelock"),
    createdAt: () => accessManagerBlock(publicClient, session, accessManager),
    parts: handsPowerOver,
  });
  const jury = await readJuryRandomnessProblems(publicClient, {
    chainId: context.chainId,
    accessManager,
    engagements: requireAddressArg(runAddresses.engagements, "run.engagements"),
    juryRandomness: runAddresses.juryRandomness,
    grants,
    known,
  });
  const others = splitUnread(handsPowerOver ? await readHoldersThatBlockTheHandoff(publicClient, params, session, known, grants) : []);
  return { grants, jury, others };
}

const othersKeepPower = (problems: readonly string[]) => `another wallet would keep the powers of the timelock (${problems.join("; ")})`;
const notAnswered = (problems: readonly string[]) =>
  `the network node did not answer, so this could not be checked: ${listProblems(problems)}. Try again`;

/** The first check is minutes old when the wallet signs: a grant made since then could not be revoked afterwards. */
async function assertNobodyElseGotPower(params: FinalizeParams, session: DeploymentWizardSession, context: DeployContext): Promise<void> {
  const publicClient = steadyClient(params.publicClient);
  if (!(await stillHandsPowerOver(publicClient, params, session))) return;
  const { grants, jury, others } = await readPowersOfOthers(publicClient, params, session, context, true);
  const roles = splitUnread(jury.roles);
  const unread = [...roles.unread, ...others.unread];
  const reasons = [
    ...(others.wrong.length > 0 ? [othersKeepPower(others.wrong)] : []),
    ...(roles.wrong.length > 0 ? [`jury draw: ${roles.wrong.join(", ")}`] : []),
    ...(unread.length > 0 ? [notAnswered(unread)] : []),
    ...(grants.gap ? [unreadHistory(grants.gap)] : []),
  ];
  if (reasons.length > 0) {
    throw new Error(`The handoff stopped: ${reasons.join(". Also, ")}. The deployer still holds ADMIN_ROLE: solve this and run the step again.`);
  }
}

/**
 * The bootstrap coordinator is the only holder that can still finish the community wiring, and revoking it
 * cannot be undone from the wizard: no role is revoked until the chain shows every module registered and the
 * revenue policy set.
 */
async function assertCommunityWiringComplete(
  params: FinalizeParams,
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<void> {
  if (!session.communityId) return;
  const publicClient = steadyClient(params.publicClient);
  const runAddresses = requireRunScopedAddresses(session);
  const sharedInfra = resolveSharedInfra(context.preflight);
  const id = BigInt(session.communityId);
  const expected = buildModulePayload(runAddresses, resolveTreasuryVault(runAddresses, context));
  assertBindings(await readCommunityBindings(publicClient, runAddresses), id, sharedInfra.communityRegistry);

  const modules = (await publicClient.readContract({
    address: sharedInfra.communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "getCommunityModules",
    args: [id],
  })) as Record<string, `0x${string}`>;
  const requiredModules = Object.entries(expected).filter(([, address]) => isNonZeroAddress(address));
  const missingModules = requiredModules.filter(([key]) => !isNonZeroAddress(modules?.[key])).map(([key]) => key);
  // A non-zero module that is not this deployment's address means the registry points somewhere else: finalizing
  // would change roles on the session's AccessManager for a community wired to another stack.
  const mismatchedModules = requiredModules
    .filter(([key, address]) => isNonZeroAddress(modules?.[key]) && modules[key].toLowerCase() !== address.toLowerCase())
    .map(([key]) => key);

  const revenuePolicy = (await publicClient.readContract({
    address: sharedInfra.paramController,
    abi: PARAM_CONTROLLER_ABI,
    functionName: "getRevenuePolicy",
    args: [id],
  })) as readonly unknown[];
  const revenuePolicySet = revenuePolicy.some((value) => BigInt(value as bigint | number) !== 0n);

  // SHI-337, SHI-352: after the handoff only a vote could register the module or allow a treasury call.
  const treasuryCallAllowed = (target: `0x${string}`, selector: `0x${string}`) =>
    publicClient.readContract({
      address: requireAddressArg(runAddresses.treasuryAdapter, "run.treasuryAdapter"),
      abi: TREASURY_ADAPTER_ABI,
      functionName: "callAllowed",
      args: [target, selector],
    });
  const treasuryCanCollect = await treasuryCallAllowed(
    requireAddressArg(runAddresses.revenueRouter, "run.revenueRouter"),
    WITHDRAW_TREASURY_SELECTOR,
  );
  const workOffers = runAddresses.workOffers;
  const registeredWorkOffers = await readExtensionModule(publicClient, sharedInfra.communityRegistry, id, WORK_OFFERS_KEY);
  const workOffersRegistered = Boolean(workOffers) && registeredWorkOffers?.toLowerCase() === workOffers?.toLowerCase();
  const treasuryCanPublish =
    workOffersRegistered && (await treasuryCallAllowed(workOffers as `0x${string}`, WORK_OFFERS_PUBLISH_SELECTOR));

  // SHI-348: the same facts VERIFY shows. Without them no work can be submitted, or a stranger could pick a jury.
  const handsPowerOver = await stillHandsPowerOver(publicClient, params, session);
  const { grants, jury, others } = await readPowersOfOthers(publicClient, params, session, context, handsPowerOver);
  const juryProblems = splitUnread([...jury.provider, ...jury.network, ...jury.roles]);
  const accessProblems = splitUnread(
    await readAccessWiringProblems(publicClient, {
      accessManager: requireAddressArg(runAddresses.accessManager, "run.accessManager"),
      targets: runAddresses,
    }),
  );

  const gaps = [
    ...(missingModules.length > 0 ? [`modules not registered (${missingModules.join(", ")})`] : []),
    ...(mismatchedModules.length > 0 ? [`modules registered at a different address (${mismatchedModules.join(", ")})`] : []),
    ...(revenuePolicySet ? [] : ["revenue policy not set"]),
    ...(treasuryCanCollect ? [] : ["treasury not allowed to collect its sales revenue"]),
    ...(workOffersRegistered ? [] : ["work offers module not registered"]),
    ...(workOffersRegistered && !treasuryCanPublish ? ["treasury not allowed to publish work offers"] : []),
    ...(juryProblems.wrong.length > 0 ? [`jury draw: ${juryProblems.wrong.join(", ")}`] : []),
    ...(accessProblems.wrong.length > 0 ? [`access: ${listProblems(accessProblems.wrong)}`] : []),
  ];
  const unread = [...juryProblems.unread, ...accessProblems.unread, ...others.unread];
  const reasons = [
    ...(gaps.length > 0 ? [`community ${session.communityId} wiring is incomplete (${gaps.join("; ")})`] : []),
    ...(others.wrong.length > 0 ? [othersKeepPower(others.wrong)] : []),
    ...(unread.length > 0 ? [notAnswered(unread)] : []),
    ...(handsPowerOver && grants.gap ? [unreadHistory(grants.gap)] : []),
  ];
  if (reasons.length > 0) throw new Error(`Cannot finalize authority: ${reasons.join(". Also, ")}. No role was revoked.`);
}

/**
 * Governance mode only. Once the deployer and the coordinator gave ADMIN_ROLE up there is nothing left to protect: the
 * step finishes, and VERIFY names the wallet.
 */
async function stillHandsPowerOver(publicClient: PublicClient, params: FinalizeParams, session: DeploymentWizardSession): Promise<boolean> {
  if (session.deploymentConfig?.authorityMode !== "governance_managed") return false;
  const run = requireRunScopedAddresses(session);
  const deployer = params.connectedAddress ?? session.deployerAddress;
  const coordinator = resolveBootstrapCoordinatorAddress(session.bootstrapCoordinator);
  const admins = await Promise.all(
    [deployer, coordinator].filter(Boolean).map(
      async (account) =>
        ((await publicClient.readContract({
          address: run.accessManager,
          abi: SHIFT_ACCESS_MANAGER_ABI,
          functionName: "hasRole",
          args: [0n, account],
        })) as readonly [boolean, number])[0],
    ),
  );
  return admins.includes(true);
}

/** The block where this run deployed the AccessManager, when one of its receipts proves it. */
async function accessManagerBlock(publicClient: PublicClient, session: DeploymentWizardSession, accessManager: string): Promise<bigint | undefined> {
  for (const hash of session.steps.find((step) => step.key === "DEPLOY_STACK")?.txHashes ?? []) {
    const receipt = await publicClient.getTransactionReceipt({ hash }).catch(() => undefined);
    if (receipt?.contractAddress?.toLowerCase() === accessManager.toLowerCase()) return receipt.blockNumber;
  }
  return undefined;
}

async function readHoldersThatBlockTheHandoff(
  publicClient: PublicClient,
  params: FinalizeParams,
  session: DeploymentWizardSession,
  known: readonly string[],
  grants: RoleGrants,
): Promise<string[]> {
  const run = requireRunScopedAddresses(session);
  const deployer = params.connectedAddress ?? session.deployerAddress;
  const coordinator = resolveBootstrapCoordinatorAddress(session.bootstrapCoordinator);
  const { problems } = await readOtherAuthorityHolders(publicClient, {
    accessManager: run.accessManager,
    timelock: run.timelock,
    governor: run.governor,
    grants,
    known,
    apart: [{ account: deployer }, { account: coordinator, powers: ["ADMIN_ROLE"] }], // this step takes them away
  });
  return problems;
}

async function executeFinalizeAuthorityMode(
  params: FinalizeParams,
  session: DeploymentWizardSession,
  context: DeployContext,
): Promise<StepExecutionResult> {
  // Always the mode persisted with the session; never a default and never the other mode.
  const mode = session.deploymentConfig?.authorityMode;
  if (mode !== "admin_managed" && mode !== "governance_managed") {
    throw new Error("Cannot finalize authority without a selected authority mode.");
  }
  try {
    await assertCommunityWiringComplete(params, session, context);
  } catch (error) {
    if (!isNodeFailure(error)) throw error;
    throw new Error("Cannot finalize authority: the network node did not answer. Try again in a minute. No role was revoked.", { cause: error });
  }
  return mode === "admin_managed"
    ? executeAdminManagedFinalization(params, session, context)
    : executeGovernanceManagedFinalization(params, session, context);
}

/** Checked before anything is deployed: the arbitrator is fixed with the session, so a typo could never be resumed. */
async function assertArbitratorIsContract(publicClient: PublicClient, context: DeployContext): Promise<void> {
  const arbitrators = [
    ["Commerce arbitrator", context.config.commerceArbitrator],
    ["Investment arbitrator", context.config.investmentArbitrator],
    ["Work offers arbitrator", context.config.workOffersArbitrator],
  ] as const;
  for (const [label, configured] of arbitrators) {
    const arbitrator = (configured ?? "").trim();
    if (!arbitrator) continue;
    const code = await publicClient.getBytecode({ address: requireAddressArg(arbitrator, label) });
    if (!code || code === "0x") {
      throw new Error(`${label} ${arbitrator} has no contract code. Leave it empty or use a deployed arbitrator.`);
    }
  }
}

export function createFactoryDeployStepExecutor(params: {
  publicClient: PublicClient;
  writeContractAsync: WriteContractAsync;
  deployContractAsync?: DeployContractAsync;
  connectedAddress?: `0x${string}`;
}): StepExecutor {
  return async (step, session, context) => {
    assertStrictStagingMode(context.chainId);

    switch (step) {
      case "PRECHECKS":
      case "VERIFY_DEPLOYMENT":
        return { txHashes: [] };
      case "PROVISION_TREASURY_SAFE":
        await assertArbitratorIsContract(params.publicClient, context);
        await requireJuryVrfNetwork(params.publicClient, context.chainId);
        return executeProvisionTreasurySafe(params, session, context);
      case "DEPLOY_STACK":
        await assertArbitratorIsContract(params.publicClient, context);
        await requireJuryVrfNetwork(params.publicClient, context.chainId);
        return executeDeployStackWithFactories(params, session, context);
      case "CONFIGURE_ACCESS_PERMISSIONS": {
        const wiringResult = await registerAndWireCommunity(params, session, context);
        const syntheticSession: DeploymentWizardSession = {
          ...session,
          communityId: wiringResult.communityId,
        };
        const configureResult = await executeConfigureAccessPermissions(params, syntheticSession, context);
        return {
          txHashes: [...(wiringResult.txHashes ?? []), ...(configureResult.txHashes ?? [])],
          communityId: wiringResult.communityId,
          deploymentAddresses:
            configureResult.deploymentAddresses ?? syntheticSession.deploymentAddresses ?? session.deploymentAddresses,
        };
      }
      case "FINALIZE_AUTHORITY_MODE":
        return executeFinalizeAuthorityMode(params, session, context);
      default:
        throw new Error(`Unknown deployment step: ${step}`);
    }
  };
}
