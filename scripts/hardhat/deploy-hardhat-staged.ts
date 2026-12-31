import { deployStableToken } from "./local-stable-token";
import { deployMockVrfWrapper } from "./local-vrf-wrapper";
import hre from "hardhat";
import { stagedConfigFromEnv } from "./env-config";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  deployCommunityStack,
  verifyCommunityDeployment,
  wireCommunityRoles,
} from "./community-deploy-lib";

const { ethers, network } = hre;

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

  const stableToken = process.env.TREASURY_STABLE_TOKEN || (await deployStableToken(deployer));
  const config: CommunityDeployConfig = stagedConfigFromEnv(base, process.env, stableToken);
  config.juryVrfWrapper ??= await deployMockVrfWrapper(deployer);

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
