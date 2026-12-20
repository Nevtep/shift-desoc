import hre from "hardhat";
import {
  CommunityDeployConfig,
  defaultCommunityDeployConfig,
  resolveAuthorityMode,
  deployCommunityStack,
  reportDeployerCost,
} from "./community-deploy-lib";
import { communityConfigFromEnv } from "./env-config";

const { ethers } = hre;

async function main() {
  const [deployer] = await ethers.getSigners();
  const balance = await ethers.provider.getBalance(deployer.address);
  const base = defaultCommunityDeployConfig(deployer.address);

  const config: CommunityDeployConfig = communityConfigFromEnv(base);

  const result = await deployCommunityStack(config);

  console.log(`✅ Community stack deployed (communityId=${result.communityId})`);
  console.log(`ℹ️  Next: post-deploy-role-wiring.ts will leave the community ${resolveAuthorityMode(config)} (INITIAL_MEMBERSHIP_TOKENS=${config.initialMembershipTokens.toString()}).`);
  await reportDeployerCost(deployer.address, balance);
}

main().catch((error) => {
  console.error("❌ deploy-community-stack failed", error);
  process.exitCode = 1;
});
