import { ethers, network } from "hardhat";

async function main() {
  const [signer] = await ethers.getSigners();
  const addr = await signer.getAddress();
  const nonce = await ethers.provider.getTransactionCount(addr, "latest");

  // Same caps as the deploy library on Base Sepolia: a replacement must never burn more than the deploy would.
  const isBaseSepolia = network.name === "base_sepolia";
  const maxFeePerGas = ethers.parseUnits(process.env.MAX_FEE_PER_GAS_GWEI || (isBaseSepolia ? "0.05" : "20"), "gwei");
  const maxPriorityFeePerGas = ethers.parseUnits(
    process.env.MAX_PRIORITY_FEE_PER_GAS_GWEI || (isBaseSepolia ? "0.01" : "5"),
    "gwei",
  );
  if (isBaseSepolia && (maxFeePerGas > ethers.parseUnits("0.1", "gwei") || maxPriorityFeePerGas > ethers.parseUnits("0.02", "gwei"))) {
    throw new Error("Refusing high gas config on base_sepolia. maxFeePerGas<=0.1 gwei and maxPriorityFeePerGas<=0.02 gwei required.");
  }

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
