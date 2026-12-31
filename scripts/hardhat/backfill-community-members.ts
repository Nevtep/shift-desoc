import hre from "hardhat";
import {
  CommunityStackAddresses,
  assertStrictStagingMode,
  buildMemberBackfillProposal,
  ensureCommunityMembers,
  loadDeploymentFile,
} from "./community-deploy-lib";

const { ethers, network } = hre;

/**
 * SHI-236: fixes a community that was deployed before the member SBT existed in the deploy flow, without redeploying.
 *
 * Env:
 *   MEMBERS    comma separated wallets to admit (defaults to the signer)
 *   VERIFIER   verifier wallet of the community-member type (defaults to the signer)
 *
 * Admin-managed (signer holds AccessManager ADMIN_ROLE): defines the type and mints the SBTs directly.
 * Governance-managed (timelock holds ADMIN_ROLE): prints the Governor proposal payload (targets, values, calldatas,
 * description) to submit and execute through governance. Never sends a transaction in that mode.
 */
async function main() {
  assertStrictStagingMode(network.name);
  const [signer] = await ethers.getSigners();
  const deployment = loadDeploymentFile();
  if (!deployment?.addresses) throw new Error("No deployment found for this network.");
  const addresses = deployment.addresses as CommunityStackAddresses;

  const members = (process.env.MEMBERS ?? signer.address).split(",").map((v) => v.trim()).filter(Boolean);
  const verifier = process.env.VERIFIER || signer.address;

  const accessManager = await ethers.getContractAt("ShiftAccessManager", addresses.accessManager);
  const adminRole = await accessManager.ADMIN_ROLE();
  const [signerIsAdmin] = await accessManager.hasRole(adminRole, signer.address);

  if (signerIsAdmin) {
    await ensureCommunityMembers(addresses, members, verifier);
    console.log(`✅ community-member type defined and SBT minted to: ${members.join(", ")}`);
    return;
  }

  const proposal = await buildMemberBackfillProposal(addresses, members, verifier);
  if (proposal.targets.length === 0) {
    console.log("✅ Nothing to do: the type exists and every wallet is already a member.");
    return;
  }
  console.log("ℹ️  Governance-managed community: submit this proposal through the Governor (no transaction was sent).");
  console.log(
    JSON.stringify(
      { ...proposal, values: proposal.values.map(String), governor: addresses.governor },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error("❌ backfill-community-members failed", error);
  process.exitCode = 1;
});
