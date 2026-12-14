import { deployStableToken } from "./local-stable-token";
import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  parseHandoffFlag,
  parseInitialMembershipTokens,
  deployCommunityStack,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "./community-deploy-lib";

const { ethers, network } = hre;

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

async function sumGasUsedBetween(startBlock: number, endBlock: number): Promise<bigint> {
  let total = 0n;
  for (let blockNumber = startBlock + 1; blockNumber <= endBlock; blockNumber++) {
    const block = await ethers.provider.getBlock(blockNumber, true);
    const txs = Array.isArray(block?.transactions) ? block.transactions : [];
    for (const tx of txs) {
      const hash = typeof tx === "string" ? tx : tx.hash;
      const receipt = await ethers.provider.getTransactionReceipt(hash);
      if (receipt?.gasUsed) {
        total += receipt.gasUsed;
      }
    }
  }
  return total;
}

async function main() {
  if (network.name !== "hardhat") {
    throw new Error("deploy-hardhat-staged.ts must run with --network hardhat");
  }

  const startBlock = await ethers.provider.getBlockNumber();
  const [deployer] = await ethers.getSigners();
  const base = defaultCommunityDeployConfig(deployer.address);

  const config: CommunityDeployConfig = {
    ...base,
    allowLegacyEoaTreasury: true, // local Hardhat network: no canonical Safe v1.5.0
    communityName: process.env.COMMUNITY_NAME || base.communityName,
    communityDescription: process.env.COMMUNITY_DESCRIPTION || base.communityDescription,
    communityMetadataURI: process.env.COMMUNITY_METADATA_URI || base.communityMetadataURI,
    founderAddress: process.env.FOUNDER_ADDRESS || base.founderAddress,
    treasuryVault: process.env.TREASURY_VAULT || base.treasuryVault,
    treasuryStableToken: process.env.TREASURY_STABLE_TOKEN || (await deployStableToken(deployer)),
    supportedTokens: parseAddresses(process.env.SUPPORTED_TOKENS).length
      ? parseAddresses(process.env.SUPPORTED_TOKENS)
      : base.supportedTokens,
    initialMembershipTokens: parseInitialMembershipTokens(process.env.INITIAL_MEMBERSHIP_TOKENS),
    handoffToGovernance: parseHandoffFlag(process.env.HANDOFF_TO_GOVERNANCE),
    proposalThreshold: BigInt(process.env.PROPOSAL_THRESHOLD || "0"),
    votingDelay: Number(process.env.VOTING_DELAY || base.votingDelay),
    votingPeriod: Number(process.env.VOTING_PERIOD || base.votingPeriod),
    executionDelay: Number(process.env.EXECUTION_DELAY || base.executionDelay),
    verifierPanelSize: Number(process.env.VERIFIER_PANEL_SIZE || base.verifierPanelSize),
    verifierMin: Number(process.env.VERIFIER_MIN || base.verifierMin),
    maxPanelsPerEpoch: Number(process.env.MAX_PANELS_PER_EPOCH || base.maxPanelsPerEpoch),
    useVPTWeighting: parseBool(process.env.USE_VPT_WEIGHTING, base.useVPTWeighting),
    maxWeightPerVerifier: Number(process.env.MAX_WEIGHT_PER_VERIFIER || base.maxWeightPerVerifier),
    cooldownAfterFraud: Number(process.env.COOLDOWN_AFTER_FRAUD || base.cooldownAfterFraud),
    minTreasuryBps: Number(process.env.MIN_TREASURY_BPS || base.minTreasuryBps),
    minPositionsBps: Number(process.env.MIN_POSITIONS_BPS || base.minPositionsBps),
    spilloverTarget: Number(process.env.SPILLOVER_TARGET || base.spilloverTarget),
    spilloverSplitBpsTreasury: Number(
      process.env.SPILLOVER_SPLIT_BPS_TREASURY || base.spilloverSplitBpsTreasury,
    ),
    vptMetadataURI: process.env.VPT_METADATA_URI || base.vptMetadataURI,
  };

  const { communityId, addresses } = await deployCommunityStack(config);
  await wireCommunityRoles(communityId, addresses, config);
  await verifyCommunityDeployment(communityId, addresses, (await ethers.getSigners())[0].address);

  const endBlock = await ethers.provider.getBlockNumber();
  const totalGasUsed = await sumGasUsedBetween(startBlock, endBlock);

  console.log(`✅ Hardhat staged deploy completed (communityId=${communityId})`);
  console.log(`⛽ Total gas used (script scope): ${totalGasUsed.toString()}`);
}

main().catch((error) => {
  console.error("❌ deploy-hardhat-staged failed", error);
  process.exitCode = 1;
});
