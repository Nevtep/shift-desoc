import { ethers, network } from "hardhat";
import { assertStrictStagingMode } from "./community-deploy-lib";
import { feeCaps, txOverridesFromEnv } from "./network-settings";

async function main() {
  assertStrictStagingMode(network.name);
  const [signer] = await ethers.getSigners();
  const addr = await signer.getAddress();
  const nonce = await ethers.provider.getTransactionCount(addr, "latest");

  // Same limits as the deploy library: a replacement must never burn more than the deploy would.
  const caps = feeCaps(network.name);
  if (!caps) throw new Error("bump-nonce is for a public network. Pass it with --network.");
  const { maxFeePerGas = caps.maxFee / 2n, maxPriorityFeePerGas = caps.maxPriorityFee / 2n } = txOverridesFromEnv(network.name);

  console.log("Network:", network.name);
  console.log("Address:", addr);
  console.log("Using nonce:", nonce);
  console.log("maxFeePerGas:", maxFeePerGas.toString());
  console.log("maxPriorityFeePerGas:", maxPriorityFeePerGas.toString());

  const tx = await signer.sendTransaction({
    to: addr,
    value: 0n,
    nonce,
    maxFeePerGas,
    maxPriorityFeePerGas,
  });

  console.log("Sent tx:", tx.hash);
  const receipt = await tx.wait();
  console.log("Mined in block:", receipt?.blockNumber);
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
