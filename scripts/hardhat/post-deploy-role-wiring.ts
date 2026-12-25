import hre from "hardhat";
import {
  CommunityDeployConfig,
  CommunityStackAddresses,
  assertStrictStagingMode,
  defaultCommunityDeployConfig,
  loadDeploymentFile,
  wireCommunityRoles,
} from "./community-deploy-lib";
import { communityConfigFromEnv } from "./env-config";

const { ethers, network } = hre;

async function main() {
  assertStrictStagingMode(network.name);
  const [deployer] = await ethers.getSigners();
  const deployment = loadDeploymentFile();
  if (!deployment?.addresses || !deployment.communityId) {
    throw new Error("No deployment found. Run deploy-shared-infra and deploy-community-stack first.");
  }

  const baseConfig = defaultCommunityDeployConfig(deployer.address);
  const config: CommunityDeployConfig = communityConfigFromEnv(baseConfig);

  const mode = await wireCommunityRoles(
    deployment.communityId,
    deployment.addresses as CommunityStackAddresses,
    config,
  );

  console.log(`✅ Role wiring complete (communityId=${deployment.communityId}, authority=${mode})`);
}

main().catch((error) => {
  console.error("❌ post-deploy-role-wiring failed", error);
  process.exitCode = 1;
});
