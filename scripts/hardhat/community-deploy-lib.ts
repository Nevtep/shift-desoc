import fs from "fs";
import path from "path";
import hre from "hardhat";
import { Roles } from "../roles";

const { ethers, network } = hre;

export type SharedInfra = {
  paramController: string;
  communityRegistry: string;
  bootstrapCoordinator: string;
  governanceLayerFactory: string;
  verificationLayerFactory: string;
  economicLayerFactory: string;
  commerceLayerFactory: string;
  coordinationLayerFactory: string;
};

export type CommunityStackAddresses = SharedInfra & {
  accessManager: string;
  membershipToken: string;
  timelock: string;
  governor: string;
  countingMultiChoice: string;
  verifierPowerToken: string;
  verifierElection: string;
  verifierManager: string;
  valuableActionRegistry: string;
  valuableActionSBT: string;
  engagements: string;
  positionManager: string;
  credentialManager: string;
  cohortRegistry: string;
  investmentCohortManager: string;
  revenueRouter: string;
  communityToken: string;
  treasuryAdapter: string;
  requestHub: string;
  draftsManager: string;
  commerceDisputes: string;
  marketplace: string;
  housingManager: string;
  projectFactory: string;
};

export type DeploymentJson = {
  network: string;
  timestamp: string;
  deployer: string;
  communityId?: number;
  addresses: Record<string, string>;
  configuration?: Record<string, any>;
  startBlock?: number;
};

export type CommunityDeployConfig = {
  communityName: string;
  communityDescription: string;
  communityMetadataURI: string;
  founderAddress: string;
  treasuryVault: string;
  treasuryStableToken: string;
  supportedTokens: string[];
  initialMembershipTokens: bigint;
  /**
   * Explicit handoff choice. `undefined` = automatic: hand off to governance only when
   * `initialMembershipTokens > 0`. `true` requires founder power (fails early otherwise);
   * `false` keeps the community Admin-managed even when founder tokens are minted.
   */
  handoffToGovernance?: boolean;
  proposalThreshold: bigint;
  votingDelay: number;
  votingPeriod: number;
  executionDelay: number;
  verifierPanelSize: number;
  verifierMin: number;
  maxPanelsPerEpoch: number;
  useVPTWeighting: boolean;
  maxWeightPerVerifier: number;
  cooldownAfterFraud: number;
  minTreasuryBps: number;
  minPositionsBps: number;
  spilloverTarget: number;
  spilloverSplitBpsTreasury: number;
  vptMetadataURI: string;
};

export type TxOverrides = {
  maxFeePerGas?: bigint;
  maxPriorityFeePerGas?: bigint;
};

let deploymentSignerPromise: Promise<any> | null = null;
let lastRpcOperationAt = 0;

function gwei(value: string): bigint {
  return ethers.parseUnits(value, "gwei");
}

type TxResponseLike = {
  hash: string;
  wait: () => Promise<{ blockNumber?: number }>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function rpcDelayMs(): number {
  const raw = process.env.RPC_OPERATION_DELAY_MS;
  if (raw !== undefined) {
    const parsed = Number.parseInt(raw, 10);
    return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
  }
  return networkName() === "base_sepolia" ? 1000 : 0;
}

async function paceRpc(label: string): Promise<void> {
  const delayMs = rpcDelayMs();
  if (delayMs <= 0) return;

  const now = Date.now();
  const waitMs = Math.max(0, lastRpcOperationAt + delayMs - now);
  if (waitMs > 0) {
    console.log(`[rpc:pace] ${label} waiting ${waitMs}ms`);
    await sleep(waitMs);
  }
  lastRpcOperationAt = Date.now();
}

async function readWithProgress<T>(label: string, action: () => Promise<T>): Promise<T> {
  await paceRpc(label);
  console.log(`[rpc:read] ${label}`);
  const result = await action();
  console.log(`[rpc:read:done] ${label}`);
  return result;
}

async function sendTxWithProgress(label: string, send: () => Promise<TxResponseLike>): Promise<void> {
  await paceRpc(label);
  console.log(`[tx:start] ${label}`);
  const tx = await send();
  console.log(`[tx:sent] ${label} hash=${tx.hash}`);
  const receipt = await tx.wait();
  console.log(`[tx:done] ${label} block=${receipt?.blockNumber ?? "unknown"}`);
}

const BASE_SEPOLIA_MAX_FEE_CAP_GWEI = "0.1";
const BASE_SEPOLIA_PRIORITY_CAP_GWEI = "0.02";

function assertBaseSepoliaFeeCaps(maxFeePerGas: bigint, maxPriorityFeePerGas: bigint): void {
  if (networkName() !== "base_sepolia") return;

  const maxFeeCap = gwei(BASE_SEPOLIA_MAX_FEE_CAP_GWEI);
  const priorityCap = gwei(BASE_SEPOLIA_PRIORITY_CAP_GWEI);

  if (maxFeePerGas > maxFeeCap || maxPriorityFeePerGas > priorityCap) {
    throw new Error(
      `Refusing high gas config on base_sepolia. maxFeePerGas<=${BASE_SEPOLIA_MAX_FEE_CAP_GWEI} gwei and maxPriorityFeePerGas<=${BASE_SEPOLIA_PRIORITY_CAP_GWEI} gwei required.`,
    );
  }
}

function getTxOverrides(): TxOverrides {
  const maxFee = process.env.MAX_FEE_PER_GAS_GWEI;
  const maxPriority = process.env.MAX_PRIORITY_FEE_PER_GAS_GWEI;

  // Prefer provider-managed fee estimation when no explicit overrides are supplied.
  if (!maxFee && !maxPriority) return {};

  const resolvedMaxFee = maxFee ? gwei(maxFee) : undefined;
  const resolvedPriority = maxPriority ? gwei(maxPriority) : undefined;

  if (resolvedMaxFee !== undefined && resolvedPriority !== undefined) {
    assertBaseSepoliaFeeCaps(resolvedMaxFee, resolvedPriority);
  }

  if (resolvedMaxFee !== undefined && resolvedPriority === undefined) {
    assertBaseSepoliaFeeCaps(resolvedMaxFee, 0n);
  }

  if (resolvedMaxFee === undefined && resolvedPriority !== undefined) {
    assertBaseSepoliaFeeCaps(0n, resolvedPriority);
  }

  return {
    ...(resolvedMaxFee !== undefined ? { maxFeePerGas: resolvedMaxFee } : {}),
    ...(resolvedPriority !== undefined ? { maxPriorityFeePerGas: resolvedPriority } : {}),
  };
}

async function getDeploymentSigner(): Promise<any> {
  if (!deploymentSignerPromise) {
    deploymentSignerPromise = (async () => {
      const [baseSigner] = await ethers.getSigners();
      const signer: any = new ethers.NonceManager(baseSigner);
      // Some ethers versions do not expose setTransactionCount on NonceManager.
      // Resetting before each write phase is the authoritative nonce sync path.
      if (typeof signer.setTransactionCount === "function") {
        const pendingNonce = await ethers.provider.getTransactionCount(await baseSigner.getAddress(), "pending");
        signer.setTransactionCount(pendingNonce);
      }
      return signer;
    })();
  }
  return deploymentSignerPromise;
}

async function syncDeploymentSignerNonce(): Promise<void> {
  const signer = await getDeploymentSigner();
  // NonceManager caches locally; reset ensures external txs are reflected.
  if (typeof signer.reset === "function") {
    signer.reset();
  }

  if (typeof signer.setTransactionCount === "function") {
    const addr = await signer.getAddress();
    const pendingNonce = await ethers.provider.getTransactionCount(addr, "pending");
    signer.setTransactionCount(pendingNonce);
  }
}

export type CommunityModuleAddresses = {
  accessManager: string;
  membershipToken: string;
  governor: string;
  timelock: string;
  countingMultiChoice: string;
  requestHub: string;
  draftsManager: string;
  engagementsManager: string;
  valuableActionRegistry: string;
  verifierPowerToken: string;
  verifierElection: string;
  verifierManager: string;
  valuableActionSBT: string;
  positionManager: string;
  credentialManager: string;
  cohortRegistry: string;
  investmentCohortManager: string;
  revenueRouter: string;
  treasuryVault: string;
  treasuryAdapter: string;
  communityToken: string;
  paramController: string;
  commerceDisputes: string;
  marketplace: string;
  housingManager: string;
  projectFactory: string;
};

const DEPLOYMENTS_DIR = path.join(process.cwd(), "deployments");
const VPT_ELECTION_POWER_ROLE = 1001n;
const STRICT_STAGING_NETWORKS = new Set(["base_sepolia", "hardhat"]);
const LEGACY_MODE_ENV_FLAGS = [
  "SHIFT_ENABLE_LEGACY_DEPLOY",
  "SHIFT_ENABLE_BACKFILL",
  "SHIFT_ENABLE_MIXED_MODE"
] as const;

function isTruthyEnvFlag(value: string | undefined): boolean {
  if (!value) return false;
  const normalized = value.trim().toLowerCase();
  return normalized === "1" || normalized === "true" || normalized === "yes";
}

function assertStrictStagingMode(net: string): void {
  if (!STRICT_STAGING_NETWORKS.has(net)) {
    throw new Error(
      `Strict staging mode only supports ${Array.from(STRICT_STAGING_NETWORKS).join(", ")}. Received network=${net}.`
    );
  }

  const enabledLegacyFlags = LEGACY_MODE_ENV_FLAGS.filter((flag) =>
    isTruthyEnvFlag(process.env[flag])
  );
  if (enabledLegacyFlags.length > 0) {
    throw new Error(
      `Legacy deploy modes are disabled in strict staging mode. Unset: ${enabledLegacyFlags.join(", ")}.`
    );
  }
}

export function defaultCommunityDeployConfig(founderAddress: string): CommunityDeployConfig {
  return {
    communityName: "Shift DeSoc Community",
    communityDescription: "A decentralized cooperative community powered by Shift DeSoc technology",
    communityMetadataURI: "",
    founderAddress,
    treasuryVault: founderAddress,
    treasuryStableToken: founderAddress,
    supportedTokens: [founderAddress],
    initialMembershipTokens: 0n,
    proposalThreshold: 0n,
    votingDelay: 7200,
    votingPeriod: 86400,
    executionDelay: 21600,
    verifierPanelSize: 5,
    verifierMin: 3,
    maxPanelsPerEpoch: 20,
    useVPTWeighting: true,
    maxWeightPerVerifier: 1000,
    cooldownAfterFraud: 86400,
    minTreasuryBps: 1000,
    minPositionsBps: 2000,
    spilloverTarget: 1,
    spilloverSplitBpsTreasury: 5000,
    vptMetadataURI: "ipfs://shift/vpt",
  };
}

export type AuthorityMode = "admin-managed" | "governance-managed";

export function parseInitialMembershipTokens(raw: string | undefined): bigint {
  const value = (raw ?? "").trim();
  return value === "" ? 0n : BigInt(value);
}

export function parseHandoffFlag(raw: string | undefined): boolean | undefined {
  const value = (raw ?? "").trim().toLowerCase();
  if (value === "") return undefined;
  if (value === "true") return true;
  if (value === "false") return false;
  throw new Error(`HANDOFF_TO_GOVERNANCE must be "true" or "false" (got "${raw}")`);
}

/**
 * Single source of truth for the authority lifecycle phase a deploy should end in.
 * Throws early (before any transaction) when a handoff is requested without founder power.
 */
export function resolveAuthorityMode(
  config: Pick<CommunityDeployConfig, "initialMembershipTokens" | "handoffToGovernance">,
): AuthorityMode {
  const hasFounderPower = config.initialMembershipTokens > 0n;
  if (config.handoffToGovernance === true && !hasFounderPower) {
    throw new Error(
      "HANDOFF_TO_GOVERNANCE=true requires INITIAL_MEMBERSHIP_TOKENS > 0: handing off to governance with zero " +
        "voting power would leave the community without any usable admin. Set INITIAL_MEMBERSHIP_TOKENS, or leave " +
        "the community Admin-managed and hand off later with scripts/hardhat/handoff-community-governance.ts.",
    );
  }
  if (config.handoffToGovernance === false) return "admin-managed";
  return hasFounderPower ? "governance-managed" : "admin-managed";
}

export function adminManagedHandoffInstructions(network: string): string {
  return [
    "ℹ️  Community left ADMIN-MANAGED: the deployer keeps AccessManager ADMIN_ROLE and no governance handoff was performed.",
    "   To hand off later (mints founder voting power first, then hands off):",
    `   INITIAL_MEMBERSHIP_TOKENS=<amount in wei> npx hardhat run scripts/hardhat/handoff-community-governance.ts --network ${network}`,
  ].join("\n");
}

function networkName(): string {
  if (network?.name && network.name.length > 0) {
    return network.name;
  }
  return process.env.HARDHAT_NETWORK || "hardhat";
}

function deploymentsPathFor(net: string): string {
  return path.join(DEPLOYMENTS_DIR, `${net}.json`);
}

function latestDeploymentsPath(): string {
  return path.join(DEPLOYMENTS_DIR, "latest.json");
}

export function loadDeploymentFile(net = networkName()): DeploymentJson | null {
  const netPath = deploymentsPathFor(net);
  if (fs.existsSync(netPath)) {
    return JSON.parse(fs.readFileSync(netPath, "utf8")) as DeploymentJson;
  }

  const latestPath = latestDeploymentsPath();
  if (fs.existsSync(latestPath)) {
    const latest = JSON.parse(fs.readFileSync(latestPath, "utf8")) as DeploymentJson;
    if (latest.network === net) return latest;
  }

  return null;
}

export function saveDeploymentFile(payload: DeploymentJson, net = networkName()): void {
  if (!fs.existsSync(DEPLOYMENTS_DIR)) {
    fs.mkdirSync(DEPLOYMENTS_DIR, { recursive: true });
  }

  const normalized: DeploymentJson = {
    network: net,
    timestamp: payload.timestamp,
    deployer: payload.deployer,
    communityId: payload.communityId,
    addresses: payload.addresses,
    configuration: payload.configuration,
    startBlock: payload.startBlock,
  };

  fs.writeFileSync(deploymentsPathFor(net), JSON.stringify(normalized, null, 2));
  fs.writeFileSync(latestDeploymentsPath(), JSON.stringify(normalized, null, 2));
}

function requireAddress(value: string | undefined, name: string): string {
  if (!value || value === ethers.ZeroAddress) {
    throw new Error(`Missing required address: ${name}`);
  }
  return value;
}

async function deploy<T>(factoryName: string, ...args: any[]): Promise<T & { getAddress(): Promise<string> }> {
  const signer = await getDeploymentSigner();
  const txOverrides = getTxOverrides();
  await paceRpc(`deploy ${factoryName}`);
  console.log(`[deploy:start] ${factoryName}`);
  const factory = await ethers.getContractFactory(factoryName);
  const contract = await factory.connect(signer).deploy(...args, txOverrides);
  const deploymentTx = contract.deploymentTransaction();
  if (deploymentTx?.hash) {
    console.log(`[deploy:sent] ${factoryName} hash=${deploymentTx.hash}`);
  }
  await contract.waitForDeployment();
  console.log(`[deploy:done] ${factoryName} address=${await contract.getAddress()}`);
  return contract as any;
}

async function deployTimelockController(...args: any[]): Promise<any> {
  const signer = await getDeploymentSigner();
  const txOverrides = getTxOverrides();
  await paceRpc("deploy ShiftTimelockController");
  console.log("[deploy:start] ShiftTimelockController");
  const factory = await ethers.getContractFactory("ShiftTimelockController");
  const timelock = await factory.connect(signer).deploy(...args, txOverrides);
  const deploymentTx = timelock.deploymentTransaction();
  if (deploymentTx?.hash) {
    console.log(`[deploy:sent] ShiftTimelockController hash=${deploymentTx.hash}`);
  }
  await timelock.waitForDeployment();
  console.log(`[deploy:done] ShiftTimelockController address=${await timelock.getAddress()}`);
  return timelock;
}

async function deployAccessManager(admin: string): Promise<any> {
  const signer = await getDeploymentSigner();
  const txOverrides = getTxOverrides();
  await paceRpc("deploy ShiftAccessManager");
  console.log("[deploy:start] ShiftAccessManager");
  const factory = await ethers.getContractFactory("ShiftAccessManager");
  const accessManager = await factory.connect(signer).deploy(admin, txOverrides);
  const deploymentTx = accessManager.deploymentTransaction();
  if (deploymentTx?.hash) {
    console.log(`[deploy:sent] ShiftAccessManager hash=${deploymentTx.hash}`);
  }
  await accessManager.waitForDeployment();
  console.log(`[deploy:done] ShiftAccessManager address=${await accessManager.getAddress()}`);
  return accessManager;
}

async function isUsableSharedInfra(addresses: Partial<SharedInfra>): Promise<boolean> {
  if (
    !addresses.paramController ||
    !addresses.communityRegistry ||
    !addresses.bootstrapCoordinator ||
    !addresses.governanceLayerFactory ||
    !addresses.verificationLayerFactory ||
    !addresses.economicLayerFactory ||
    !addresses.commerceLayerFactory ||
    !addresses.coordinationLayerFactory
  ) {
    return false;
  }

  try {
    const paramControllerCode = await readWithProgress(`getCode ${addresses.paramController}`, () => ethers.provider.getCode(addresses.paramController));
    const communityRegistryCode = await readWithProgress(`getCode ${addresses.communityRegistry}`, () => ethers.provider.getCode(addresses.communityRegistry));
    const bootstrapCoordinatorCode = await readWithProgress(`getCode ${addresses.bootstrapCoordinator}`, () => ethers.provider.getCode(addresses.bootstrapCoordinator));
    const governanceLayerFactoryCode = await readWithProgress(`getCode ${addresses.governanceLayerFactory}`, () => ethers.provider.getCode(addresses.governanceLayerFactory));
    const verificationLayerFactoryCode = await readWithProgress(`getCode ${addresses.verificationLayerFactory}`, () => ethers.provider.getCode(addresses.verificationLayerFactory));
    const economicLayerFactoryCode = await readWithProgress(`getCode ${addresses.economicLayerFactory}`, () => ethers.provider.getCode(addresses.economicLayerFactory));
    const commerceLayerFactoryCode = await readWithProgress(`getCode ${addresses.commerceLayerFactory}`, () => ethers.provider.getCode(addresses.commerceLayerFactory));
    const coordinationLayerFactoryCode = await readWithProgress(`getCode ${addresses.coordinationLayerFactory}`, () => ethers.provider.getCode(addresses.coordinationLayerFactory));

    if (
      paramControllerCode === "0x" ||
      communityRegistryCode === "0x" ||
      bootstrapCoordinatorCode === "0x" ||
      governanceLayerFactoryCode === "0x" ||
      verificationLayerFactoryCode === "0x" ||
      economicLayerFactoryCode === "0x" ||
      commerceLayerFactoryCode === "0x" ||
      coordinationLayerFactoryCode === "0x"
    ) {
      return false;
    }

    const paramController = await ethers.getContractAt("ParamController", addresses.paramController);
    const communityRegistry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);

    // Probe read-only calls to ensure ABI/runtime compatibility, not just non-empty bytecode.
    const wiredRegistry = await readWithProgress("ParamController.communityRegistry()", () => paramController.communityRegistry());
    await readWithProgress("CommunityRegistry.nextCommunityId()", () => communityRegistry.nextCommunityId());
    if (wiredRegistry.toLowerCase() !== addresses.communityRegistry.toLowerCase()) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

export async function deploySharedInfraIfMissing(): Promise<SharedInfra> {
  const net = networkName();
  assertStrictStagingMode(net);
  const forceRedeploySharedInfra = process.env.SHIFT_FORCE_REDEPLOY_SHARED_INFRA === "1";
  const existing = net === "hardhat" ? null : loadDeploymentFile(net);
  const existingShared: Partial<SharedInfra> = {
    paramController: existing?.addresses?.paramController,
    communityRegistry: existing?.addresses?.communityRegistry,
    bootstrapCoordinator: existing?.addresses?.bootstrapCoordinator,
    governanceLayerFactory: existing?.addresses?.governanceLayerFactory,
    verificationLayerFactory: existing?.addresses?.verificationLayerFactory,
    economicLayerFactory: existing?.addresses?.economicLayerFactory,
    commerceLayerFactory: existing?.addresses?.commerceLayerFactory,
    coordinationLayerFactory: existing?.addresses?.coordinationLayerFactory,
  };

  console.log(`[shared] checking reusable shared infra for network=${net}`);
  if (!forceRedeploySharedInfra && await isUsableSharedInfra(existingShared)) {
    console.log("[shared] reusing existing shared infra from deployment file");
    return {
      paramController: existingShared.paramController!,
      communityRegistry: existingShared.communityRegistry!,
      bootstrapCoordinator: existingShared.bootstrapCoordinator!,
      governanceLayerFactory: existingShared.governanceLayerFactory!,
      verificationLayerFactory: existingShared.verificationLayerFactory!,
      economicLayerFactory: existingShared.economicLayerFactory!,
      commerceLayerFactory: existingShared.commerceLayerFactory!,
      coordinationLayerFactory: existingShared.coordinationLayerFactory!,
    };
  }

  console.log(forceRedeploySharedInfra ? "[shared] force redeploy enabled" : "[shared] deploying shared infra");

  if (forceRedeploySharedInfra) {
    console.warn("⚠️ SHIFT_FORCE_REDEPLOY_SHARED_INFRA=1 set. Redeploying shared infra and overwriting deployment JSON addresses.");
  }

  if (existing?.addresses?.paramController || existing?.addresses?.communityRegistry) {
    console.warn(
      "⚠️ Existing shared infra addresses are missing or invalid on current network. Redeploying shared infra and overwriting deployment JSON.",
    );
  }

  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();

  const paramController = await deploy<any>("ParamController", deployer);
  const communityRegistry = await deploy<any>(
    "CommunityRegistry",
    await paramController.getAddress(),
  );
  const bootstrapCoordinator = await deploy<any>("BootstrapCoordinator");
  const governanceLayerFactory = await deploy<any>("GovernanceLayerFactory");
  const verificationLayerFactory = await deploy<any>("VerificationLayerFactory");
  const economicLayerFactory = await deploy<any>("EconomicLayerFactory");
  const commerceLayerFactory = await deploy<any>("CommerceLayerFactory");
  const coordinationLayerFactory = await deploy<any>("CoordinationLayerFactory");
  await (await paramController.setCommunityRegistry(await communityRegistry.getAddress(), txOverrides)).wait();

  const currentBlock = await ethers.provider.getBlockNumber();
  const merged = {
    ...(existing ?? {
      network: networkName(),
      timestamp: new Date().toISOString(),
      deployer,
      addresses: {},
    }),
    timestamp: new Date().toISOString(),
    deployer,
    addresses: {
      ...(existing?.addresses ?? {}),
      paramController: await paramController.getAddress(),
      communityRegistry: await communityRegistry.getAddress(),
      bootstrapCoordinator: await bootstrapCoordinator.getAddress(),
      governanceLayerFactory: await governanceLayerFactory.getAddress(),
      verificationLayerFactory: await verificationLayerFactory.getAddress(),
      economicLayerFactory: await economicLayerFactory.getAddress(),
      commerceLayerFactory: await commerceLayerFactory.getAddress(),
      coordinationLayerFactory: await coordinationLayerFactory.getAddress(),
    },
    startBlock: existing?.startBlock ?? currentBlock,
  } as DeploymentJson;

  saveDeploymentFile(merged, net);

  return {
    paramController: await paramController.getAddress(),
    communityRegistry: await communityRegistry.getAddress(),
    bootstrapCoordinator: await bootstrapCoordinator.getAddress(),
    governanceLayerFactory: await governanceLayerFactory.getAddress(),
    verificationLayerFactory: await verificationLayerFactory.getAddress(),
    economicLayerFactory: await economicLayerFactory.getAddress(),
    commerceLayerFactory: await commerceLayerFactory.getAddress(),
    coordinationLayerFactory: await coordinationLayerFactory.getAddress(),
  };
}

export async function registerAndConfigureCommunity(
  communityRegistryAddress: string,
  paramControllerAddress: string,
  config: CommunityDeployConfig,
  moduleAddresses: CommunityModuleAddresses,
  expectedCommunityId?: number,
  txOverrides: TxOverrides = {},
): Promise<number> {
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const communityRegistry = await ethers.getContractAt("CommunityRegistry", communityRegistryAddress, signer);
  const paramController = await ethers.getContractAt("ParamController", paramControllerAddress, signer);

  const registerTx = await communityRegistry.registerCommunity(
    config.communityName,
    config.communityDescription,
    config.communityMetadataURI,
    0,
    txOverrides,
  );
  const registerReceipt = await registerTx.wait();

  let communityId: number | null = null;
  for (const log of registerReceipt.logs ?? []) {
    try {
      const parsed = communityRegistry.interface.parseLog({ topics: log.topics as string[], data: log.data });
      if (parsed?.name === "CommunityRegistered") {
        communityId = Number(parsed.args.communityId);
        break;
      }
    } catch {
      // Ignore unrelated logs.
    }
  }

  if (communityId === null) {
    communityId = Number(await communityRegistry.nextCommunityId()) - 1;
  }

  if (expectedCommunityId !== undefined && communityId !== expectedCommunityId) {
    const observedNext = Number(await communityRegistry.nextCommunityId());
    throw new Error(
      `Community ID mismatch. predicted=${expectedCommunityId} actual=${communityId} observedNext=${observedNext}`,
    );
  }

  await (await paramController.setVerifierParams(
    communityId,
    config.verifierPanelSize,
    config.verifierMin,
    config.maxPanelsPerEpoch,
    config.useVPTWeighting,
    config.maxWeightPerVerifier,
    config.cooldownAfterFraud,
    txOverrides,
  )).wait();
  await (await paramController.setGovernanceParams(
    communityId,
    config.votingDelay,
    config.votingPeriod,
    config.executionDelay,
    txOverrides,
  )).wait();
  await (await paramController.setEligibilityParams(communityId, 0, 0, config.proposalThreshold, txOverrides)).wait();
  await (await paramController.setRevenuePolicy(
    communityId,
    config.minTreasuryBps,
    config.minPositionsBps,
    config.spilloverTarget,
    config.spilloverSplitBpsTreasury,
    txOverrides,
  )).wait();

  const moduleEntries: Array<[string, string]> = [
    ["accessManager", moduleAddresses.accessManager],
    ["membershipToken", moduleAddresses.membershipToken],
    ["governor", moduleAddresses.governor],
    ["timelock", moduleAddresses.timelock],
    ["requestHub", moduleAddresses.requestHub],
    ["draftsManager", moduleAddresses.draftsManager],
    ["engagementsManager", moduleAddresses.engagementsManager],
    ["valuableActionRegistry", moduleAddresses.valuableActionRegistry],
    ["verifierPowerToken", moduleAddresses.verifierPowerToken],
    ["verifierElection", moduleAddresses.verifierElection],
    ["verifierManager", moduleAddresses.verifierManager],
    ["valuableActionSBT", moduleAddresses.valuableActionSBT],
    ["positionManager", moduleAddresses.positionManager],
    ["credentialManager", moduleAddresses.credentialManager],
    ["cohortRegistry", moduleAddresses.cohortRegistry],
    ["investmentCohortManager", moduleAddresses.investmentCohortManager],
    ["revenueRouter", moduleAddresses.revenueRouter],
    ["treasuryVault", moduleAddresses.treasuryVault],
    ["treasuryAdapter", moduleAddresses.treasuryAdapter],
    ["communityToken", moduleAddresses.communityToken],
    ["paramController", moduleAddresses.paramController],
    ["commerceDisputes", moduleAddresses.commerceDisputes],
    ["marketplace", moduleAddresses.marketplace],
    ["housingManager", moduleAddresses.housingManager],
    ["projectFactory", moduleAddresses.projectFactory],
  ];

  for (const [key, value] of moduleEntries) {
    if (value && value !== ethers.ZeroAddress) {
      await (await communityRegistry.setModuleAddress(communityId, ethers.id(key), value, txOverrides)).wait();
    }
  }

  const wiredTimelock = await communityRegistry.getTimelock(communityId);
  if (wiredTimelock.toLowerCase() !== moduleAddresses.timelock.toLowerCase()) {
    throw new Error(
      `Timelock wiring mismatch for community ${communityId}. expected=${moduleAddresses.timelock} actual=${wiredTimelock}`,
    );
  }

  return communityId;
}

export async function deployCommunityStack(config: CommunityDeployConfig): Promise<{ communityId: number; addresses: CommunityStackAddresses }> {
  assertStrictStagingMode(networkName());
  // Fail on an invalid authority configuration before spending any gas.
  resolveAuthorityMode(config);
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const shared = await deploySharedInfraIfMissing();
  const accessManager = await deployAccessManager(deployer);
  const accessManagerAddress = await accessManager.getAddress();

  const communityRegistry = await ethers.getContractAt("CommunityRegistry", shared.communityRegistry, signer);
  const nextCommunityId = Number(await communityRegistry.nextCommunityId());

  const membershipToken = await deploy<any>(
    "MembershipTokenERC20Votes",
    `${config.communityName} Membership`,
    `sMEM-${nextCommunityId}`,
    nextCommunityId,
    accessManagerAddress,
  );

  const timelock = await deployTimelockController(
    config.executionDelay,
    [],
    [],
    deployer,
  );

  const governor = await deploy<any>(
    "ShiftGovernor",
    await membershipToken.getAddress(),
    await timelock.getAddress(),
  );

  // Multi-choice counting is native to ShiftGovernor: no external counter is deployed (field stays zero).
  const countingMultiChoiceAddress = ethers.ZeroAddress;

  const verifierPowerToken = await deploy<any>("VerifierPowerToken1155", accessManagerAddress, "", nextCommunityId);
  const verifierElection = await deploy<any>(
    "VerifierElection",
    accessManagerAddress,
    await verifierPowerToken.getAddress(),
    nextCommunityId,
    shared.paramController,
    shared.communityRegistry,
  );
  const verifierManager = await deploy<any>(
    "VerifierManager",
    accessManagerAddress,
    await verifierElection.getAddress(),
    shared.paramController,
    nextCommunityId,
  );

  const valuableActionRegistry = await deploy<any>(
    "ValuableActionRegistry",
    accessManagerAddress,
    shared.communityRegistry,
    await timelock.getAddress(),
    nextCommunityId,
  );
  const valuableActionSBT = await deploy<any>("ValuableActionSBT", accessManagerAddress, nextCommunityId);
  const engagements = await deploy<any>(
    "Engagements",
    accessManagerAddress,
    await valuableActionRegistry.getAddress(),
    await verifierManager.getAddress(),
    await valuableActionSBT.getAddress(),
    await membershipToken.getAddress(),
    nextCommunityId,
  );
  const positionManager = await deploy<any>(
    "PositionManager",
    accessManagerAddress,
    await valuableActionRegistry.getAddress(),
    await valuableActionSBT.getAddress(),
    nextCommunityId,
  );
  const credentialManager = await deploy<any>(
    "CredentialManager",
    accessManagerAddress,
    await valuableActionRegistry.getAddress(),
    await valuableActionSBT.getAddress(),
    nextCommunityId,
  );

  const cohortRegistry = await deploy<any>("CohortRegistry", accessManagerAddress, nextCommunityId);
  const investmentCohortManager = await deploy<any>(
    "InvestmentCohortManager",
    accessManagerAddress,
    await cohortRegistry.getAddress(),
    await valuableActionRegistry.getAddress(),
    await valuableActionSBT.getAddress(),
    nextCommunityId,
  );
  const revenueRouter = await deploy<any>(
    "RevenueRouter",
    accessManagerAddress,
    shared.paramController,
    await cohortRegistry.getAddress(),
    await valuableActionSBT.getAddress(),
    nextCommunityId,
  );

  const communityToken = await deploy<any>(
    "CommunityToken",
    requireAddress(config.treasuryStableToken, "treasuryStableToken"),
    nextCommunityId,
    `${config.communityName} Token`,
    `SCT-${nextCommunityId}`,
    requireAddress(config.treasuryVault, "treasuryVault"),
    ethers.parseEther("1000000"),
    shared.paramController,
    accessManagerAddress,
  );

  const treasuryAdapter = await deploy<any>("TreasuryAdapter", accessManagerAddress, shared.communityRegistry, nextCommunityId);
  const requestHub = await deploy<any>(
    "RequestHub",
    shared.communityRegistry,
    await valuableActionRegistry.getAddress(),
  );
  const draftsManager = await deploy<any>(
    "DraftsManager",
    shared.communityRegistry,
    await governor.getAddress(),
    accessManagerAddress,
    nextCommunityId,
  );
  const commerceDisputes = await deploy<any>("CommerceDisputes", accessManagerAddress, nextCommunityId);
  const marketplace = await deploy<any>(
    "Marketplace",
    accessManagerAddress,
    await commerceDisputes.getAddress(),
    await revenueRouter.getAddress(),
    nextCommunityId,
  );
  const housingManager = await deploy<any>(
    "HousingManager",
    accessManagerAddress,
    requireAddress(config.treasuryStableToken, "treasuryStableToken"),
    nextCommunityId,
  );
  const projectFactory = await deploy<any>("ProjectFactory", nextCommunityId);

  const moduleAddresses: CommunityModuleAddresses = {
    accessManager: accessManagerAddress,
    membershipToken: await membershipToken.getAddress(),
    governor: await governor.getAddress(),
    timelock: await timelock.getAddress(),
    countingMultiChoice: countingMultiChoiceAddress,
    requestHub: await requestHub.getAddress(),
    draftsManager: await draftsManager.getAddress(),
    engagementsManager: await engagements.getAddress(),
    valuableActionRegistry: await valuableActionRegistry.getAddress(),
    verifierPowerToken: await verifierPowerToken.getAddress(),
    verifierElection: await verifierElection.getAddress(),
    verifierManager: await verifierManager.getAddress(),
    valuableActionSBT: await valuableActionSBT.getAddress(),
    positionManager: await positionManager.getAddress(),
    credentialManager: await credentialManager.getAddress(),
    cohortRegistry: await cohortRegistry.getAddress(),
    investmentCohortManager: await investmentCohortManager.getAddress(),
    revenueRouter: await revenueRouter.getAddress(),
    treasuryVault: config.treasuryVault,
    treasuryAdapter: await treasuryAdapter.getAddress(),
    communityToken: await communityToken.getAddress(),
    paramController: shared.paramController,
    commerceDisputes: await commerceDisputes.getAddress(),
    marketplace: await marketplace.getAddress(),
    housingManager: await housingManager.getAddress(),
    projectFactory: await projectFactory.getAddress(),
  };

  // Refresh nonce right before registry writes to avoid drift after long deploy bursts on shared RPC backends.
  await syncDeploymentSignerNonce();

  const communityId = await registerAndConfigureCommunity(
    shared.communityRegistry,
    shared.paramController,
    config,
    moduleAddresses,
    nextCommunityId,
    txOverrides,
  );

  const addresses: CommunityStackAddresses = {
    ...shared,
    accessManager: accessManagerAddress,
    membershipToken: await membershipToken.getAddress(),
    timelock: await timelock.getAddress(),
    governor: await governor.getAddress(),
    countingMultiChoice: countingMultiChoiceAddress,
    verifierPowerToken: await verifierPowerToken.getAddress(),
    verifierElection: await verifierElection.getAddress(),
    verifierManager: await verifierManager.getAddress(),
    valuableActionRegistry: await valuableActionRegistry.getAddress(),
    valuableActionSBT: await valuableActionSBT.getAddress(),
    engagements: await engagements.getAddress(),
    positionManager: await positionManager.getAddress(),
    credentialManager: await credentialManager.getAddress(),
    cohortRegistry: await cohortRegistry.getAddress(),
    investmentCohortManager: await investmentCohortManager.getAddress(),
    revenueRouter: await revenueRouter.getAddress(),
    communityToken: await communityToken.getAddress(),
    treasuryAdapter: await treasuryAdapter.getAddress(),
    requestHub: await requestHub.getAddress(),
    draftsManager: await draftsManager.getAddress(),
    commerceDisputes: await commerceDisputes.getAddress(),
    marketplace: await marketplace.getAddress(),
    housingManager: await housingManager.getAddress(),
    projectFactory: await projectFactory.getAddress(),
  };

  const currentBlock = await ethers.provider.getBlockNumber();
  saveDeploymentFile({
    network: networkName(),
    timestamp: new Date().toISOString(),
    deployer,
    communityId,
    addresses,
    configuration: {
      communityName: config.communityName,
      votingDelay: config.votingDelay,
      votingPeriod: config.votingPeriod,
      executionDelay: config.executionDelay,
      minTreasuryBps: config.minTreasuryBps,
      minPositionsBps: config.minPositionsBps,
      supportedTokens: config.supportedTokens,
    },
    startBlock: currentBlock,
  });

  return { communityId, addresses };
}

export async function wireCommunityRoles(
  communityId: number,
  addresses: CommunityStackAddresses,
  config: CommunityDeployConfig,
): Promise<AuthorityMode> {
  assertStrictStagingMode(networkName());
  const authorityMode = resolveAuthorityMode(config);
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, signer);

  const adminRole = await accessManager.ADMIN_ROLE();
  const [signerIsAdmin] = await accessManager.hasRole(adminRole, deployer);
  if (!signerIsAdmin) {
    throw new Error(
      "Role wiring requires the signer to hold AccessManager ADMIN_ROLE; this community looks already handed off to governance.",
    );
  }

  const timelock = await ethers.getContractAt("ShiftTimelockController", addresses.timelock, signer);
  const governor = await ethers.getContractAt("ShiftGovernor", addresses.governor, signer);
  const verifierPowerToken = await ethers.getContractAt("VerifierPowerToken1155", addresses.verifierPowerToken, signer);
  const verifierElection = await ethers.getContractAt("VerifierElection", addresses.verifierElection, signer);
  const verifierManager = await ethers.getContractAt("VerifierManager", addresses.verifierManager, signer);
  const valuableActionRegistry = await ethers.getContractAt("ValuableActionRegistry", addresses.valuableActionRegistry, signer);
  const valuableActionSBT = await ethers.getContractAt("ValuableActionSBT", addresses.valuableActionSBT, signer);
  const engagements = await ethers.getContractAt("Engagements", addresses.engagements, signer);
  const positionManager = await ethers.getContractAt("PositionManager", addresses.positionManager, signer);
  const credentialManager = await ethers.getContractAt("CredentialManager", addresses.credentialManager, signer);
  const cohortRegistry = await ethers.getContractAt("CohortRegistry", addresses.cohortRegistry, signer);
  const investmentCohortManager = await ethers.getContractAt("InvestmentCohortManager", addresses.investmentCohortManager, signer);
  const revenueRouter = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter, signer);
  const treasuryAdapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter, signer);
  const marketplace = await ethers.getContractAt("Marketplace", addresses.marketplace, signer);
  const housingManager = await ethers.getContractAt("HousingManager", addresses.housingManager, signer);
  const commerceDisputes = await ethers.getContractAt("CommerceDisputes", addresses.commerceDisputes, signer);
  const membershipToken = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken, signer);

  const setRole = async (targetAddress: string, selectors: string[], roleId: bigint) => {
    await (await accessManager.setTargetFunctionRole(targetAddress, selectors, roleId, txOverrides)).wait();
  };

  const grantRole = async (roleId: bigint, account: string) => {
    const [hasRole] = await accessManager.hasRole(roleId, account);
    if (!hasRole) await (await accessManager.grantRole(roleId, account, 0, txOverrides)).wait();
  };

  // The timelock receives AccessManager ADMIN_ROLE only at handoff time (Admin-managed -> Governance-managed).

  await setRole(addresses.valuableActionRegistry, [
    valuableActionRegistry.interface.getFunction("setValuableActionSBT").selector,
    valuableActionRegistry.interface.getFunction("setIssuancePaused").selector,
    valuableActionRegistry.interface.getFunction("setIssuanceModule").selector,
    valuableActionRegistry.interface.getFunction("setCommunityNarrowing").selector,
    valuableActionRegistry.interface.getFunction("setCommunityIssuanceModule").selector,
    valuableActionRegistry.interface.getFunction("addFounder").selector,
    valuableActionRegistry.interface.getFunction("proposeValuableAction").selector,
    valuableActionRegistry.interface.getFunction("activateFromGovernance").selector,
    valuableActionRegistry.interface.getFunction("update").selector,
    valuableActionRegistry.interface.getFunction("deactivate").selector,
  ], adminRole);

  await setRole(addresses.valuableActionRegistry, [
    valuableActionRegistry.interface.getFunction("setModerator").selector,
  ], Roles.VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE);

  await setRole(addresses.valuableActionRegistry, [
    valuableActionRegistry.interface.getFunction("issueEngagement").selector,
    valuableActionRegistry.interface.getFunction("issuePosition").selector,
    valuableActionRegistry.interface.getFunction("issueInvestment").selector,
    valuableActionRegistry.interface.getFunction("closePositionToken").selector,
    valuableActionRegistry.interface.getFunction("issueRoleFromPosition").selector,
  ], Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE);

  await setRole(addresses.engagements, [
    engagements.interface.getFunction("revoke").selector,
    engagements.interface.getFunction("updateContracts").selector,
  ], adminRole);

  await setRole(addresses.verifierElection, [
    verifierElection.interface.getFunction("setVerifierSet").selector,
    verifierElection.interface.getFunction("banVerifiers").selector,
    verifierElection.interface.getFunction("unbanVerifier").selector,
    verifierElection.interface.getFunction("adjustVerifierPower").selector,
    verifierElection.interface.getFunction("createElection").selector,
  ], adminRole);

  await setRole(addresses.verifierManager, [
    verifierManager.interface.getFunction("selectJurors").selector,
    verifierManager.interface.getFunction("reportFraud").selector,
    verifierManager.interface.getFunction("selectJurorsExcluding").selector,
  ], Roles.VERIFIER_MANAGER_CALLER_ROLE);
  await grantRole(Roles.VERIFIER_MANAGER_CALLER_ROLE, addresses.engagements);
  // SHI-51: CommerceDisputes draws its jury panels through VerifierManager.selectJurorsExcluding
  if (addresses.commerceDisputes) await grantRole(Roles.VERIFIER_MANAGER_CALLER_ROLE, addresses.commerceDisputes);

  await setRole(addresses.verifierPowerToken, [
    verifierPowerToken.interface.getFunction("mint").selector,
    verifierPowerToken.interface.getFunction("burn").selector,
    verifierPowerToken.interface.getFunction("batchMint").selector,
    verifierPowerToken.interface.getFunction("batchBurn").selector,
  ], VPT_ELECTION_POWER_ROLE);
  await setRole(addresses.verifierPowerToken, [
    verifierPowerToken.interface.getFunction("initializeCommunity").selector,
    verifierPowerToken.interface.getFunction("adminTransfer").selector,
    verifierPowerToken.interface.getFunction("setURI").selector,
  ], adminRole);
  await grantRole(VPT_ELECTION_POWER_ROLE, addresses.verifierElection);

  await setRole(addresses.cohortRegistry, [
    cohortRegistry.interface.getFunction("createCohort").selector,
    cohortRegistry.interface.getFunction("setCohortActive").selector,
  ], adminRole);
  await setRole(addresses.cohortRegistry, [cohortRegistry.interface.getFunction("markRecovered").selector], Roles.COHORT_REVENUE_ROUTER_ROLE);
  await setRole(addresses.cohortRegistry, [cohortRegistry.interface.getFunction("addInvestment").selector], Roles.COHORT_INVESTMENT_RECORDER_ROLE);
  await grantRole(Roles.COHORT_REVENUE_ROUTER_ROLE, addresses.revenueRouter);
  await grantRole(Roles.COHORT_INVESTMENT_RECORDER_ROLE, addresses.investmentCohortManager);

  await setRole(addresses.investmentCohortManager, [
    investmentCohortManager.interface.getFunction("createCohort").selector,
    investmentCohortManager.interface.getFunction("setCohortActive").selector,
    investmentCohortManager.interface.getFunction("issueInvestment").selector,
  ], adminRole);

  await setRole(addresses.positionManager, [
    positionManager.interface.getFunction("setRevenueRouter").selector,
    positionManager.interface.getFunction("definePositionType").selector,
    positionManager.interface.getFunction("approveApplication").selector,
    positionManager.interface.getFunction("closePosition").selector,
  ], adminRole);

  await setRole(addresses.credentialManager, [
    credentialManager.interface.getFunction("defineCourse").selector,
    credentialManager.interface.getFunction("setCourseActive").selector,
    credentialManager.interface.getFunction("revokeCredential").selector,
  ], adminRole);
  await setRole(addresses.credentialManager, [
    credentialManager.interface.getFunction("approveApplication").selector,
    credentialManager.interface.getFunction("grantCredential").selector,
  ], Roles.CREDENTIAL_MANAGER_APPROVER_ROLE);

  await setRole(addresses.revenueRouter, [
    revenueRouter.interface.getFunction("setCommunityTreasury").selector,
    revenueRouter.interface.getFunction("setSupportedToken").selector,
    revenueRouter.interface.getFunction("setParamController").selector,
    revenueRouter.interface.getFunction("setCohortRegistry").selector,
  ], adminRole);
  await setRole(addresses.revenueRouter, [
    revenueRouter.interface.getFunction("registerPosition").selector,
    revenueRouter.interface.getFunction("unregisterPosition").selector,
  ], Roles.REVENUE_ROUTER_POSITION_MANAGER_ROLE);
  await setRole(addresses.revenueRouter, [
    revenueRouter.interface.getFunction("routeRevenue").selector,
  ], Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE);
  await grantRole(Roles.REVENUE_ROUTER_POSITION_MANAGER_ROLE, addresses.positionManager);
  await grantRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, addresses.marketplace);

  await setRole(addresses.membershipToken, [
    membershipToken.interface.getFunction("mint").selector,
    membershipToken.interface.getFunction("batchMint").selector,
  ], Roles.MEMBERSHIP_TOKEN_MINTER_ROLE);
  await setRole(addresses.membershipToken, [
    membershipToken.interface.getFunction("emergencyBurn").selector,
  ], Roles.MEMBERSHIP_TOKEN_GOVERNANCE_ROLE);
  await grantRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, addresses.engagements);

  await setRole(addresses.valuableActionSBT, [
    valuableActionSBT.interface.getFunction("mintEngagement").selector,
    valuableActionSBT.interface.getFunction("mintPosition").selector,
    valuableActionSBT.interface.getFunction("mintRoleFromPosition").selector,
    valuableActionSBT.interface.getFunction("mintInvestment").selector,
    valuableActionSBT.interface.getFunction("setEndedAt").selector,
    valuableActionSBT.interface.getFunction("closePositionToken").selector,
    valuableActionSBT.interface.getFunction("updateTokenURI").selector,
  ], Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE);

  await grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, addresses.valuableActionRegistry);
  await grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, addresses.engagements);
  await grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, addresses.positionManager);
  await grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, addresses.investmentCohortManager);
  await grantRole(Roles.VALUABLE_ACTION_SBT_MANAGER_ROLE, addresses.credentialManager);

  await grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, addresses.requestHub);
  await grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, addresses.positionManager);
  await grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, addresses.investmentCohortManager);
  await grantRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, addresses.credentialManager);
  await grantRole(Roles.VALUABLE_ACTION_REGISTRY_MODERATOR_ROLE, addresses.timelock);

  await setRole(addresses.commerceDisputes, [
    commerceDisputes.interface.getFunction("setDisputeReceiver").selector,
    commerceDisputes.interface.getFunction("finalizeDispute").selector,
    commerceDisputes.interface.getFunction("cancelDispute").selector,
  ], adminRole);
  await setRole(addresses.commerceDisputes, [
    commerceDisputes.interface.getFunction("openDispute").selector,
  ], Roles.COMMERCE_DISPUTES_CALLER_ROLE);
  await grantRole(Roles.COMMERCE_DISPUTES_CALLER_ROLE, addresses.marketplace);

  await setRole(addresses.housingManager, [
    housingManager.interface.getFunction("createUnit").selector,
    housingManager.interface.getFunction("setParamController").selector,
  ], adminRole);
  await setRole(addresses.housingManager, [
    housingManager.interface.getFunction("consume").selector,
    housingManager.interface.getFunction("onOrderSettled").selector,
  ], Roles.HOUSING_MARKETPLACE_CALLER_ROLE);
  await grantRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, addresses.marketplace);

  await setRole(addresses.marketplace, [
    marketplace.interface.getFunction("setCommunityActive").selector,
    marketplace.interface.getFunction("setCommunityToken").selector,
    marketplace.interface.getFunction("setCommerceDisputes").selector,
    marketplace.interface.getFunction("setRevenueRouter").selector,
  ], adminRole);

  await setRole(addresses.treasuryAdapter, [
    treasuryAdapter.interface.getFunction("setTokenAllowed").selector,
    treasuryAdapter.interface.getFunction("setDestinationAllowed").selector,
    treasuryAdapter.interface.getFunction("setVaultAdapterAllowed").selector,
    treasuryAdapter.interface.getFunction("setCapBps").selector,
  ], adminRole);

  const proposerRole = await timelock.PROPOSER_ROLE();
  const executorRole = await timelock.EXECUTOR_ROLE();
  const cancellerRole = await timelock.CANCELLER_ROLE();
  await (await timelock.grantRole(proposerRole, addresses.governor, txOverrides)).wait();
  await (await timelock.grantRole(executorRole, addresses.governor, txOverrides)).wait();
  await (await timelock.grantRole(cancellerRole, addresses.governor, txOverrides)).wait();

  try {
    await (await verifierPowerToken["initializeCommunity(string)"](config.vptMetadataURI, txOverrides)).wait();
  } catch {
    // Backward compatibility for legacy ABI variants that still include communityId.
    await (await verifierPowerToken.initializeCommunity(communityId, config.vptMetadataURI, txOverrides)).wait();
  }

  await (await valuableActionRegistry.setValuableActionSBT(addresses.valuableActionSBT, txOverrides)).wait();
  await (await valuableActionRegistry.setIssuanceModule(addresses.requestHub, true, txOverrides)).wait();
  await (await valuableActionRegistry.setIssuanceModule(addresses.positionManager, true, txOverrides)).wait();
  await (await valuableActionRegistry.setIssuanceModule(addresses.investmentCohortManager, true, txOverrides)).wait();
  await (await valuableActionRegistry.setIssuanceModule(addresses.credentialManager, true, txOverrides)).wait();
  await (await valuableActionRegistry.addFounder(config.founderAddress, txOverrides)).wait();

  await (await positionManager.setRevenueRouter(addresses.revenueRouter, txOverrides)).wait();
  await (await revenueRouter.setCommunityTreasury(config.treasuryVault, txOverrides)).wait();
  for (const token of config.supportedTokens) {
    await (await revenueRouter.setSupportedToken(token, true, txOverrides)).wait();
    await (await treasuryAdapter.setTokenAllowed(token, true, txOverrides)).wait();
    await (await treasuryAdapter.setCapBps(token, 1000, txOverrides)).wait();
  }
  await (await treasuryAdapter.setDestinationAllowed(addresses.requestHub, true, txOverrides)).wait();

  await (await commerceDisputes.setDisputeReceiver(addresses.marketplace, txOverrides)).wait();
  await (await marketplace.setCommunityActive(true, txOverrides)).wait();
  await (await marketplace.setCommunityToken(addresses.communityToken, txOverrides)).wait();

  // Founder power is minted BEFORE any handoff so governance never takes over a community with zero votes.
  if (config.initialMembershipTokens > 0n) {
    await mintFounderTokens(addresses, config.founderAddress, config.initialMembershipTokens);
  }

  if (authorityMode === "governance-managed") {
    await handoffCommunityToGovernance(addresses);
  } else {
    console.log(adminManagedHandoffInstructions(networkName()));
  }

  return authorityMode;
}

/**
 * Mints founder voting power. Requires the signer to still hold AccessManager ADMIN_ROLE (Admin-managed phase).
 * Temporarily grants the signer the minter role and revokes it afterwards.
 */
export async function mintFounderTokens(
  addresses: CommunityStackAddresses,
  founderAddress: string,
  amount: bigint,
): Promise<void> {
  if (amount <= 0n) throw new Error("mintFounderTokens: amount must be greater than 0");
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, signer);
  const membershipToken = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken, signer);

  const [hadMinter] = await accessManager.hasRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer);
  if (!hadMinter) {
    await (await accessManager.grantRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer, 0, txOverrides)).wait();
  }
  try {
    await (await membershipToken.mint(founderAddress, amount, "Founder bootstrap", txOverrides)).wait();
  } finally {
    if (!hadMinter) {
      await (await accessManager.revokeRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer, txOverrides)).wait();
    }
  }
}

/**
 * Admin-managed -> Governance-managed handoff: grants the timelock AccessManager ADMIN_ROLE, revokes the
 * signer's ADMIN_ROLE and renounces its timelock DEFAULT_ADMIN_ROLE. Refuses when the community has no
 * founder voting power (totalSupply == 0), which would leave nobody able to govern.
 */
export async function handoffCommunityToGovernance(addresses: CommunityStackAddresses): Promise<void> {
  assertStrictStagingMode(networkName());
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, signer);
  const timelock = await ethers.getContractAt("ShiftTimelockController", addresses.timelock, signer);
  const membershipToken = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken, signer);
  const adminRole = await accessManager.ADMIN_ROLE();
  const defaultAdminRole = await timelock.DEFAULT_ADMIN_ROLE();

  if ((await membershipToken.totalSupply()) === 0n) {
    throw new Error(
      "Refusing governance handoff: MembershipToken totalSupply is 0, so the founder has no voting power. " +
        "Mint founder power first (INITIAL_MEMBERSHIP_TOKENS > 0), then run the handoff.",
    );
  }

  const [deployerIsAdmin] = await accessManager.hasRole(adminRole, deployer);
  if (!deployerIsAdmin) {
    throw new Error("Handoff requires the signer to hold AccessManager ADMIN_ROLE (community already handed off?)");
  }

  const [timelockAlreadyAdmin] = await accessManager.hasRole(adminRole, addresses.timelock);
  if (!timelockAlreadyAdmin) {
    await (await accessManager.grantRole(adminRole, addresses.timelock, 0, txOverrides)).wait();
  }

  await (await accessManager.revokeRole(adminRole, deployer, txOverrides)).wait();

  let deployerHasAdminAfterRevoke = true;
  for (let attempt = 0; attempt < 5; attempt++) {
    [deployerHasAdminAfterRevoke] = await accessManager.hasRole(adminRole, deployer);
    if (!deployerHasAdminAfterRevoke) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (deployerHasAdminAfterRevoke) {
    throw new Error("AccessManager handoff failed: deployer still has admin role");
  }

  let timelockHasAdmin = false;
  for (let attempt = 0; attempt < 5; attempt++) {
    [timelockHasAdmin] = await accessManager.hasRole(adminRole, addresses.timelock);
    if (timelockHasAdmin) break;
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
  if (!timelockHasAdmin) {
    throw new Error("AccessManager handoff failed: timelock missing admin role");
  }

  if (await timelock.hasRole(defaultAdminRole, deployer)) {
    await (await timelock.renounceRole(defaultAdminRole, deployer, txOverrides)).wait();
  }
  if (await timelock.hasRole(defaultAdminRole, deployer)) {
    throw new Error("Timelock handoff failed: deployer still has DEFAULT_ADMIN_ROLE");
  }
}

/**
 * Verifies module wiring and the authority lifecycle phase. Both phases are valid:
 * - admin-managed: the deployer holds AccessManager ADMIN_ROLE and the timelock does not yet.
 * - governance-managed: the timelock holds ADMIN_ROLE, the deployer holds no admin role, and founder voting power exists.
 * Any other combination (e.g. both or neither hold admin) is rejected as ambiguous.
 */
export async function verifyCommunityDeployment(
  communityId: number,
  addresses: CommunityStackAddresses,
  deployerAddress?: string,
): Promise<AuthorityMode> {
  assertStrictStagingMode(networkName());
  const accessManager = await ethers.getContractAt("AccessManager", addresses.accessManager);
  const verifierPowerToken = await ethers.getContractAt("VerifierPowerToken1155", addresses.verifierPowerToken);
  const revenueRouter = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter);
  const marketplace = await ethers.getContractAt("Marketplace", addresses.marketplace);
  const communityRegistry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);

  const modules = await communityRegistry.getCommunityModules(communityId);
  if (modules.valuableActionRegistry.toLowerCase() !== addresses.valuableActionRegistry.toLowerCase()) {
    throw new Error("CommunityRegistry module wiring mismatch for ValuableActionRegistry");
  }
  if (modules.marketplace && modules.marketplace !== undefined) {
    // no-op: older ABI may not expose this field
  }

  let isCommunityInitialized = false;
  try {
    isCommunityInitialized = await verifierPowerToken.communityInitialized();
  } catch {
    // Backward compatibility for legacy ABI variants keyed by communityId.
    isCommunityInitialized = await verifierPowerToken.communityInitialized(communityId);
  }
  if (!isCommunityInitialized) {
    throw new Error("VerifierPowerToken community is not initialized");
  }

  const [rrPosRole] = await accessManager.hasRole(Roles.REVENUE_ROUTER_POSITION_MANAGER_ROLE, addresses.positionManager);
  if (!rrPosRole) throw new Error("PositionManager missing REVENUE_ROUTER_POSITION_MANAGER_ROLE");

  const [rrDistRole] = await accessManager.hasRole(Roles.REVENUE_ROUTER_DISTRIBUTOR_ROLE, addresses.marketplace);
  if (!rrDistRole) throw new Error("Marketplace missing REVENUE_ROUTER_DISTRIBUTOR_ROLE");

  const [disputesCaller] = await accessManager.hasRole(Roles.COMMERCE_DISPUTES_CALLER_ROLE, addresses.marketplace);
  if (!disputesCaller) throw new Error("Marketplace missing COMMERCE_DISPUTES_CALLER_ROLE");

  const [housingCaller] = await accessManager.hasRole(Roles.HOUSING_MARKETPLACE_CALLER_ROLE, addresses.marketplace);
  if (!housingCaller) throw new Error("Marketplace missing HOUSING_MARKETPLACE_CALLER_ROLE");

  const [issuerRole] = await accessManager.hasRole(Roles.VALUABLE_ACTION_REGISTRY_ISSUER_ROLE, addresses.requestHub);
  if (!issuerRole) throw new Error("RequestHub missing VALUABLE_ACTION_REGISTRY_ISSUER_ROLE");

  if (!(await marketplace.communityActive())) {
    throw new Error("Marketplace not activated for community");
  }

  if ((await revenueRouter.communityTreasuries()).toLowerCase() === ethers.ZeroAddress) {
    throw new Error("RevenueRouter treasury is not set");
  }

  const deployer = deployerAddress ?? (await ethers.getSigners())[0].address;
  const adminRole = await accessManager.ADMIN_ROLE();
  const [deployerIsAdmin] = await accessManager.hasRole(adminRole, deployer);
  const [timelockIsAdmin] = await accessManager.hasRole(adminRole, addresses.timelock);
  const membershipToken = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken);
  const totalSupply = await membershipToken.totalSupply();

  if (deployerIsAdmin && timelockIsAdmin) {
    throw new Error("Ambiguous authority state: both deployer and timelock hold AccessManager ADMIN_ROLE");
  }
  if (deployerIsAdmin) {
    console.log("ℹ️  Authority mode: ADMIN-MANAGED (deployer holds ADMIN_ROLE; governance handoff pending)");
    return "admin-managed";
  }
  if (timelockIsAdmin) {
    if (totalSupply === 0n) {
      throw new Error("Governance-managed community has MembershipToken totalSupply 0: nobody can govern it");
    }
    console.log("ℹ️  Authority mode: GOVERNANCE-MANAGED (timelock holds ADMIN_ROLE, founder voting power exists)");
    return "governance-managed";
  }
  throw new Error("Invalid authority state: neither the deployer nor the timelock holds AccessManager ADMIN_ROLE");
}
