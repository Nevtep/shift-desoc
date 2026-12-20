import fs from "fs";
import path from "path";
import hre from "hardhat";
import { Roles } from "../roles";
import { accessRoleId, roleWiringPlan } from "./access-matrix";
import { runsCompiledCode } from "./compiled-code";
import {
  MODULE_ROLE_HOLDERS,
  assertAccessWiring,
  assertGovernorInTimelock,
  assertHoldsRole,
  assertRecordMatchesRegistry,
  assertTreasuryRecorded,
  dropTimelockRoles,
  findExtraPowers,
  grantWithoutDelay,
  readGrants,
  timelockRolesToDrop,
  wireGovernorInTimelock,
} from "./access-verification";
import type { RoleGrants } from "../../apps/web/lib/deploy/role-history";
import {
  DEPLOY_NETWORKS,
  TxOverrides,
  networkByChainId,
  rpcDelayMs,
  txOverridesFromEnv,
} from "./network-settings";
import { JuryVrfOverrides, configuredJuryVrf, juryVrfOverridesFromEnv, resolveJuryVrf } from "./jury-vrf";
import { assertNotMockVrfWrapper } from "./local-vrf-wrapper";
import {
  SafeInfra,
  assertSafeConfig,
  completeSafeHandoff,
  installTreasuryGuard,
  assertSafeInfraCodeHashes,
  SAFE_GUARD_SLOT,
  loadSafeConstants,
  provisionTreasurySafe,
} from "./safe-provisioning";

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
  treasuryAdapter: string;
  /** SHI-333: investor approvals and currency objections (absent in stacks deployed before SHI-333). */
  investorApproval: string;
  /** SHI-245: the treasury Safe, its TreasuryPolicyGuard and the SafeHandoffHelper (absent in legacy EOA mode). */
  treasurySafe?: string;
  treasuryGuard?: string;
  safeHandoffHelper?: string;
  /** Safe v1.5.0 singleton and fallback handler the treasury Safe was created with (verified live by VERIFY). */
  safeSingleton?: string;
  safeFallbackHandler?: string;
  safeProxyFactory?: string;
  /** Runtime code hashes of the Safe contracts at deploy time (recorded, then re-checked by VERIFY). */
  safeCodeHashes?: { safeL2: string; safeProxyFactory: string; fallbackHandler: string };
  requestHub: string;
  draftsManager: string;
  commerceDisputes: string;
  marketplace: string;
  housingManager: string;
  storeCatalog: string;
  sbtPermissions: string;
  positionSanctions: string;
  projectFactory: string;
  /** SHI-210: invitation path to membership; an extension module of the CommunityRegistry. */
  membershipInvites: string;
  /** SHI-337: one-off work paid from escrow; an extension module of the CommunityRegistry. */
  workOffers: string;
  /** SHI-348: random numbers for the juries; found through Engagements.juryRandomness. */
  juryRandomness: string;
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
  /** SHI-295: optional ERC-792 arbitrator for commerce disputes. Unset = none (only the offer refund policy applies). */
  commerceArbitrator?: string;
  /** SHI-333: optional ERC-792 arbitrator for investment milestone disputes. Unset = none (rounds with milestones cannot be created). */
  investmentArbitrator?: string;
  /** SHI-337: optional ERC-792 arbitrator for work offers. Unset = none (no offer can be published until one is set). */
  workOffersArbitrator?: string;
  /** SHI-348: VRF Wrapper other than the one in config/networks.json; the local chain always needs it. */
  juryVrfWrapper?: string;
  /** SHI-348: blocks to wait before the jury number is revealed, instead of those in config/networks.json. */
  juryVrfConfirmations?: number;
  /**
   * SHI-246: accounts granted TREASURY_GUARDIAN_ROLE (may pause treasury outflows, nothing else).
   * `undefined` = default to the founder; an empty list is valid (no guardian).
   */
  treasuryGuardians?: string[];
  /**
   * SHI-245 (D6): "no launch without the Safe". Default false: the treasury is a Safe provisioned by the deploy.
   * `true` keeps the free-form `treasuryVault` (legacy dry runs and tests only; SHI-303 removes it).
   */
  allowLegacyEoaTreasury?: boolean;
  /** SHI-245: Safe v1.5.0 contract addresses override (local networks); default = canonical constants by chain id. */
  safeInfra?: SafeInfra & { codeHashes: { safeL2: string; safeProxyFactory: string; fallbackHandler: string } };
  /** SHI-245: already deployed SafeHandoffHelper; default = constants for the chain, else deployed by the script. */
  safeHandoffHelper?: string;
  initialMembershipTokens: bigint;
  /**
   * Explicit handoff choice. `undefined` = automatic: hand off to governance only when
   * `initialMembershipTokens > 0`. `true` requires founder power (fails early otherwise);
   * `false` keeps the community Admin-managed even when founder tokens are minted.
   */
  handoffToGovernance?: boolean;
  proposalThreshold: bigint;
  executionDelay: number;
  verifierPanelSize: number;
  verifierMin: number;
  maxPanelsPerEpoch: number;
  useVPTWeighting: boolean;
  maxWeightPerVerifier: number;
  cooldownAfterFraud: number;
  /** SHI-333: maximum share of each sale committed to investors (bps). */
  investorShareCapBps: number;
  /** SHI-333: part of the rest after investors that goes to work positions (bps); the treasury takes the remainder. */
  workShareBps: number;
  vptMetadataURI: string;
};

let deploymentSignerPromise: Promise<any> | null = null;
let lastRpcOperationAt = 0;

type TxResponseLike = {
  hash: string;
  wait: () => Promise<{ blockNumber?: number }>;
};

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function paceRpc(label: string): Promise<void> {
  const delayMs = rpcDelayMs(networkName());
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

function getTxOverrides(): TxOverrides {
  return txOverridesFromEnv(networkName());
}

/** What the deployer paid since `before`, in the currency of the network. The gas of other senders is not counted. */
export async function reportDeployerCost(deployer: string, before: bigint): Promise<void> {
  const spent = before - (await ethers.provider.getBalance(deployer));
  console.log(`⛽ Paid by the deployer: ${ethers.formatEther(spent)}`);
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
  paramController: string;
  commerceDisputes: string;
  marketplace: string;
  housingManager: string;
  storeCatalog: string;
  sbtPermissions: string;
  positionSanctions: string;
  projectFactory: string;
};

const DEPLOYMENTS_DIR = path.join(process.cwd(), "deployments");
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

export function assertStrictStagingMode(net: string): void {
  if (!DEPLOY_NETWORKS.includes(net)) {
    throw new Error(
      `Strict staging mode only supports ${DEPLOY_NETWORKS.join(", ")}. Received network=${net}.`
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

const LOCAL_CHAIN_ID = 31337;

/** Production networks are refused for every Safe step (provision, handoff, verify) until the SHI-244 contracts are audited (S12). */
async function assertSafeFlowChainAllowed(): Promise<void> {
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  if (chainId !== LOCAL_CHAIN_ID && networkByChainId(chainId).isProduction) {
    throw new Error("Safe treasury flow is refused on mainnet until an independent audit of the guard exists (SHI-244 S21)");
  }
}

async function resolveSafeInfra(
  config: Pick<CommunityDeployConfig, "safeInfra">,
): Promise<{ infra: SafeInfra; codeHashes: NonNullable<CommunityDeployConfig["safeInfra"]>["codeHashes"] }> {
  await assertSafeFlowChainAllowed();
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  if (config.safeInfra) {
    const { codeHashes, ...infra } = config.safeInfra;
    return { infra, codeHashes };
  }
  const c = loadSafeConstants(chainId);
  return {
    infra: { safeL2: c.safeL2, safeProxyFactory: c.safeProxyFactory, fallbackHandler: c.fallbackHandler },
    codeHashes: c.codeHashes,
  };
}

/**
 * What a deploy needs from the network, checked before the first transaction: that deploys are allowed there, the
 * Chainlink wrapper that draws the juries and, unless the treasury is a plain account, the contracts of Safe.
 */
export async function assertNetworkReady(config: JuryVrfOverrides & Pick<CommunityDeployConfig, "allowLegacyEoaTreasury" | "safeInfra">) {
  assertStrictStagingMode(networkName());
  getTxOverrides();
  const juryVrf = await resolveJuryVrf(ethers.provider, config);
  if (config.allowLegacyEoaTreasury) return { juryVrf };
  const safe = await resolveSafeInfra(config);
  await assertSafeInfraCodeHashes(ethers.provider, safe.infra, safe.codeHashes);
  return { juryVrf, safe };
}

/** Guardians a verify/handoff script expects when no config object is at hand: env list, else founder, else deployer. */
export function treasuryGuardiansFromEnv(deployer?: string): string[] {
  const fromList = (process.env.TREASURY_GUARDIANS ?? "").split(",").map((a) => a.trim()).filter(Boolean);
  if (fromList.length > 0) return resolveTreasuryGuardians({ founderAddress: fromList[0], treasuryGuardians: fromList });
  const founder = process.env.FOUNDER_ADDRESS || deployer;
  return founder ? resolveTreasuryGuardians({ founderAddress: founder }) : [];
}

/** SHI-246: configured guardians, defaulting to the founder; deduplicated, lower-cased for comparison only. */
export function resolveTreasuryGuardians(config: Pick<CommunityDeployConfig, "founderAddress" | "treasuryGuardians">): string[] {
  const list = config.treasuryGuardians ?? [config.founderAddress];
  const seen = new Set<string>();
  return list.filter((a) => {
    const k = a.toLowerCase();
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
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
    executionDelay: 21600,
    verifierPanelSize: 5,
    verifierMin: 3,
    maxPanelsPerEpoch: 20,
    useVPTWeighting: true,
    maxWeightPerVerifier: 1000,
    cooldownAfterFraud: 86400,
    investorShareCapBps: 5000,
    workShareBps: 5000,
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

/** The layer factories of the shared infra and their contracts. */
export const LAYER_FACTORIES = {
  governanceLayerFactory: "GovernanceLayerFactory",
  verificationLayerFactory: "VerificationLayerFactory",
  economicLayerFactory: "EconomicLayerFactory",
  commerceLayerFactory: "CommerceLayerFactory",
  coordinationLayerFactory: "CoordinationLayerFactory",
} as const satisfies Partial<Record<keyof SharedInfra, string>>;

export type LayerFactoryAddresses = Pick<SharedInfra, keyof typeof LAYER_FACTORIES>;

/**
 * SHI-337: a recorded factory from before a change of its code reverts in the middle of a community deploy. All of them
 * are compared first, and only the outdated ones are deployed again: the factories hold no community state.
 */
export async function replaceOutdatedLayerFactories(
  recorded: LayerFactoryAddresses,
): Promise<{ addresses: LayerFactoryAddresses; replaced: Array<keyof LayerFactoryAddresses> }> {
  const replaced: Array<keyof LayerFactoryAddresses> = [];
  for (const key of Object.keys(LAYER_FACTORIES) as Array<keyof LayerFactoryAddresses>) {
    const current = await readWithProgress(`compare ${LAYER_FACTORIES[key]} code`, () => runsCompiledCode(LAYER_FACTORIES[key], recorded[key]));
    if (!current) replaced.push(key);
  }
  const addresses = { ...recorded };
  if (replaced.length > 0) await syncDeploymentSignerNonce();
  for (const key of replaced) {
    console.warn(`⚠️ The recorded ${LAYER_FACTORIES[key]} (${recorded[key]}) does not run the current code. Deploying it again.`);
    addresses[key] = await (await deploy<unknown>(LAYER_FACTORIES[key])).getAddress();
  }
  return { addresses, replaced };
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
    const recorded = existingShared as SharedInfra;
    const { addresses, replaced } = await replaceOutdatedLayerFactories({
      governanceLayerFactory: recorded.governanceLayerFactory,
      verificationLayerFactory: recorded.verificationLayerFactory,
      economicLayerFactory: recorded.economicLayerFactory,
      commerceLayerFactory: recorded.commerceLayerFactory,
      coordinationLayerFactory: recorded.coordinationLayerFactory,
    });
    if (replaced.length > 0) {
      saveDeploymentFile({ ...existing!, timestamp: new Date().toISOString(), addresses: { ...existing!.addresses, ...addresses } }, net);
      console.warn(
        "⚠️ Update the layer factory addresses of the Manager's deploy wizard (NEXT_PUBLIC_*_LAYER_FACTORY):\n" +
          replaced.map((key) => `   ${LAYER_FACTORIES[key]}=${addresses[key]}`).join("\n"),
      );
    }
    return { ...recorded, ...addresses };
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

/**
 * Voting delay and period of a deployed Governor, in seconds. The values live in `contracts/libs/GovernanceTiming.sol`;
 * the scripts read them back, so what they record is always what the Governor applies.
 */
export async function readVotingTimes(governorAddress: string): Promise<{ votingDelay: number; votingPeriod: number }> {
  const governor = await ethers.getContractAt("ShiftGovernor", governorAddress);
  return { votingDelay: Number(await governor.votingDelay()), votingPeriod: Number(await governor.votingPeriod()) };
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
  const { votingDelay, votingPeriod } = await readVotingTimes(moduleAddresses.governor);
  await (await paramController.setGovernanceParams(
    communityId,
    votingDelay,
    votingPeriod,
    config.executionDelay,
    txOverrides,
  )).wait();
  // SHI-283 removed the eligibility params (minSeniority/minSBTs); holding-cap params keep their on-chain defaults.
  // SHI-333: investor cap and work/treasury split (defaults 50% and 50/50; governance can change them later).
  await (await paramController.setRevenuePolicy(
    communityId,
    config.investorShareCapBps,
    config.workShareBps,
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
    ["paramController", moduleAddresses.paramController],
    ["commerceDisputes", moduleAddresses.commerceDisputes],
    ["marketplace", moduleAddresses.marketplace],
    ["housingManager", moduleAddresses.housingManager],
    ["storeCatalog", moduleAddresses.storeCatalog],
    ["sbtPermissions", moduleAddresses.sbtPermissions],
    ["positionSanctions", moduleAddresses.positionSanctions],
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
  // Fail on an invalid authority configuration or network before spending any gas.
  resolveAuthorityMode(config);
  const { juryVrf, safe } = await assertNetworkReady(config);
  // Where the role history and the registry events of this community start
  const startBlock = await ethers.provider.getBlockNumber();
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const shared = await deploySharedInfraIfMissing();
  const accessManager = await deployAccessManager(deployer);
  const accessManagerAddress = await accessManager.getAddress();

  const communityRegistry = await ethers.getContractAt("CommunityRegistry", shared.communityRegistry, signer);
  const nextCommunityId = Number(await communityRegistry.nextCommunityId());

  // SHI-245: the treasury is a real Safe, created BEFORE anything that references `treasuryVault`.
  let treasurySafe: string | undefined;
  let safeInfra: SafeInfra | undefined;
  let safeCodeHashes: { safeL2: string; safeProxyFactory: string; fallbackHandler: string } | undefined;
  if (safe) {
    const infra = safe.infra;
    safeInfra = infra;
    safeCodeHashes = safe.codeHashes;
    ({ safe: treasurySafe } = await provisionTreasurySafe({
      signer,
      infra,
      codeHashes: safe.codeHashes,
      communityId: nextCommunityId,
      owners: [deployer],
      threshold: 1,
      txOverrides,
    }));
    config = { ...config, treasuryVault: treasurySafe };
    // An interrupted earlier run leaves a guard installed on this (deterministic) Safe that belongs to a stack that
    // was never registered. A fresh stack cannot replace it without an announced admin op, so stop here, before
    // deploying anything, with the recovery path spelled out.
    const installedGuard = ethers.getAddress("0x" + (await ethers.provider.getStorage(treasurySafe, SAFE_GUARD_SLOT)).slice(-40));
    if (installedGuard !== ethers.ZeroAddress) {
      throw new Error(
        `Treasury Safe ${treasurySafe} (community ${nextCommunityId}) already has guard ${installedGuard} installed by an interrupted earlier run. ` +
          `Resume that run from its deployment record (deployments/*.json) instead of redeploying, or, if it is abandoned, ` +
          `announce and execute setGuard/setModuleGuard on the Safe through that guard before retrying.`,
      );
    }
  }

  const membershipToken = await deploy<any>(
    "MembershipTokenERC20Votes",
    `${config.communityName} Membership`,
    `sMEM-${nextCommunityId}`,
    nextCommunityId,
    accessManagerAddress,
    shared.paramController,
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
    await membershipToken.getAddress(),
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
    shared.communityRegistry,
    requireAddress(config.treasuryStableToken, "treasuryStableToken"),
  );
  const revenueRouter = await deploy<any>(
    "RevenueRouter",
    accessManagerAddress,
    shared.paramController,
    await cohortRegistry.getAddress(),
    await valuableActionSBT.getAddress(),
    nextCommunityId,
    requireAddress(config.treasuryStableToken, "treasuryStableToken"),
  );
  // SHI-333: counts investor approvals (router/manager replacement) and currency objections; executes nothing.
  const investorApproval = await deploy<any>("InvestorApproval", accessManagerAddress, await cohortRegistry.getAddress());

  const treasuryAdapter = await deploy<any>("TreasuryAdapter", accessManagerAddress, shared.communityRegistry, nextCommunityId);

  // SHI-245 S4: guard installed (module guard first, then transaction guard) before the stack touches the Safe.
  let treasuryGuardAddress: string | undefined;
  let safeHandoffHelper: string | undefined;
  if (treasurySafe) {
    const chainId = Number((await ethers.provider.getNetwork()).chainId);
    let helper = config.safeHandoffHelper;
    if (!helper) {
      try {
        helper = loadSafeConstants(chainId).safeHandoffHelper ?? undefined;
      } catch {
        helper = undefined;
      }
    }
    if (!helper) {
      const deployedHelper = await deploy<any>("SafeHandoffHelper");
      helper = await deployedHelper.getAddress();
      console.log(`ℹ️  Deployed SafeHandoffHelper at ${helper}; record it in config/safe-deployments.json for this chain.`);
    }
    safeHandoffHelper = helper;
    // the helper is the guard's only delegatecall target: its code must be the audited artifact BEFORE the guard exists
    const helperArtifact = await hre.artifacts.readArtifact("SafeHandoffHelper");
    const helperCodehash = ethers.keccak256(helperArtifact.deployedBytecode);
    if (ethers.keccak256(await ethers.provider.getCode(helper)) !== helperCodehash) {
      throw new Error("SafeHandoffHelper code hash does not match the compiled artifact: refusing to deploy the guard");
    }
    const guard = await deploy<any>(
      "TreasuryPolicyGuard",
      treasurySafe,
      nextCommunityId,
      accessManagerAddress,
      await treasuryAdapter.getAddress(),
      shared.paramController,
      helper,
      helperCodehash,
    );
    treasuryGuardAddress = await guard.getAddress();
    await installTreasuryGuard({ signer, safe: treasurySafe, guard: treasuryGuardAddress, txOverrides });
    await (await treasuryAdapter.setGuard(treasuryGuardAddress, txOverrides)).wait();
  }
  const requestHub = await deploy<any>("RequestHub", shared.communityRegistry, nextCommunityId);
  const draftsManager = await deploy<any>(
    "DraftsManager",
    shared.communityRegistry,
    await governor.getAddress(),
    accessManagerAddress,
    nextCommunityId,
  );
  const sbtPermissions = await deploy<any>(
    "SBTPermissions",
    accessManagerAddress,
    nextCommunityId,
    await valuableActionSBT.getAddress(),
  );
  const commerceDisputes = await deploy<any>(
    "CommerceDisputes",
    accessManagerAddress,
    nextCommunityId,
    await sbtPermissions.getAddress(),
    shared.paramController,
  );
  const positionSanctions = await deploy<any>(
    "PositionSanctions",
    accessManagerAddress,
    nextCommunityId,
    await sbtPermissions.getAddress(),
    await revenueRouter.getAddress(),
  );
  const storeCatalog = await deploy<any>(
    "StoreCatalog",
    accessManagerAddress,
    nextCommunityId,
    await sbtPermissions.getAddress(),
  );
  // The only payment token is the treasury stablecoin (USDC)
  const marketplace = await deploy<any>(
    "Marketplace",
    accessManagerAddress,
    await revenueRouter.getAddress(),
    nextCommunityId,
    requireAddress(config.treasuryStableToken, "treasuryStableToken"),
    shared.paramController,
    await storeCatalog.getAddress(),
  );
  const housingManager = await deploy<any>(
    "HousingManager",
    accessManagerAddress,
    nextCommunityId,
  );
  const projectFactory = await deploy<any>("ProjectFactory", accessManagerAddress, nextCommunityId);
  const membershipInvites = await deploy<any>(
    "MembershipInvites",
    await credentialManager.getAddress(),
    shared.paramController,
    nextCommunityId,
  );
  const workOffers = await deploy<any>(
    "WorkOffers",
    accessManagerAddress,
    nextCommunityId,
    await sbtPermissions.getAddress(),
    shared.communityRegistry,
  );
  const juryRandomness = await deploy<any>(
    "JuryRandomness",
    accessManagerAddress,
    juryVrf.wrapper,
    juryVrf.confirmations,
  );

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
    paramController: shared.paramController,
    commerceDisputes: await commerceDisputes.getAddress(),
    marketplace: await marketplace.getAddress(),
    housingManager: await housingManager.getAddress(),
    storeCatalog: await storeCatalog.getAddress(),
    sbtPermissions: await sbtPermissions.getAddress(),
    positionSanctions: await positionSanctions.getAddress(),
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
    treasuryAdapter: await treasuryAdapter.getAddress(),
    investorApproval: await investorApproval.getAddress(),
    ...(treasurySafe && safeInfra
      ? {
          treasurySafe,
          treasuryGuard: treasuryGuardAddress,
          safeHandoffHelper,
          safeSingleton: safeInfra.safeL2,
          safeFallbackHandler: safeInfra.fallbackHandler,
          safeProxyFactory: safeInfra.safeProxyFactory,
          safeCodeHashes: safeCodeHashes!,
        }
      : {}),
    requestHub: await requestHub.getAddress(),
    draftsManager: await draftsManager.getAddress(),
    commerceDisputes: await commerceDisputes.getAddress(),
    marketplace: await marketplace.getAddress(),
    housingManager: await housingManager.getAddress(),
    storeCatalog: await storeCatalog.getAddress(),
    sbtPermissions: await sbtPermissions.getAddress(),
    positionSanctions: await positionSanctions.getAddress(),
    projectFactory: await projectFactory.getAddress(),
    membershipInvites: await membershipInvites.getAddress(),
    workOffers: await workOffers.getAddress(),
    juryRandomness: await juryRandomness.getAddress(),
  };

  saveDeploymentFile({
    network: networkName(),
    timestamp: new Date().toISOString(),
    deployer,
    communityId,
    addresses,
    configuration: {
      communityName: config.communityName,
      ...(await readVotingTimes(addresses.governor)), // seconds
      executionDelay: config.executionDelay,
      investorShareCapBps: config.investorShareCapBps,
      workShareBps: config.workShareBps,
      supportedTokens: config.supportedTokens,
    },
    startBlock,
  });

  return { communityId, addresses };
}

/** What VERIFY expects of a community that was wired with this config. */
const handoffExpectations = (config: CommunityDeployConfig): CommunityExpectations => ({
  treasuryGuardians: resolveTreasuryGuardians(config),
  commerceArbitrator: config.commerceArbitrator,
  investmentArbitrator: config.investmentArbitrator,
  workOffersArbitrator: config.workOffersArbitrator,
  allowMissingModules: false,
  juryVrf: config,
});

export async function wireCommunityRoles(
  communityId: number,
  addresses: CommunityStackAddresses,
  config: CommunityDeployConfig,
): Promise<AuthorityMode> {
  assertStrictStagingMode(networkName());
  const authorityMode = resolveAuthorityMode(config);
  await assertTreasuryRecorded(communityId, addresses); // before it sets the treasury of every module
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, signer);

  const adminRole = await accessManager.ADMIN_ROLE();
  const [signerIsAdmin] = await accessManager.hasRole(adminRole, deployer);
  if (!signerIsAdmin) {
    const [timelockIsAdmin] = await accessManager.hasRole(adminRole, addresses.timelock);
    if (timelockIsAdmin && authorityMode === "governance-managed") {
      // An earlier run was interrupted after giving ADMIN_ROLE up: only what does not need it can be left.
      await handoffCommunityToGovernance(addresses, communityId, handoffExpectations(config));
      return authorityMode;
    }
    throw new Error(
      "Role wiring requires the signer to hold AccessManager ADMIN_ROLE; this community looks already handed off to governance.",
    );
  }

  const verifierPowerToken = await ethers.getContractAt("VerifierPowerToken1155", addresses.verifierPowerToken, signer);
  const valuableActionRegistry = await ethers.getContractAt("ValuableActionRegistry", addresses.valuableActionRegistry, signer);
  const positionManager = await ethers.getContractAt("PositionManager", addresses.positionManager, signer);
  const revenueRouter = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter, signer);
  const treasuryAdapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter, signer);
  const marketplace = await ethers.getContractAt("Marketplace", addresses.marketplace, signer);
  const commerceDisputes = await ethers.getContractAt("CommerceDisputes", addresses.commerceDisputes, signer);

  const setRole = async (targetAddress: string, selectors: string[], roleId: bigint) => {
    await (await accessManager.setTargetFunctionRole(targetAddress, selectors, roleId, txOverrides)).wait();
  };

  const grantRole = (roleId: bigint, account: string) => grantWithoutDelay(accessManager, roleId, account, txOverrides);

  // The timelock receives AccessManager ADMIN_ROLE only at handoff time (Admin-managed -> Governance-managed).

  // Canonical matrix: apps/web/lib/deploy/access-matrix.json (SHI-233). Every signature is resolved against the
  // compiled ABI, so a stale entry fails here instead of silently wiring nothing.
  for (const step of roleWiringPlan(addresses as unknown as Record<string, string | undefined>, adminRole)) {
    const iface = (await ethers.getContractFactory(step.contract)).interface;
    await setRole(step.target, step.signatures.map((signature) => iface.getFunction(signature)!.selector), step.role);
  }

  for (const { role, holder } of MODULE_ROLE_HOLDERS) await grantRole(accessRoleId(role), addresses[holder] as string);

  // Freeze wiring: policy readers and the housing treasury are set once, while the deployer still holds ADMIN_ROLE.
  const cohortRegistry = await ethers.getContractAt("CohortRegistry", addresses.cohortRegistry, signer);
  if ((await cohortRegistry.paramController()).toLowerCase() !== addresses.paramController.toLowerCase()) {
    await (await cohortRegistry.setParamController(addresses.paramController, txOverrides)).wait();
  }
  const housingManager = await ethers.getContractAt("HousingManager", addresses.housingManager, signer);
  if ((await housingManager.paramController()).toLowerCase() !== addresses.paramController.toLowerCase()) {
    await (await housingManager.setParamController(addresses.paramController, txOverrides)).wait();
  }
  // The housing treasury is the community treasury (the Safe in the Safe flow), read from the registry so it has one source.
  const registryForTreasury = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry, signer);
  const communityTreasury = (await registryForTreasury.getCommunityModules(communityId)).treasuryVault;
  if ((await housingManager.communityTreasury()).toLowerCase() !== communityTreasury.toLowerCase()) {
    await (await housingManager.setCommunityTreasury(communityTreasury, txOverrides)).wait();
  }

  // SHI-246: guardians can pause treasury outflows (never unpause, never spend); the grant is ordinary AccessManager.
  for (const guardian of resolveTreasuryGuardians(config)) await grantRole(Roles.TREASURY_GUARDIAN_ROLE, guardian);

  await wireGovernorInTimelock(addresses, signer, txOverrides);
  await dropTimelockRoles(addresses, signer, true, txOverrides);

  // A re-run of the wiring finds it already initialized.
  if (!(await verifierPowerToken.communityInitialized())) {
    await (await verifierPowerToken.initializeCommunity(config.vptMetadataURI, txOverrides)).wait();
  }

  await (await valuableActionRegistry.setValuableActionSBT(addresses.valuableActionSBT, txOverrides)).wait();
  await (await valuableActionRegistry.setIssuanceModule(addresses.positionManager, true, txOverrides)).wait();
  await (await valuableActionRegistry.setIssuanceModule(addresses.investmentCohortManager, true, txOverrides)).wait();
  await (await valuableActionRegistry.setIssuanceModule(addresses.credentialManager, true, txOverrides)).wait();
  await (await valuableActionRegistry.addFounder(config.founderAddress, txOverrides)).wait();

  await (await positionManager.setRevenueRouter(addresses.revenueRouter, txOverrides)).wait();
  const treasuryVault = addresses.treasurySafe ?? config.treasuryVault;
  await (await revenueRouter.setCommunityTreasury(treasuryVault, txOverrides)).wait();
  for (const token of config.supportedTokens) {
    await (await revenueRouter.setSupportedToken(token, true, txOverrides)).wait();
    await (await treasuryAdapter.setTokenAllowed(token, true, txOverrides)).wait();
    // SHI-245 (D4): spend limits are optional and OFF by default; only the legacy EOA flow keeps the old 10% cap.
    if (!addresses.treasurySafe) await (await treasuryAdapter.setCapBps(token, 1000, txOverrides)).wait();
  }
  if (addresses.treasurySafe && addresses.treasuryGuard) {
    const guard = await ethers.getContractAt("TreasuryPolicyGuard", addresses.treasuryGuard, signer);
    if ((await guard.timelock()) === ethers.ZeroAddress) await (await guard.bindTimelock(addresses.timelock, txOverrides)).wait();
  }

  await (await commerceDisputes.setDisputeReceiver(addresses.marketplace, txOverrides)).wait();
  const storeCatalog = await ethers.getContractAt("StoreCatalog", addresses.storeCatalog, signer);
  await (await storeCatalog.setCommunityActive(true, txOverrides)).wait();
  // Housing sells its stays through the store as a stock provider
  await (await storeCatalog.setStockProvider(addresses.housingManager, true, txOverrides)).wait();
  // Orders are paid in USDC: without this every purchase reverts `RoutingUnavailable`.
  await (await revenueRouter.setSupportedToken(config.treasuryStableToken, true, txOverrides)).wait();
  // SHI-295: the arbitrator is optional and no provider is assumed.
  if (config.commerceArbitrator) {
    if ((await ethers.provider.getCode(config.commerceArbitrator)) === "0x") {
      throw new Error(`Commerce arbitrator ${config.commerceArbitrator} has no contract code`);
    }
    await (await commerceDisputes.setArbitrator(config.commerceArbitrator, "0x", txOverrides)).wait();
  }
  await wireInvestorContracts(addresses, signer, txOverrides, config.investmentArbitrator);
  await wireMembershipInvites(communityId, addresses, signer, txOverrides, grantRole);
  await wireTreasuryCollection(addresses, signer, txOverrides);
  await wireWorkOffers(communityId, addresses, signer, txOverrides, config.workOffersArbitrator);
  await wireJuryRandomness(addresses, signer, txOverrides, grantRole, config);

  // Founder power is minted BEFORE any handoff so governance never takes over a community with zero votes.
  if (config.initialMembershipTokens > 0n) {
    await mintFounderTokensOnce(addresses, config.founderAddress, config.initialMembershipTokens);
  }
  // An earlier run that died during the mint can leave the deployer holding the minter role.
  await revokeDeployerMinter(accessManager, deployer, txOverrides);

  // SHI-236: the deployer and the founder are real members (member SBT) while the deployer still holds ADMIN.
  await ensureCommunityMembers(addresses, [deployer, config.founderAddress], config.founderAddress);

  if (authorityMode === "governance-managed") {
    await handoffCommunityToGovernance(addresses, communityId, handoffExpectations(config));
  } else {
    // SHI-327 (R-07): the admin wallet approves credential applications itself while the community is Admin-managed.
    await grantRole(accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE"), deployer);
    console.log(adminManagedHandoffInstructions(networkName()));
  }

  return authorityMode;
}

/** SHI-333: the registry, the Marketplace and the approval contract point at each other, and role 22 is held. */
async function verifyInvestorWiring(
  addresses: CommunityStackAddresses,
  accessManager: any,
  investmentArbitrator: string | undefined,
): Promise<void> {
  if (!addresses.investorApproval) throw new Error("Deployment record has no InvestorApproval (stack predates SHI-333)");
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const cohortRegistry = await ethers.getContractAt("CohortRegistry", addresses.cohortRegistry);
  const marketplace = await ethers.getContractAt("Marketplace", addresses.marketplace);
  if (!same(await cohortRegistry.revenueRouter(), addresses.revenueRouter)) {
    throw new Error("CohortRegistry revenue router is not the community RevenueRouter");
  }
  if (!same(await cohortRegistry.cohortManager(), addresses.investmentCohortManager)) {
    throw new Error("CohortRegistry cohort manager is not the InvestmentCohortManager");
  }
  if (!same(await cohortRegistry.investorApproval(), addresses.investorApproval)) {
    throw new Error("CohortRegistry investor approval is not the deployed InvestorApproval");
  }
  if (!same(await marketplace.investorApproval(), addresses.investorApproval)) {
    throw new Error("Marketplace investor approval is not the deployed InvestorApproval");
  }
  // A Marketplace router unknown to the registry makes investment-currency settlements revert.
  if (!same(await marketplace.revenueRouter(), addresses.revenueRouter)) {
    throw new Error("Marketplace revenue router is not the community RevenueRouter");
  }
  if (investmentArbitrator) {
    const manager = await ethers.getContractAt("InvestmentCohortManager", addresses.investmentCohortManager);
    if (!same(await manager.arbitrator(), investmentArbitrator)) {
      throw new Error("InvestmentCohortManager arbitrator differs from INVESTMENT_ARBITRATOR");
    }
  }
}

/**
 * SHI-333 investor wiring. The registry accepts investments and payments only from the exact cohort manager and router it
 * stores, and both the registry and the Marketplace ask the approval contract before replacing them. Safe to re-run:
 * every value is read first and only a differing one is sent; the approval contract is set once (when still zero).
 */
async function wireInvestorContracts(
  addresses: CommunityStackAddresses,
  signer: any,
  txOverrides: TxOverrides,
  investmentArbitrator: string | undefined,
): Promise<void> {
  if (!addresses.investorApproval) {
    throw new Error("InvestorApproval is not deployed for this community (stack predates SHI-333): redeploy the community.");
  }
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const cohortRegistry = await ethers.getContractAt("CohortRegistry", addresses.cohortRegistry, signer);
  const marketplace = await ethers.getContractAt("Marketplace", addresses.marketplace, signer);
  if ((await cohortRegistry.investorApproval()) === ethers.ZeroAddress) {
    await (await cohortRegistry.setInvestorApproval(addresses.investorApproval, txOverrides)).wait();
  }
  if (!same(await cohortRegistry.revenueRouter(), addresses.revenueRouter)) {
    await (await cohortRegistry.setRevenueRouter(addresses.revenueRouter, txOverrides)).wait();
  }
  if (!same(await cohortRegistry.cohortManager(), addresses.investmentCohortManager)) {
    await (await cohortRegistry.setCohortManager(addresses.investmentCohortManager, txOverrides)).wait();
  }
  if ((await marketplace.investorApproval()) === ethers.ZeroAddress) {
    await (await marketplace.setInvestorApproval(addresses.investorApproval, txOverrides)).wait();
  }
  if (!same(await marketplace.revenueRouter(), addresses.revenueRouter)) {
    await (await marketplace.setRevenueRouter(addresses.revenueRouter, txOverrides)).wait();
  }
  // Optional, like the commerce arbitrator: without one, rounds with milestones cannot be created.
  if (investmentArbitrator) {
    if ((await ethers.provider.getCode(investmentArbitrator)) === "0x") {
      throw new Error(`Investment arbitrator ${investmentArbitrator} has no contract code`);
    }
    const manager = await ethers.getContractAt("InvestmentCohortManager", addresses.investmentCohortManager, signer);
    if (!same(await manager.arbitrator(), investmentArbitrator)) {
      await (await manager.setArbitrator(investmentArbitrator, "0x", txOverrides)).wait();
    }
  }
}

/**
 * Opt-in for a community deployed before MembershipInvites, WorkOffers or JuryRandomness existed: the handoff may continue without them
 * and VERIFY reports them as warnings.
 */
const allowMissingModulesFromEnv = () => isTruthyEnvFlag(process.env.ALLOW_MISSING_MODULES);

/** Opt-in to hand off with an RPC that does not serve the role history: a wallet that keeps some power may go unseen. */
const allowUnreadRoleHistoryFromEnv = () => isTruthyEnvFlag(process.env.ALLOW_UNREAD_ROLE_HISTORY);

/**
 * True when the record has no such module and that was explicitly accepted. Never accepted while the registry lists one:
 * then the record is incomplete and the module would go unchecked.
 */
async function isAcceptedAsMissing(
  communityId: number,
  addresses: CommunityStackAddresses,
  module: { name: string; key: string; address: string | undefined },
  allowMissing: boolean,
): Promise<boolean> {
  if (module.address) return false;
  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
  const registered: string = await registry.extensionModules(communityId, module.key);
  if (registered !== ethers.ZeroAddress) {
    throw new Error(`Deployment record has no ${module.name}, but the registry lists ${module.name} at ${registered}: add it to the record`);
  }
  if (!allowMissing) {
    throw new Error(
      `Deployment record has no ${module.name}. If the community was deployed before that module existed, set ALLOW_MISSING_MODULES=true ` +
        "to continue without it; after the governance handoff only a vote can add it.",
    );
  }
  console.warn(`⚠️  Deployment record has no ${module.name}: accepted with ALLOW_MISSING_MODULES, not verified.`);
  return true;
}

/** CommunityRegistry extension key of MembershipInvites. */
const MEMBERSHIP_INVITES_KEY = ethers.id("membershipInvites");

/**
 * The same as the deploy wizard: the module may issue the member credential of whoever accepts an invitation, and the
 * community finds it under its extension key. Runs before any handoff and is safe to re-run.
 */
async function wireMembershipInvites(
  communityId: number,
  addresses: CommunityStackAddresses,
  signer: any,
  txOverrides: TxOverrides,
  grantRole: (roleId: bigint, account: string) => Promise<void>,
): Promise<void> {
  if (!addresses.membershipInvites) {
    throw new Error("MembershipInvites is not deployed for this community (the record has none): redeploy the community.");
  }
  await grantRole(Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, addresses.membershipInvites);
  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry, signer);
  const registered: string = await registry.extensionModules(communityId, MEMBERSHIP_INVITES_KEY);
  if (registered.toLowerCase() !== addresses.membershipInvites.toLowerCase()) {
    await (await registry.setExtensionModule(communityId, MEMBERSHIP_INVITES_KEY, addresses.membershipInvites, txOverrides)).wait();
  }
}

/** What `wireMembershipInvites` leaves in place, read from the chain. */
async function verifyMembershipInvitesWiring(communityId: number, addresses: CommunityStackAddresses, allowMissing: boolean): Promise<void> {
  const module = { name: "MembershipInvites", key: MEMBERSHIP_INVITES_KEY, address: addresses.membershipInvites };
  if (await isAcceptedAsMissing(communityId, addresses, module, allowMissing)) return;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const invites = await ethers.getContractAt("MembershipInvites", addresses.membershipInvites);
  if (!same(await registry.extensionModules(communityId, MEMBERSHIP_INVITES_KEY), addresses.membershipInvites)) {
    throw new Error("MembershipInvites is not registered as the community's membershipInvites extension module");
  }
  if (
    Number(await invites.communityId()) !== communityId ||
    !same(await invites.credentials(), addresses.credentialManager) ||
    !same(await invites.params(), addresses.paramController)
  ) {
    throw new Error("MembershipInvites belongs to another community, CredentialManager or ParamController");
  }
  await assertHoldsRole(
    accessManager, Roles.CREDENTIAL_MANAGER_APPROVER_ROLE, "CREDENTIAL_MANAGER_APPROVER_ROLE", addresses.membershipInvites, "MembershipInvites",
  );
}

/** SHI-351: the hub keeps the community it was deployed for; one built for another takes no requests here. */
async function verifyRequestHub(communityId: number, addresses: CommunityStackAddresses, allowMissing: boolean): Promise<void> {
  const hub = await ethers.getContractAt("RequestHub", addresses.requestHub);
  const getter = hub.interface.getFunction("communityId")!.selector.slice(2);
  if (!(await ethers.provider.getCode(addresses.requestHub)).toLowerCase().includes(getter)) {
    const old = "RequestHub does not say which community it serves (stack predates SHI-351)";
    if (!allowMissing) throw new Error(`${old}: redeploy the community, or set ALLOW_MISSING_MODULES=true to continue with it.`);
    console.warn(`⚠️  ${old}: accepted with ALLOW_MISSING_MODULES, not verified.`);
    return;
  }
  if (
    Number(await hub.communityId()) !== communityId ||
    (await hub.communityRegistry()).toLowerCase() !== addresses.communityRegistry.toLowerCase()
  ) {
    throw new Error("RequestHub belongs to another community or registry");
  }
}

async function treasuryCollectionCall(addresses: CommunityStackAddresses, signer?: any) {
  const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter, signer);
  const router = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter);
  return { adapter, selector: router.interface.getFunction("withdrawTreasury")!.selector };
}

/**
 * SHI-352: the treasury's part of every sale waits in the RevenueRouter until the Safe withdraws it, and the Safe only
 * sends calls registered in the adapter. The router is not made an allowed destination: tokens sent to it are lost.
 * Needs the AccessManager ADMIN_ROLE, so it runs before any handoff. Not sent again once the chain shows it.
 */
async function wireTreasuryCollection(addresses: CommunityStackAddresses, signer: any, txOverrides: TxOverrides): Promise<void> {
  const { adapter, selector } = await treasuryCollectionCall(addresses, signer);
  if (!(await adapter.callAllowed(addresses.revenueRouter, selector))) {
    await (await adapter.setCallAllowed(addresses.revenueRouter, selector, true, txOverrides)).wait();
  }
}

/** SHI-352: what `wireTreasuryCollection` leaves in place, read from the chain. */
async function verifyTreasuryCollection(addresses: CommunityStackAddresses): Promise<void> {
  const { adapter, selector } = await treasuryCollectionCall(addresses);
  if (!(await adapter.callAllowed(addresses.revenueRouter, selector))) {
    throw new Error("The treasury cannot collect its sales revenue: TreasuryAdapter does not allow RevenueRouter.withdrawTreasury");
  }
  // The guard refuses every call to an allowed token, also a registered one.
  if (await adapter.tokenAllowed(addresses.revenueRouter)) {
    throw new Error("The treasury cannot collect its sales revenue: RevenueRouter is an allowed token of TreasuryAdapter");
  }
}

/** CommunityRegistry extension key of WorkOffers. */
const WORK_OFFERS_KEY = ethers.id("workOffers");

/**
 * SHI-337: the community finds the module under its extension key and the treasury may publish offers through its
 * adapter. Needs the registry admin and the AccessManager ADMIN_ROLE, so it runs before any handoff. Safe to re-run:
 * every value is read first and only a differing one is sent.
 */
async function wireWorkOffers(
  communityId: number,
  addresses: CommunityStackAddresses,
  signer: any,
  txOverrides: TxOverrides,
  arbitrator: string | undefined,
): Promise<void> {
  if (!addresses.workOffers) {
    throw new Error("WorkOffers is not deployed for this community (stack predates SHI-337): redeploy the community.");
  }
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry, signer);
  const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter, signer);
  const offers = await ethers.getContractAt("WorkOffers", addresses.workOffers, signer);
  if (!same(await registry.extensionModules(communityId, WORK_OFFERS_KEY), addresses.workOffers)) {
    await (await registry.setExtensionModule(communityId, WORK_OFFERS_KEY, addresses.workOffers, txOverrides)).wait();
  }
  const publish = offers.interface.getFunction("publish")!.selector;
  if (!(await adapter.callAllowed(addresses.workOffers, publish))) {
    await (await adapter.setCallAllowed(addresses.workOffers, publish, true, txOverrides)).wait();
  }
  if (arbitrator) {
    if ((await ethers.provider.getCode(arbitrator)) === "0x") {
      throw new Error(`Work offers arbitrator ${arbitrator} has no contract code`);
    }
    if (!same(await offers.arbitrator(), arbitrator)) {
      await (await offers.setArbitrator(arbitrator, "0x", txOverrides)).wait();
    }
  }
  if ((await offers.arbitrator()) === ethers.ZeroAddress) {
    console.log(
      "ℹ️  No work offer can be published yet: WorkOffers has no arbitrator. Set WORK_OFFERS_ARBITRATOR before the " +
        "deploy, or call WorkOffers.setArbitrator later from the community authority.",
    );
  }
}

/** SHI-337: what `wireWorkOffers` leaves in place, read from the chain. */
async function verifyWorkOffersWiring(
  communityId: number,
  addresses: CommunityStackAddresses,
  arbitrator: string | undefined,
  allowMissing: boolean,
): Promise<void> {
  const module = { name: "WorkOffers", key: WORK_OFFERS_KEY, address: addresses.workOffers };
  if (await isAcceptedAsMissing(communityId, addresses, module, allowMissing)) return;
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
  const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
  const offers = await ethers.getContractAt("WorkOffers", addresses.workOffers);
  if (!same(await registry.extensionModules(communityId, WORK_OFFERS_KEY), addresses.workOffers)) {
    throw new Error("WorkOffers is not registered as the community's workOffers extension module");
  }
  if (!same(await offers.communityRegistry(), addresses.communityRegistry) || Number(await offers.communityId()) !== communityId) {
    throw new Error("WorkOffers belongs to another community or registry");
  }
  if (!(await adapter.callAllowed(addresses.workOffers, offers.interface.getFunction("publish")!.selector))) {
    throw new Error("The treasury cannot publish work offers: TreasuryAdapter does not allow WorkOffers.publish");
  }
  if (await adapter.tokenAllowed(addresses.workOffers)) {
    throw new Error("The treasury cannot publish work offers: WorkOffers is an allowed token of TreasuryAdapter");
  }
  if (arbitrator && !same(await offers.arbitrator(), arbitrator)) {
    throw new Error("WorkOffers arbitrator differs from WORK_OFFERS_ARBITRATOR");
  }
}

type JuryAddresses = Pick<CommunityStackAddresses, "accessManager" | "engagements" | "juryRandomness">;

/**
 * SHI-348: the deployed provider answers to this community's AccessManager (one per community, so it proves the provider
 * belongs to it) and asks the Wrapper of this network. A local chain has no settings: any Wrapper is accepted there.
 */
async function assertJuryProvider(addresses: JuryAddresses, overrides: JuryVrfOverrides): Promise<void> {
  if (!addresses.juryRandomness) {
    throw new Error("JuryRandomness is not deployed for this community (stack predates SHI-348): redeploy the community.");
  }
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const provider = await ethers.getContractAt("JuryRandomness", addresses.juryRandomness);
  if (!same(await provider.authority(), addresses.accessManager)) {
    throw new Error("JuryRandomness belongs to another community: its authority is not this AccessManager");
  }
  const chainId = Number((await ethers.provider.getNetwork()).chainId);
  const expected = configuredJuryVrf(chainId, overrides);
  if (!expected && chainId !== 31337) throw new Error(`Chain ${chainId} has no Chainlink VRF wrapper`);
  const wrapper = await provider.wrapper();
  if (expected && !same(wrapper, expected.wrapper)) {
    throw new Error(`JuryRandomness uses the VRF wrapper ${wrapper}, expected ${expected.wrapper}`);
  }
  if (expected && Number(await provider.confirmations()) !== expected.confirmations) {
    throw new Error(`JuryRandomness waits ${await provider.confirmations()} confirmations, expected ${expected.confirmations}`);
  }
  const code = await ethers.provider.getCode(wrapper);
  if (code === "0x") throw new Error(`VRF wrapper ${wrapper} has no contract code`);
  assertNotMockVrfWrapper(chainId, code);
}

/**
 * SHI-348: Engagements may ask for the number, JuryRandomness may assign the jury, and Engagements knows its provider.
 * Until then every submission reverts. Safe to re-run: a setting already in place is not sent again.
 */
async function wireJuryRandomness(
  addresses: CommunityStackAddresses,
  signer: any,
  txOverrides: TxOverrides,
  grantRole: (roleId: bigint, account: string) => Promise<void>,
  overrides: JuryVrfOverrides,
): Promise<void> {
  await assertJuryProvider(addresses, overrides);
  await grantRole(Roles.JURY_RANDOMNESS_CALLER_ROLE, addresses.engagements);
  await grantRole(Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, addresses.juryRandomness);
  const engagements = await ethers.getContractAt("Engagements", addresses.engagements, signer);
  if ((await engagements.juryRandomness()).toLowerCase() !== addresses.juryRandomness.toLowerCase()) {
    await (await engagements.setJuryRandomness(addresses.juryRandomness, txOverrides)).wait();
  }
}

/** Where the role history of this community starts, when the record of the deploy is at hand. */
function deploymentStartBlock(addresses: Pick<CommunityStackAddresses, "accessManager">): number | undefined {
  const record = loadDeploymentFile();
  return record?.addresses.accessManager?.toLowerCase() === addresses.accessManager.toLowerCase() ? record.startBlock : undefined;
}

const recordedAccounts = (addresses: object): string[] =>
  Object.values(addresses).filter((value): value is string => typeof value === "string" && ethers.isAddress(value) && value !== ethers.ZeroAddress);

/** SHI-348: what `wireJuryRandomness` leaves in place, read from the chain, with nobody else holding either role. */
async function verifyJuryRandomnessWiring(
  addresses: CommunityStackAddresses,
  overrides: JuryVrfOverrides,
  allowMissing: boolean,
  grants: RoleGrants,
): Promise<void> {
  if (allowMissing && (!addresses.juryRandomness || addresses.juryRandomness === ethers.ZeroAddress)) {
    // Only an Engagements that predates the provider may go without it: otherwise the record is incomplete.
    const engagements = await ethers.getContractAt("Engagements", addresses.engagements);
    const selector = engagements.interface.getFunction("setJuryRandomness").selector.slice(2);
    if ((await ethers.provider.getCode(addresses.engagements)).toLowerCase().includes(selector)) {
      throw new Error("Deployment record has no JuryRandomness, but this Engagements draws its juries with one: add it to the record");
    }
    console.warn("⚠️  Deployment record has no JuryRandomness: accepted with ALLOW_MISSING_MODULES, not verified.");
    return;
  }
  await assertJuryProvider(addresses, overrides);
  const same = (a: string, b: string) => a.toLowerCase() === b.toLowerCase();
  const engagements = await ethers.getContractAt("Engagements", addresses.engagements);
  if (!same(await engagements.juryRandomness(), addresses.juryRandomness)) {
    throw new Error("Engagements does not use JuryRandomness: no work can be submitted");
  }
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const expected = [
    { role: Roles.VERIFIER_MANAGER_CALLER_ROLE, name: "VERIFIER_MANAGER_CALLER_ROLE", holder: addresses.engagements, who: "Engagements" },
    { role: Roles.JURY_RANDOMNESS_CALLER_ROLE, name: "JURY_RANDOMNESS_CALLER_ROLE", holder: addresses.engagements, who: "Engagements" },
    { role: Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE, name: "ENGAGEMENTS_JURY_ASSIGNER_ROLE", holder: addresses.juryRandomness, who: "JuryRandomness" },
  ];
  const signer = (await ethers.getSigners())[0]?.address;
  const known = recordedAccounts(addresses);
  for (const { role, name, holder, who } of expected) {
    await assertHoldsRole(accessManager, role, name, holder, who);
    for (const account of new Set([...known, ...(signer ? [signer] : []), ...grants.accounts(role)])) {
      // A grant that is not active yet counts too: it would become active after the handoff
      if (!same(account, holder) && (await accessManager.getAccess(role, account))[0] !== 0n) {
        const revoke = `cast send ${addresses.accessManager} "revokeRole(uint64,address)" ${role} ${account}`;
        throw new Error(
          `${account} holds ${name}, which only ${who} may hold. ` +
            (role === Roles.ENGAGEMENTS_JURY_ASSIGNER_ROLE
              ? `If it is a replaced provider, wait until none of its requests is pending. Then revoke the role with: ${revoke}`
              : `Revoke it with: ${revoke}`),
        );
      }
    }
  }
}

/**
 * SHI-236: defines the `community-member` credential type (verifier = `verifier`) and mints the member SBT to every
 * wallet in `members` that is not a member yet. Requires the signer to hold AccessManager ADMIN_ROLE (to define the
 * type and borrow the approver role), so it must run before any governance handoff. Idempotent.
 */
export async function ensureCommunityMembers(
  addresses: CommunityStackAddresses,
  members: string[],
  verifier: string,
): Promise<void> {
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const signerAddress = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, signer);
  const credentialManager = await ethers.getContractAt("CredentialManager", addresses.credentialManager, signer);

  const adminRole = await accessManager.ADMIN_ROLE();
  const [signerIsAdmin] = await accessManager.hasRole(adminRole, signerAddress);
  if (!signerIsAdmin) {
    throw new Error(
      "Member bootstrap requires the signer to hold AccessManager ADMIN_ROLE; this community looks already handed off. " +
        "Use scripts/hardhat/backfill-community-members.ts for the governance proposal.",
    );
  }

  const memberCourse = await credentialManager.MEMBER_COURSE();
  if (!(await credentialManager.getCourse(memberCourse)).exists) {
    await (await credentialManager.defineCourse(memberCourse, verifier, true, txOverrides)).wait();
  }

  const unique = [...new Set(members.map((member) => ethers.getAddress(member)))];
  const pending: string[] = [];
  for (const member of unique) {
    if (!(await credentialManager.isMember(member))) pending.push(member);
  }
  if (pending.length === 0) return;

  const approverRole = accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE");
  const [hadApprover] = await accessManager.hasRole(approverRole, signerAddress);
  if (!hadApprover) {
    await (await accessManager.grantRole(approverRole, signerAddress, 0, txOverrides)).wait();
  }
  try {
    for (const member of pending) {
      await (await credentialManager.grantCredential(memberCourse, member, txOverrides)).wait();
    }
  } finally {
    if (!hadApprover) {
      await (await accessManager.revokeRole(approverRole, signerAddress, txOverrides)).wait();
    }
  }
}

export type MemberBackfillProposal = {
  targets: string[];
  values: bigint[];
  calldatas: string[];
  description: string;
};

/**
 * SHI-236: Governor proposal payload for a governance-managed community that never got its member type or SBTs.
 * The timelock holds ADMIN_ROLE, so one proposal defines the type, borrows the approver role, grants the credentials
 * and gives the role back. Skips what already exists, so it is safe to build more than once.
 */
export async function buildMemberBackfillProposal(
  addresses: CommunityStackAddresses,
  members: string[],
  verifier: string,
): Promise<MemberBackfillProposal> {
  const credentialManager = await ethers.getContractAt("CredentialManager", addresses.credentialManager);
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const memberCourse = await credentialManager.MEMBER_COURSE();
  const approverRole = accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE");

  const targets: string[] = [];
  const calldatas: string[] = [];
  const add = (target: string, data: string) => {
    targets.push(target);
    calldatas.push(data);
  };

  if (!(await credentialManager.getCourse(memberCourse)).exists) {
    add(addresses.credentialManager, credentialManager.interface.encodeFunctionData("defineCourse", [memberCourse, verifier, true]));
  }
  const pending: string[] = [];
  for (const member of [...new Set(members.map((m) => ethers.getAddress(m)))]) {
    if (!(await credentialManager.isMember(member))) pending.push(member);
  }
  if (pending.length > 0) {
    // Only borrow the approver role when the timelock does not already hold it, so the proposal never strips it.
    const [timelockIsApprover] = await accessManager.hasRole(approverRole, addresses.timelock);
    if (!timelockIsApprover) {
      add(addresses.accessManager, accessManager.interface.encodeFunctionData("grantRole", [approverRole, addresses.timelock, 0]));
    }
    for (const member of pending) {
      add(addresses.credentialManager, credentialManager.interface.encodeFunctionData("grantCredential", [memberCourse, member]));
    }
    if (!timelockIsApprover) {
      add(addresses.accessManager, accessManager.interface.encodeFunctionData("revokeRole", [approverRole, addresses.timelock]));
    }
  }
  return {
    targets,
    values: targets.map(() => 0n),
    calldatas,
    description: "Define the community-member credential type and admit the founding members",
  };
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
    // Revoked even when an earlier attempt left it behind: a failed mint must not keep minting power.
    await revokeDeployerMinter(accessManager, deployer, txOverrides);
  }
}

/**
 * Mints only while the community has no supply. The founder bootstrap is the first mint, so a re-run does
 * not mint twice even if the founder has since transferred tokens away.
 */
export async function mintFounderTokensOnce(
  addresses: CommunityStackAddresses,
  founderAddress: string,
  amount: bigint,
): Promise<boolean> {
  const token = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken);
  if ((await token.totalSupply()) > 0n) return false;
  await mintFounderTokens(addresses, founderAddress, amount);
  return true;
}

/** The deployer mints only during the founder bootstrap; it must never keep that power. */
async function revokeDeployerMinter(accessManager: any, deployer: string, txOverrides: object): Promise<void> {
  const [held] = await accessManager.hasRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer);
  if (held) {
    await (await accessManager.revokeRole(Roles.MEMBERSHIP_TOKEN_MINTER_ROLE, deployer, txOverrides)).wait();
  }
}

function expectedSafeInfra(addresses: CommunityStackAddresses): { singleton: string; fallbackHandler: string } {
  if (!addresses.safeSingleton || !addresses.safeFallbackHandler) {
    throw new Error("Deployment record misses the Safe singleton / fallback handler addresses");
  }
  return { singleton: addresses.safeSingleton, fallbackHandler: addresses.safeFallbackHandler };
}

/** Hands the treasury Safe to the Timelock (owners [timelock], threshold 1); idempotent and fully re-verified. */
async function handoffTreasurySafe(signer: any, addresses: CommunityStackAddresses, checkAgain: () => Promise<void>): Promise<void> {
  await assertSafeFlowChainAllowed();
  const safeAddress = addresses.treasurySafe!;
  const guardAddress = addresses.treasuryGuard!;
  const txOverrides = getTxOverrides();
  const safe = new ethers.Contract(safeAddress, ["function getOwners() view returns (address[])"], ethers.provider);
  const infra = expectedSafeInfra(addresses);
  const expected = {
    singleton: infra.singleton,
    owners: [addresses.timelock],
    threshold: 1,
    fallbackHandler: infra.fallbackHandler,
    guard: guardAddress,
    moduleGuard: guardAddress,
    noModules: true,
  };
  const owners: string[] = await safe.getOwners();
  if (owners.length === 1 && owners[0].toLowerCase() === addresses.timelock.toLowerCase()) {
    await assertSafeConfig(ethers.provider, safeAddress, expected);
    return; // already handed off: no-op
  }
  const helper = addresses.safeHandoffHelper;
  if (!helper) throw new Error("Safe handoff requires the SafeHandoffHelper address");
  const artifact = await hre.artifacts.readArtifact("SafeHandoffHelper");
  const liveCode = await ethers.provider.getCode(helper);
  if (ethers.keccak256(liveCode) !== ethers.keccak256(artifact.deployedBytecode)) {
    throw new Error("SafeHandoffHelper code hash mismatch: refusing the delegatecall");
  }
  const guard = await ethers.getContractAt("TreasuryPolicyGuard", guardAddress, signer);
  if ((await guard.timelock()).toLowerCase() !== addresses.timelock.toLowerCase()) {
    throw new Error("TreasuryPolicyGuard is not bound to the community Timelock");
  }
  await checkAgain();
  await completeSafeHandoff({ signer, safe: safeAddress, helper, timelock: addresses.timelock, txOverrides });
  await assertSafeConfig(ethers.provider, safeAddress, expected);
}

/** What VERIFY compares with; whatever is left out comes from the environment, as in `verifyCommunityDeployment`. */
export type CommunityExpectations = {
  treasuryGuardians?: string[];
  commerceArbitrator?: string;
  investmentArbitrator?: string;
  workOffersArbitrator?: string;
  allowMissingModules?: boolean;
  allowUnreadRoleHistory?: boolean;
  juryVrf?: JuryVrfOverrides;
};

async function refuseOtherHolders(addresses: CommunityStackAddresses, deployer: string, grants: RoleGrants, timelockOnly = false): Promise<void> {
  const extra = await findExtraPowers(addresses, { grants, known: recordedAccounts(addresses), wallet: deployer, apart: deployer, timelockOnly });
  if (extra.length > 0) {
    throw new Error(`Refusing governance handoff: another wallet would keep the powers of the timelock. ${extra.join("; ")}`);
  }
}

function refuseUnreadHistory(grants: RoleGrants, expected: CommunityExpectations): void {
  if (grants.gap && !(expected.allowUnreadRoleHistory ?? allowUnreadRoleHistoryFromEnv())) {
    throw new Error(
      `Refusing governance handoff: the RPC does not serve the role history (${grants.gap}), so another wallet could keep the powers of the timelock unseen. ` +
        "Try again or use another RPC. If you checked every RoleGranted event of the AccessManager and the Timelock yourself, set ALLOW_UNREAD_ROLE_HISTORY=true.",
    );
  }
}

/**
 * The first check is several transactions old by now, and a grant made since then could not be revoked once the deployer
 * gave its powers up. Without ADMIN_ROLE, only the roles of the timelock stop the run, and only while the deployer can
 * still revoke them: an interrupted handoff has to be able to finish.
 */
async function assertNobodyElseGotPower(addresses: CommunityStackAddresses, deployer: string, expected: CommunityExpectations): Promise<void> {
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const [isAdmin] = await accessManager.hasRole(await accessManager.ADMIN_ROLE(), deployer);
  if (!isAdmin) {
    const timelock = await ethers.getContractAt("ShiftTimelockController", addresses.timelock);
    if (!(await timelock.hasRole(await timelock.DEFAULT_ADMIN_ROLE(), deployer))) return;
  }
  const grants = await readGrants(addresses, deploymentStartBlock(addresses));
  await refuseOtherHolders(addresses, deployer, grants, !isAdmin);
  if (!isAdmin) return;
  refuseUnreadHistory(grants, expected);
  await verifyJuryRandomnessWiring(
    addresses,
    expected.juryVrf ?? juryVrfOverridesFromEnv(),
    expected.allowMissingModules ?? allowMissingModulesFromEnv(),
    grants,
  );
}

/**
 * Everything VERIFY requires after the handoff, checked while the deployer can still fix it. Sends nothing. A handoff
 * that was interrupted passes: the Safe may already belong to the timelock.
 */
export async function assertReadyForHandoff(
  addresses: CommunityStackAddresses,
  communityId: number,
  deployer: string,
  expected: CommunityExpectations = {},
): Promise<void> {
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const adminRole = await accessManager.ADMIN_ROLE();
  const [deployerIsAdmin] = await accessManager.hasRole(adminRole, deployer);
  // A handoff interrupted after the deployer gave ADMIN_ROLE up can still be finished.
  const [timelockIsAdmin] = await accessManager.hasRole(adminRole, addresses.timelock);
  if (!deployerIsAdmin && !timelockIsAdmin) {
    throw new Error("Handoff requires the signer to hold AccessManager ADMIN_ROLE");
  }
  const grants = await verifyCommunityWiring(communityId, addresses, deployer, expected, true);
  // Once the deployer gave everything up there is nothing left to protect: the run finishes, and VERIFY names the wallet.
  if (deployerIsAdmin) {
    await refuseOtherHolders(addresses, deployer, grants);
    refuseUnreadHistory(grants, expected);
  }

  const registry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
  const ownAdmin =
    (await registry.communityAdmins(communityId, deployer)) || (await registry.communityAdmins(communityId, addresses.timelock));
  if (!ownAdmin || (await registry.communityAdminCount(communityId)) !== 1n) {
    throw new Error(
      "Refusing governance handoff: the CommunityRegistry admin must be only the deployer (or the timelock already), so that the timelock ends as the only one",
    );
  }
}

/**
 * Admin-managed -> Governance-managed handoff: grants the timelock AccessManager ADMIN_ROLE, renounces the signer's
 * timelock roles and revokes its ADMIN_ROLE. Run again after an interruption, it finishes what is left. Refuses when the community has no
 * founder voting power (totalSupply == 0), which would leave nobody able to govern.
 */
export async function handoffCommunityToGovernance(
  addresses: CommunityStackAddresses,
  communityId: number,
  expected: CommunityExpectations = {},
): Promise<void> {
  assertStrictStagingMode(networkName());
  await syncDeploymentSignerNonce();
  const signer = await getDeploymentSigner();
  const deployer = await signer.getAddress();
  const txOverrides = getTxOverrides();
  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager, signer);
  const membershipToken = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken, signer);
  const adminRole = await accessManager.ADMIN_ROLE();

  await assertReadyForHandoff(addresses, communityId, deployer, expected);
  const checkAgain = () => assertNobodyElseGotPower(addresses, deployer, expected);
  if (!(await accessManager.hasRole(adminRole, deployer))[0]) {
    // The Safe answers to its owner, not to the AccessManager, and its guard only lets it go to the timelock.
    if (addresses.treasurySafe && addresses.treasuryGuard) await handoffTreasurySafe(signer, addresses, checkAgain);
    await dropTimelockRoles(addresses, signer, false, txOverrides, checkAgain);
    return;
  }
  if ((await membershipToken.totalSupply()) === 0n) {
    throw new Error(
      "Refusing governance handoff: MembershipToken totalSupply is 0, so the founder has no voting power. " +
        "Mint founder power first (INITIAL_MEMBERSHIP_TOKENS > 0), then run the handoff.",
    );
  }
  // Before ADMIN is given up: nobody but governance can revoke it afterwards.
  await revokeDeployerMinter(accessManager, deployer, txOverrides);

  // SHI-245 S6/S7: the Safe goes to the Timelock while the deployer is still its owner and AccessManager admin.
  if (addresses.treasurySafe && addresses.treasuryGuard) {
    await handoffTreasurySafe(signer, addresses, checkAgain);
  }

  // SHI-282/SHI-286: no personal wallet survives the handoff. The member course verifier and the registry admin
  // move to the timelock while the deployer still holds ADMIN_ROLE and the creator slot in the registry.
  const credentialManager = await ethers.getContractAt("CredentialManager", addresses.credentialManager, signer);
  const memberCourse = await credentialManager.MEMBER_COURSE();
  const course = await credentialManager.getCourse(memberCourse);
  if (course.exists && course.verifier.toLowerCase() !== addresses.timelock.toLowerCase()) {
    await (await credentialManager.setCourseVerifier(memberCourse, addresses.timelock, txOverrides)).wait();
  }
  const communityRegistry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry, signer);
  if (!(await communityRegistry.communityAdmins(communityId, addresses.timelock))) {
    await checkAgain();
    await (await communityRegistry.transferCommunityAdmin(communityId, addresses.timelock, txOverrides)).wait();
  }

  await grantWithoutDelay(accessManager, adminRole, addresses.timelock, txOverrides);

  // SHI-327: the credential approver role the admin wallet held while Admin-managed does not survive the handoff.
  const approverRole = accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE");
  const [deployerIsApprover] = await accessManager.hasRole(approverRole, deployer);
  if (deployerIsApprover) {
    await (await accessManager.revokeRole(approverRole, deployer, txOverrides)).wait();
  }

  await dropTimelockRoles(addresses, signer, false, txOverrides, checkAgain);
  // Last, so that a run interrupted anywhere before can repeat everything.
  await checkAgain();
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
}

/**
 * The part of VERIFY that does not depend on who governs. `handoffPending` accepts a Safe already given to the timelock.
 * Returns the role history it read, for the checks that do depend on it.
 */
async function verifyCommunityWiring(
  communityId: number,
  addresses: CommunityStackAddresses,
  deployerAddress: string | undefined,
  expected: CommunityExpectations,
  handoffPending: boolean,
): Promise<RoleGrants> {
  const {
    treasuryGuardians,
    commerceArbitrator = process.env.COMMERCE_ARBITRATOR || undefined,
    investmentArbitrator = process.env.INVESTMENT_ARBITRATOR || undefined,
    workOffersArbitrator = process.env.WORK_OFFERS_ARBITRATOR || undefined,
    allowMissingModules = allowMissingModulesFromEnv(),
    juryVrf = juryVrfOverridesFromEnv(),
  } = expected;
  const accessManager = await ethers.getContractAt("AccessManager", addresses.accessManager);
  const verifierPowerToken = await ethers.getContractAt("VerifierPowerToken1155", addresses.verifierPowerToken);
  const revenueRouter = await ethers.getContractAt("RevenueRouter", addresses.revenueRouter);
  const marketplace = await ethers.getContractAt("Marketplace", addresses.marketplace);
  const communityRegistry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);

  // First: every other check reads the modules of the record.
  await assertRecordMatchesRegistry(communityId, addresses);
  const modules = await communityRegistry.getCommunityModules(communityId);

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

  // SHI-245 S8: every consumer of the treasury points at the guarded Safe.
  if (addresses.treasurySafe && addresses.treasuryGuard) {
    await assertSafeFlowChainAllowed();
    const safeAddr = addresses.treasurySafe.toLowerCase();
    if (String(modules.treasuryVault).toLowerCase() !== safeAddr) throw new Error("Registry treasuryVault is not the treasury Safe");
    const [timelockAdmin] = await accessManager.hasRole(await accessManager.ADMIN_ROLE(), addresses.timelock);
    /** Both settings are restricted to ADMIN_ROLE. */
    const manualStep = (contract: string, call: string) =>
      `${timelockAdmin ? "Pass a governance proposal that calls" : "From the admin wallet, call"} ${contract} ${call}, and run this again.`;
    if ((await revenueRouter.communityTreasuries()).toLowerCase() !== safeAddr) {
      throw new Error(
        "RevenueRouter treasury is not the Safe. " + manualStep(addresses.revenueRouter, `setCommunityTreasury(${addresses.treasurySafe})`),
      );
    }
    const adapter = await ethers.getContractAt("TreasuryAdapter", addresses.treasuryAdapter);
    if ((await adapter.guard()).toLowerCase() !== addresses.treasuryGuard.toLowerCase()) throw new Error("TreasuryAdapter guard is not set");
    const infra = expectedSafeInfra(addresses);
    // S20: the Safe contracts must still carry the code recorded at deploy time (and the canonical one on known chains)
    if (!addresses.safeCodeHashes || !addresses.safeProxyFactory) {
      throw new Error("Deployment record misses the Safe code hashes / proxy factory");
    }
    await assertSafeInfraCodeHashes(
      ethers.provider,
      { safeL2: infra.singleton, safeProxyFactory: addresses.safeProxyFactory, fallbackHandler: infra.fallbackHandler },
      addresses.safeCodeHashes,
    );
    try {
      const canonical = loadSafeConstants(Number((await ethers.provider.getNetwork()).chainId)).codeHashes;
      for (const k of ["safeL2", "safeProxyFactory", "fallbackHandler"] as const) {
        if (canonical[k].toLowerCase() !== addresses.safeCodeHashes[k].toLowerCase()) {
          throw new Error(`Recorded ${k} code hash differs from the canonical one`);
        }
      }
    } catch (e) {
      if (String(e).includes("differs from the canonical")) throw e; // chains without constants (local) skip this
    }
    const safeRead = new ethers.Contract(
      addresses.treasurySafe,
      ["function getOwners() view returns (address[])", "function getThreshold() view returns (uint256)"],
      ethers.provider,
    );
    // governance-managed: exactly [timelock], threshold 1; admin-managed: exactly the known deployer (never the live value)
    if (!timelockAdmin && !deployerAddress) throw new Error("VERIFY of an admin-managed Safe needs the deployer address");
    const liveOwners: string[] = await safeRead.getOwners();
    const alreadyMoved =
      handoffPending && liveOwners.length === 1 && liveOwners[0].toLowerCase() === addresses.timelock.toLowerCase();
    // The timelock governs but the Safe stayed with the deployer: only a new run of the handoff may go on from here.
    const leftBehind =
      timelockAdmin && Boolean(deployerAddress) && liveOwners.length === 1 && liveOwners[0].toLowerCase() === deployerAddress!.toLowerCase();
    if (leftBehind && !handoffPending) {
      throw new Error("The deployer still owns the treasury Safe. Run the governance handoff again: it finishes what is left.");
    }
    const owners = (timelockAdmin && !leftBehind) || alreadyMoved ? [addresses.timelock] : [deployerAddress!];
    const threshold = 1;
    await assertSafeConfig(ethers.provider, addresses.treasurySafe, {
      singleton: infra.singleton,
      owners,
      threshold,
      fallbackHandler: infra.fallbackHandler,
      guard: addresses.treasuryGuard,
      moduleGuard: addresses.treasuryGuard,
      noModules: true,
    });
    // the guard must be bound to the real Timelock and pin the audited helper code
    const guardRead = await ethers.getContractAt("TreasuryPolicyGuard", addresses.treasuryGuard);
    if ((await guardRead.timelock()).toLowerCase() !== addresses.timelock.toLowerCase()) {
      throw new Error(
        "TreasuryPolicyGuard is not bound to the community Timelock. " +
          manualStep(addresses.treasuryGuard, `bindTimelock(${addresses.timelock})`),
      );
    }
    const helperArtifact = await hre.artifacts.readArtifact("SafeHandoffHelper");
    if ((await guardRead.handoffHelperCodehash()) !== ethers.keccak256(helperArtifact.deployedBytecode)) {
      throw new Error("TreasuryPolicyGuard pins a different SafeHandoffHelper code hash than the audited artifact");
    }
    if ((await guardRead.handoffHelper()).toLowerCase() !== (addresses.safeHandoffHelper ?? "").toLowerCase()) {
      throw new Error("TreasuryPolicyGuard helper differs from the recorded SafeHandoffHelper");
    }
  }

  // SHI-246 S7: every expected guardian holds the role (AccessManager has no member enumeration, so "no extra
  // guardians" is checked by the indexed RoleGranted/RoleRevoked history in the Manager, not here).
  const expectedGuardians =
    treasuryGuardians ?? (addresses.treasuryGuard ? treasuryGuardiansFromEnv(deployerAddress) : []);
  if (addresses.treasuryGuard && expectedGuardians.length === 0) {
    throw new Error("VERIFY of a guarded treasury needs at least one expected guardian (TREASURY_GUARDIANS / FOUNDER_ADDRESS)");
  }
  for (const guardian of expectedGuardians) {
    const [isGuardian] = await accessManager.hasRole(Roles.TREASURY_GUARDIAN_ROLE, guardian);
    if (!isGuardian) throw new Error(`Treasury guardian ${guardian} is missing TREASURY_GUARDIAN_ROLE`);
  }


  const storeCatalog = await ethers.getContractAt("StoreCatalog", addresses.storeCatalog);
  if (!(await storeCatalog.communityActive())) {
    throw new Error("StoreCatalog not activated for community");
  }
  if (!(await storeCatalog.stockProviders(addresses.housingManager))) {
    throw new Error("HousingManager is not an approved stock provider in the StoreCatalog");
  }

  if ((await revenueRouter.communityTreasuries()).toLowerCase() === ethers.ZeroAddress) {
    throw new Error("RevenueRouter treasury is not set");
  }

  // Commerce wiring (SHI-290/SHI-295).
  const paymentToken = await marketplace.usdc();
  if (!(await revenueRouter.supportedTokens(paymentToken))) {
    throw new Error("RevenueRouter does not support the store payment token (purchases would revert RoutingUnavailable)");
  }
  const commerceDisputes = await ethers.getContractAt("CommerceDisputes", addresses.commerceDisputes);
  if ((await commerceDisputes.disputeReceiver()).toLowerCase() !== addresses.marketplace.toLowerCase()) {
    throw new Error("CommerceDisputes dispute receiver is not the Marketplace");
  }
  if (commerceArbitrator && (await commerceDisputes.arbitrator()).toLowerCase() !== commerceArbitrator.toLowerCase()) {
    throw new Error("CommerceDisputes arbitrator differs from COMMERCE_ARBITRATOR");
  }
  await verifyInvestorWiring(addresses, accessManager, investmentArbitrator);
  await verifyRequestHub(communityId, addresses, allowMissingModules);
  await verifyMembershipInvitesWiring(communityId, addresses, allowMissingModules);
  await verifyTreasuryCollection(addresses);
  await verifyWorkOffersWiring(communityId, addresses, workOffersArbitrator, allowMissingModules);
  const grants = await readGrants(addresses, deploymentStartBlock(addresses));
  await verifyJuryRandomnessWiring(addresses, juryVrf, allowMissingModules, grants);
  await assertAccessWiring(addresses, allowMissingModules);
  await assertGovernorInTimelock(addresses);

  const deployer = deployerAddress ?? (await ethers.getSigners())[0].address;

  // SHI-236: the member credential type exists and the deployer holds the member SBT.
  const credentialManager = await ethers.getContractAt("CredentialManager", addresses.credentialManager);
  if (!(await credentialManager.getCourse(await credentialManager.MEMBER_COURSE())).exists) {
    throw new Error("CredentialManager is missing the community-member credential type");
  }
  if (!(await credentialManager.isMember(deployer))) {
    throw new Error("Deployer wallet does not hold the community-member SBT");
  }
  return grants;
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
  treasuryGuardians?: string[],
  commerceArbitrator: string | undefined = process.env.COMMERCE_ARBITRATOR || undefined,
  investmentArbitrator: string | undefined = process.env.INVESTMENT_ARBITRATOR || undefined,
  workOffersArbitrator: string | undefined = process.env.WORK_OFFERS_ARBITRATOR || undefined,
  allowMissingModules: boolean = allowMissingModulesFromEnv(),
  juryVrf: JuryVrfOverrides = juryVrfOverridesFromEnv(),
): Promise<AuthorityMode> {
  assertStrictStagingMode(networkName());
  const grants = await verifyCommunityWiring(
    communityId,
    addresses,
    deployerAddress,
    { treasuryGuardians, commerceArbitrator, investmentArbitrator, workOffersArbitrator, allowMissingModules, juryVrf },
    false,
  );
  const deployer = deployerAddress ?? (await ethers.getSigners())[0].address;
  const accessManager = await ethers.getContractAt("AccessManager", addresses.accessManager);
  const communityRegistry = await ethers.getContractAt("CommunityRegistry", addresses.communityRegistry);
  const credentialManager = await ethers.getContractAt("CredentialManager", addresses.credentialManager);
  const adminRole = await accessManager.ADMIN_ROLE();
  const [deployerIsAdmin] = await accessManager.hasRole(adminRole, deployer);
  const [timelockIsAdmin] = await accessManager.hasRole(adminRole, addresses.timelock);
  const membershipToken = await ethers.getContractAt("MembershipTokenERC20Votes", addresses.membershipToken);
  const totalSupply = await membershipToken.totalSupply();

  if (deployerIsAdmin && timelockIsAdmin) {
    throw new Error(
      "Ambiguous authority state: both deployer and timelock hold AccessManager ADMIN_ROLE. " +
        "If a governance handoff was interrupted, run it again: it finishes what is left.",
    );
  }
  const extraTimelockRoles = await timelockRolesToDrop(addresses, deployer, deployerIsAdmin);
  if (extraTimelockRoles.length > 0) {
    throw new Error(
      `The deployer holds ${extraTimelockRoles.join(", ")} on the timelock. Run the ${deployerIsAdmin ? "role wiring" : "governance handoff"} ` +
        "again: it finishes what is left.",
    );
  }
  const extraPowers = await findExtraPowers(addresses, {
    grants, known: [...recordedAccounts(addresses), deployer], wallet: deployer, apart: deployerIsAdmin ? deployer : undefined,
  });
  if (extraPowers.length > 0 && !deployerIsAdmin && timelockIsAdmin) {
    throw new Error(
      `Governance-managed community: another wallet keeps the powers of the timelock. ${extraPowers.join("; ")}. ` +
        "That wallet can also give the role up with renounceRole.",
    );
  }
  if (deployerIsAdmin) {
    for (const power of extraPowers) console.warn(`⚠️  ${power}. The governance handoff refuses until it is revoked.`);
    const [isApprover] = await accessManager.hasRole(accessRoleId("CREDENTIAL_MANAGER_APPROVER_ROLE"), deployer);
    if (!isApprover) {
      throw new Error(
        "Admin wallet is missing CREDENTIAL_MANAGER_APPROVER_ROLE (16). From that wallet run: " +
          `cast send ${addresses.accessManager} "grantRole(uint64,address,uint32)" 16 ${deployer} 0`,
      );
    }
    console.log("ℹ️  Authority mode: ADMIN-MANAGED (deployer holds ADMIN_ROLE; governance handoff pending)");
    return "admin-managed";
  }
  if (timelockIsAdmin) {
    if (totalSupply === 0n) {
      throw new Error("Governance-managed community has MembershipToken totalSupply 0: nobody can govern it");
    }
    // SHI-286: the registry admin set is exactly the timelock, and the member course answers to it.
    if (!(await communityRegistry.communityAdmins(communityId, addresses.timelock))) {
      throw new Error("Governance-managed community: the timelock is not a CommunityRegistry admin");
    }
    if (await communityRegistry.communityAdmins(communityId, deployer)) {
      throw new Error("Governance-managed community: the deployer is still a CommunityRegistry admin");
    }
    if ((await communityRegistry.communityAdminCount(communityId)) !== 1n) {
      throw new Error("Governance-managed community: CommunityRegistry communityAdminCount must be 1 (the timelock)");
    }
    const memberCourse = await credentialManager.MEMBER_COURSE();
    if ((await credentialManager.getCourse(memberCourse)).verifier.toLowerCase() !== addresses.timelock.toLowerCase()) {
      throw new Error("Governance-managed community: the community-member course verifier is not the timelock");
    }
    console.log("ℹ️  Authority mode: GOVERNANCE-MANAGED (timelock holds ADMIN_ROLE, founder voting power exists)");
    return "governance-managed";
  }
  throw new Error("Invalid authority state: neither the deployer nor the timelock holds AccessManager ADMIN_ROLE");
}
