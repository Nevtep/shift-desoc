import hre from "hardhat";
import {
  CommunityStackAddresses,
  assertStrictStagingMode,
  assertReadyForHandoff,
  handoffCommunityToGovernance,
  loadDeploymentFile,
  mintFounderTokensOnce,
  parseInitialMembershipTokens,
  verifyCommunityDeployment,
} from "./community-deploy-lib";

const { ethers, network } = hre;

/**
 * Admin-managed -> Governance-managed handoff for a community deployed without founder power.
 *
 * Optional env:
 *   INITIAL_MEMBERSHIP_TOKENS  amount (wei) to mint to FOUNDER_ADDRESS before the handoff
 *   FOUNDER_ADDRESS            recipient of the founder mint (defaults to the deployer)
 *   ALLOW_MISSING_MODULES      "true" for a community deployed before MembershipInvites, WorkOffers or JuryRandomness existed: the
 *                              handoff continues without them and VERIFY reports them as warnings
 *   ALLOW_UNREAD_ROLE_HISTORY  "true" to hand off with an RPC that refuses every query of the role history. Only after checking by
 *                              hand that no other wallet was granted ADMIN_ROLE or a role of the timelock
 *
 * Everything VERIFY requires is checked before the first transaction. The handoff refuses to run while MembershipToken totalSupply is 0.
 * Run it again after an interruption: it finishes what is left.
 */
async function main() {
  assertStrictStagingMode(network.name);
  const [deployer] = await ethers.getSigners();
  const deployment = loadDeploymentFile();
  if (!deployment?.addresses || !deployment.communityId) {
    throw new Error("No deployment found. Run deploy-shared-infra and deploy-community-stack first.");
  }
  const addresses = deployment.addresses as CommunityStackAddresses;

  await assertReadyForHandoff(addresses, deployment.communityId, deployer.address);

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
