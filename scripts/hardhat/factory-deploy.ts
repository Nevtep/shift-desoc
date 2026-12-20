import hre from "hardhat";
import { TxOverrides, assertBaseFeeUnderCap, feeCaps, rpcDelayMs, txOverridesFromEnv } from "./network-settings";
import { juryVrfOverridesFromEnv, resolveJuryVrf } from "./jury-vrf";
import {
  CommunityModuleAddresses,
  CommunityDeployConfig,
  CommunityStackAddresses,
  defaultCommunityDeployConfig,
  parseHandoffFlag,
  parseInitialMembershipTokens,
  resolveAuthorityMode,
  adminManagedHandoffInstructions,
  assertStrictStagingMode,
  deploySharedInfraIfMissing,
  readVotingTimes,
  registerAndConfigureCommunity,
  reportDeployerCost,
  saveDeploymentFile,
} from "./community-deploy-lib";

const { ethers, network } = hre;

type TxResponseLike = {
  hash: string;
  wait: () => Promise<{ blockNumber?: number }>;
};

let lastRpcOperationAt = 0;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function paceRpc(label: string): Promise<void> {
  const delayMs = rpcDelayMs(network.name);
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

function parseBool(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) return fallback;
  return value.toLowerCase() === "true";
}

function parseAddresses(csv: string | undefined): string[] {
  if (!csv) return [];
  return csv
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

async function deploy<T>(
  factoryName: string,
  overrides: TxOverrides,
  ...args: unknown[]
): Promise<T & { getAddress(): Promise<string> }> {
  await paceRpc(`deploy ${factoryName}`);
  console.log(`[deploy:start] ${factoryName}`);
  const factory = await ethers.getContractFactory(factoryName);
  const contract = await factory.deploy(...args, overrides);
  const deploymentTx = contract.deploymentTransaction();
  if (deploymentTx?.hash) {
    console.log(`[deploy:sent] ${factoryName} hash=${deploymentTx.hash}`);
  }
  await contract.waitForDeployment();
  console.log(`[deploy:done] ${factoryName} address=${await contract.getAddress()}`);
  return contract as unknown as T & { getAddress(): Promise<string> };
}

/** Offers at least what the latest block costs, never more than the limits of the network. */
async function clampTxOverrides(overrides: TxOverrides): Promise<TxOverrides> {
  const latest = await readWithProgress("provider.getBlock(latest)", () => ethers.provider.getBlock("latest"));
  const baseFee = latest?.baseFeePerGas ?? 0n;
  assertBaseFeeUnderCap(network.name, baseFee);
  const caps = feeCaps(network.name);
  const priority = overrides.maxPriorityFeePerGas ?? caps?.maxPriorityFee ?? ethers.parseUnits("0.1", "gwei");
  const needed = baseFee + priority;
  const maxFee = overrides.maxFeePerGas !== undefined && overrides.maxFeePerGas > needed ? overrides.maxFeePerGas : needed;

  return { maxPriorityFeePerGas: priority, maxFeePerGas: caps && maxFee > caps.maxFee ? caps.maxFee : maxFee };
}

async function getCreationCode(contractName: string): Promise<string> {
  console.log(`[artifact] loading creation code for ${contractName}`);
  const factory = await ethers.getContractFactory(contractName);
  return factory.bytecode;
}

async function main() {
  assertStrictStagingMode(network.name);
  console.log(`[deploy] starting factory community stack deploy on network=${network.name}`);
  const startBlock = await readWithProgress("provider.getBlockNumber() before factory deploy", () => ethers.provider.getBlockNumber());
  const txOverrides = await clampTxOverrides(txOverridesFromEnv(network.name));
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);
  const base = defaultCommunityDeployConfig(deployer.address);

  const config: CommunityDeployConfig = {
    ...base,
    communityName: process.env.COMMUNITY_NAME || base.communityName,
    communityDescription: process.env.COMMUNITY_DESCRIPTION || base.communityDescription,
    communityMetadataURI: process.env.COMMUNITY_METADATA_URI || base.communityMetadataURI,
    founderAddress: process.env.FOUNDER_ADDRESS || base.founderAddress,
    treasuryVault: process.env.TREASURY_VAULT || base.treasuryVault,
    treasuryStableToken: process.env.TREASURY_STABLE_TOKEN || base.treasuryStableToken,
    supportedTokens: parseAddresses(process.env.SUPPORTED_TOKENS).length
      ? parseAddresses(process.env.SUPPORTED_TOKENS)
      : base.supportedTokens,
    initialMembershipTokens: parseInitialMembershipTokens(process.env.INITIAL_MEMBERSHIP_TOKENS),
    handoffToGovernance: parseHandoffFlag(process.env.HANDOFF_TO_GOVERNANCE),
    proposalThreshold: BigInt(process.env.PROPOSAL_THRESHOLD || "0"),
    executionDelay: Number(process.env.EXECUTION_DELAY || base.executionDelay),
    verifierPanelSize: Number(process.env.VERIFIER_PANEL_SIZE || base.verifierPanelSize),
    verifierMin: Number(process.env.VERIFIER_MIN || base.verifierMin),
    maxPanelsPerEpoch: Number(process.env.MAX_PANELS_PER_EPOCH || base.maxPanelsPerEpoch),
    useVPTWeighting: parseBool(process.env.USE_VPT_WEIGHTING, base.useVPTWeighting),
    maxWeightPerVerifier: Number(process.env.MAX_WEIGHT_PER_VERIFIER || base.maxWeightPerVerifier),
    cooldownAfterFraud: Number(process.env.COOLDOWN_AFTER_FRAUD || base.cooldownAfterFraud),
    // SHI-333: investor cap and work share of the rest (bps), defaults 5000 / 5000
    investorShareCapBps: Number(process.env.INVESTOR_SHARE_CAP_BPS || base.investorShareCapBps),
    workShareBps: Number(process.env.WORK_SHARE_BPS || base.workShareBps),
    investmentArbitrator: process.env.INVESTMENT_ARBITRATOR || base.investmentArbitrator,
    workOffersArbitrator: process.env.WORK_OFFERS_ARBITRATOR || base.workOffersArbitrator,
    ...juryVrfOverridesFromEnv(),
    vptMetadataURI: process.env.VPT_METADATA_URI || base.vptMetadataURI,
  };

  // Fail early (before any gas is spent) when a governance handoff is requested without founder power.
  const authorityMode = resolveAuthorityMode(config);
  const juryVrf = await resolveJuryVrf(ethers.provider, config);
  console.log(`[deploy] authority mode after wiring: ${authorityMode}`);

  const shared = await deploySharedInfraIfMissing();
  const communityRegistry = await ethers.getContractAt("CommunityRegistry", shared.communityRegistry);

  const nextCommunityId = Number(await readWithProgress("CommunityRegistry.nextCommunityId() before factory deploy", () => communityRegistry.nextCommunityId()));
  console.log(`[deploy] next community id=${nextCommunityId}`);

  const accessManager = await deploy<any>("ShiftAccessManager", txOverrides, deployer.address);
  const accessManagerAddress = await accessManager.getAddress();

  const governanceFactory = await ethers.getContractAt("GovernanceLayerFactory", shared.governanceLayerFactory);
  const verificationFactory = await ethers.getContractAt("VerificationLayerFactory", shared.verificationLayerFactory);
  const economicFactory = await ethers.getContractAt("EconomicLayerFactory", shared.economicLayerFactory);
  const commerceFactory = await ethers.getContractAt("CommerceLayerFactory", shared.commerceLayerFactory);
  const coordinationFactory = await ethers.getContractAt("CoordinationLayerFactory", shared.coordinationLayerFactory);

  const governanceCreationCodes = [
    await getCreationCode("MembershipTokenERC20Votes"),
    await getCreationCode("ShiftTimelockController"),
    await getCreationCode("ShiftGovernor"),
  ];

  await sendTxWithProgress("GovernanceLayerFactory.deployLayer", () =>
    governanceFactory.deployLayer(
      nextCommunityId,
      config.communityName,
      accessManagerAddress,
      shared.paramController,
      config.executionDelay,
      deployer.address,
      governanceCreationCodes[0],
      governanceCreationCodes[1],
      governanceCreationCodes[2],
      txOverrides,
    )
  );
  const governance = await readWithProgress("GovernanceLayerFactory.lastDeploymentByCaller", () => governanceFactory.lastDeploymentByCaller(deployer.address));

  const verificationCreationCodes = [
    await getCreationCode("VerifierPowerToken1155"),
    await getCreationCode("VerifierElection"),
    await getCreationCode("VerifierManager"),
    await getCreationCode("ValuableActionRegistry"),
    await getCreationCode("ValuableActionSBT"),
    await getCreationCode("Engagements"),
    await getCreationCode("PositionManager"),
    await getCreationCode("CredentialManager"),
  ];

  const coreArgs = [
    nextCommunityId,
    accessManagerAddress,
    shared.communityRegistry,
    governance.timelock,
    shared.paramController,
    config.vptMetadataURI,
    verificationCreationCodes[0],
    verificationCreationCodes[1],
    verificationCreationCodes[2],
    verificationCreationCodes[3],
  ] as const;
  // The layer deploys in two transactions to stay under the EIP-7825 gas cap (SHI-150).
  // A static call in the same state yields the same CREATE addresses the real call will produce.
  // ethers returns a frozen Result: pass a plain array on to deployOperations.
  const verificationCore = (await verificationFactory.deployCore.staticCall(...coreArgs)).toArray();
  await sendTxWithProgress("VerificationLayerFactory.deployCore", () =>
    verificationFactory.deployCore(...coreArgs, txOverrides)
  );
  await sendTxWithProgress("VerificationLayerFactory.deployOperations", () =>
    verificationFactory.deployOperations(
      nextCommunityId,
      accessManagerAddress,
      governance.membershipToken,
      verificationCore,
      verificationCreationCodes[4],
      verificationCreationCodes[5],
      verificationCreationCodes[6],
      verificationCreationCodes[7],
      txOverrides,
    )
  );
  const verification = await readWithProgress("VerificationLayerFactory.lastDeploymentByCaller", () => verificationFactory.lastDeploymentByCaller(deployer.address));

  const economicCreationCodes = [
    await getCreationCode("CohortRegistry"),
    await getCreationCode("InvestmentCohortManager"),
    await getCreationCode("RevenueRouter"),
    await getCreationCode("TreasuryAdapter"),
    await getCreationCode("InvestorApproval"),
  ];

  await sendTxWithProgress("EconomicLayerFactory.deployLayer", () =>
    economicFactory.deployLayer(
      nextCommunityId,
      accessManagerAddress,
      shared.paramController,
      shared.communityRegistry,
      verification.valuableActionRegistry,
      verification.valuableActionSBT,
      config.treasuryStableToken,
      config.treasuryVault,
      economicCreationCodes[0],
      economicCreationCodes[1],
      economicCreationCodes[2],
      economicCreationCodes[3],
      economicCreationCodes[4],
      txOverrides,
    )
  );
  const economic = await readWithProgress("EconomicLayerFactory.lastDeploymentByCaller", () => economicFactory.lastDeploymentByCaller(deployer.address));

  const commerceCreationCodes = [
    await getCreationCode("CommerceDisputes"),
    await getCreationCode("Marketplace"),
    await getCreationCode("HousingManager"),
    await getCreationCode("ProjectFactory"),
    await getCreationCode("StoreCatalog"),
    await getCreationCode("SBTPermissions"),
    await getCreationCode("PositionSanctions"),
  ];

  await sendTxWithProgress("CommerceLayerFactory.deployLayer", () =>
    commerceFactory.deployLayer(
      nextCommunityId,
      accessManagerAddress,
      config.treasuryStableToken,
      economic.revenueRouter,
      verification.valuableActionSBT,
      shared.paramController,
      commerceCreationCodes[0],
      commerceCreationCodes[1],
      commerceCreationCodes[2],
      commerceCreationCodes[3],
      commerceCreationCodes[4],
      commerceCreationCodes[5],
      commerceCreationCodes[6],
      txOverrides,
    )
  );
  const commerce = await readWithProgress("CommerceLayerFactory.lastDeploymentByCaller", () => commerceFactory.lastDeploymentByCaller(deployer.address));

  const coordinationCreationCodes = [
    await getCreationCode("RequestHub"),
    await getCreationCode("DraftsManager"),
    await getCreationCode("MembershipInvites"),
    await getCreationCode("WorkOffers"),
  ];

  const juryRandomnessCreationCode = await getCreationCode("JuryRandomness");
  await sendTxWithProgress("CoordinationLayerFactory.deployLayer", () =>
    coordinationFactory.deployLayer(
      nextCommunityId,
      shared.communityRegistry,
      governance.governor,
      accessManagerAddress,
      verification.credentialManager,
      shared.paramController,
      commerce.sbtPermissions,
      coordinationCreationCodes[0],
      coordinationCreationCodes[1],
      coordinationCreationCodes[2],
      coordinationCreationCodes[3],
      { creationCode: juryRandomnessCreationCode, ...juryVrf },
      txOverrides,
    )
  );
  const coordination = await readWithProgress("CoordinationLayerFactory.lastDeploymentByCaller", () => coordinationFactory.lastDeploymentByCaller(deployer.address));

  const moduleAddresses: CommunityModuleAddresses = {
    accessManager: accessManagerAddress,
    membershipToken: governance.membershipToken,
    countingMultiChoice: governance.countingMultiChoice,
    positionManager: verification.positionManager,
    credentialManager: verification.credentialManager,
    cohortRegistry: economic.cohortRegistry,
    investmentCohortManager: economic.investmentCohortManager,
    revenueRouter: economic.revenueRouter,
    commerceDisputes: commerce.commerceDisputes,
    marketplace: commerce.marketplace,
    housingManager: commerce.housingManager,
    storeCatalog: commerce.storeCatalog,
    sbtPermissions: commerce.sbtPermissions,
    positionSanctions: commerce.positionSanctions,
    projectFactory: commerce.projectFactory,
    governor: governance.governor,
    timelock: governance.timelock,
    requestHub: coordination.requestHub,
    draftsManager: coordination.draftsManager,
    engagementsManager: verification.engagements,
    valuableActionRegistry: verification.valuableActionRegistry,
    verifierPowerToken: verification.verifierPowerToken,
    verifierElection: verification.verifierElection,
    verifierManager: verification.verifierManager,
    valuableActionSBT: verification.valuableActionSBT,
    treasuryVault: config.treasuryVault,
    treasuryAdapter: economic.treasuryAdapter,
    paramController: shared.paramController,
  };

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
    membershipToken: governance.membershipToken,
    timelock: governance.timelock,
    governor: governance.governor,
    countingMultiChoice: governance.countingMultiChoice,
    verifierPowerToken: verification.verifierPowerToken,
    verifierElection: verification.verifierElection,
    verifierManager: verification.verifierManager,
    valuableActionRegistry: verification.valuableActionRegistry,
    valuableActionSBT: verification.valuableActionSBT,
    engagements: verification.engagements,
    positionManager: verification.positionManager,
    credentialManager: verification.credentialManager,
    cohortRegistry: economic.cohortRegistry,
    investmentCohortManager: economic.investmentCohortManager,
    revenueRouter: economic.revenueRouter,
    treasuryAdapter: economic.treasuryAdapter,
    investorApproval: economic.investorApproval,
    requestHub: coordination.requestHub,
    draftsManager: coordination.draftsManager,
    commerceDisputes: commerce.commerceDisputes,
    marketplace: commerce.marketplace,
    storeCatalog: commerce.storeCatalog,
    sbtPermissions: commerce.sbtPermissions,
    positionSanctions: commerce.positionSanctions,
    housingManager: commerce.housingManager,
    projectFactory: commerce.projectFactory,
    membershipInvites: coordination.membershipInvites,
    workOffers: coordination.workOffers,
    juryRandomness: coordination.juryRandomness,
  };

  const deploymentAddresses = {
    ...addresses,
  };

  saveDeploymentFile({
    network: network.name,
    timestamp: new Date().toISOString(),
    deployer: deployer.address,
    communityId,
    addresses: deploymentAddresses,
    configuration: {
      communityName: config.communityName,
      ...(await readVotingTimes(addresses.governor)), // seconds
      executionDelay: config.executionDelay,
      investorShareCapBps: config.investorShareCapBps,
      workShareBps: config.workShareBps,
      supportedTokens: config.supportedTokens,
      deploymentMode: "layer-factories",
    },
    startBlock,
  });

  console.log(`✅ Factory deploy stack completed (communityId=${communityId})`);
  await reportDeployerCost(deployer.address, balance);
}

main().catch((error) => {
  console.error("❌ factory-deploy failed", error);
  process.exitCode = 1;
});
