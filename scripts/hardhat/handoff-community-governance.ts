import hre from "hardhat";
import {
  CommunityStackAddresses,
  handoffCommunityToGovernance,
  loadDeploymentFile,
  mintFounderTokensOnce,
  parseInitialMembershipTokens,
  verifyCommunityDeployment,
} from "./community-deploy-lib";

const { ethers } = hre;

/**
 * Admin-managed -> Governance-managed handoff for a community deployed without founder power.
 *
 * Optional env:
 *   INITIAL_MEMBERSHIP_TOKENS  amount (wei) to mint to FOUNDER_ADDRESS before the handoff
 *   FOUNDER_ADDRESS            recipient of the founder mint (defaults to the deployer)
 *
 * The handoff refuses to run while MembershipToken totalSupply is 0.
 */
async function main() {
  const [deployer] = await ethers.getSigners();
  const deployment = loadDeploymentFile();
  if (!deployment?.addresses || !deployment.communityId) {
    throw new Error("No deployment found. Run deploy-shared-infra and deploy-community-stack first.");
  }
  const addresses = deployment.addresses as CommunityStackAddresses;

  const amount = parseInitialMembershipTokens(process.env.INITIAL_MEMBERSHIP_TOKENS);
  if (amount > 0n) {
    const founder = process.env.FOUNDER_ADDRESS || deployer.address;
    const minted = await mintFounderTokensOnce(addresses, founder, amount);
    console.log(minted ? `✅ Minted ${amount.toString()} founder tokens to ${founder}` : `ℹ️  ${founder} already holds them`);
  }

  await handoffCommunityToGovernance(addresses, deployment.communityId);
  const mode = await verifyCommunityDeployment(deployment.communityId, addresses, deployer.address);
  console.log(`✅ Governance handoff complete (communityId=${deployment.communityId}, authority=${mode})`);
}

main().catch((error) => {
  console.error("❌ handoff-community-governance failed", error);
  process.exitCode = 1;
});
