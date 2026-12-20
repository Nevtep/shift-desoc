import { ethers, network } from "hardhat";
import { assertStrictStagingMode } from "./community-deploy-lib";
import { highestTxOverrides } from "./network-settings";

async function main() {
  assertStrictStagingMode(network.name);
  const [signer] = await ethers.getSigners();
  const addr = await signer.getAddress();
  const nonce = await ethers.provider.getTransactionCount(addr, "latest");

  // The highest fees of the network: a node only replaces a transaction when both are at least 10 % higher.
  const { maxFeePerGas, maxPriorityFeePerGas } = highestTxOverrides(network.name);
  if (maxFeePerGas === undefined || maxPriorityFeePerGas === undefined) throw new Error("bump-nonce is for a public network. Pass it with --network.");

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
