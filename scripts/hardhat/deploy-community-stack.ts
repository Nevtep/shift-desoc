import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  resolveAuthorityMode,
  deployCommunityStack,
} from "./community-deploy-lib";
import { communityConfigFromEnv } from "./env-config";

const { ethers } = hre;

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
  const startBlock = await ethers.provider.getBlockNumber();
  const [deployer] = await ethers.getSigners();
  const base = defaultCommunityDeployConfig(deployer.address);

  const config: CommunityDeployConfig = communityConfigFromEnv(base);

  const result = await deployCommunityStack(config);

  const endBlock = await ethers.provider.getBlockNumber();
  const totalGasUsed = await sumGasUsedBetween(startBlock, endBlock);

  console.log(`✅ Community stack deployed (communityId=${result.communityId})`);
  console.log(`ℹ️  Next: post-deploy-role-wiring.ts will leave the community ${resolveAuthorityMode(config)} (INITIAL_MEMBERSHIP_TOKENS=${config.initialMembershipTokens.toString()}).`);
  console.log(`⛽ Total gas used (script scope): ${totalGasUsed.toString()}`);
}

main().catch((error) => {
  console.error("❌ deploy-community-stack failed", error);
  process.exitCode = 1;
});
