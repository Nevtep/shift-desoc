import {
  CommunityStackAddresses,
  loadDeploymentFile,
  verifyCommunityDeployment,
} from "./community-deploy-lib";

async function main() {
  const deployment = loadDeploymentFile();
  if (!deployment?.communityId || !deployment.addresses) {
    throw new Error("No deployment found in deployments/*.json");
  }

  const mode = await verifyCommunityDeployment(
    deployment.communityId,
    deployment.addresses as CommunityStackAddresses,
    deployment.deployer,
  );

  console.log(`✅ Verification checks passed for communityId=${deployment.communityId} (${mode})`);
}

main().catch((error) => {
  console.error("❌ verify-community-deployment failed", error);
  process.exitCode = 1;
});
