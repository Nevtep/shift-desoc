import hre from "hardhat";
import type { TxOverrides } from "./network-settings";

/**
 * A minimal 18-decimals ERC-20 (Safe's own test token) standing in for the backing stablecoin: the community token
 * and the investment cohorts now read `decimals()` of the stablecoin at deploy time, so an EOA no longer works.
 */
export async function deployStableToken(signer: any, txOverrides: TxOverrides = {}): Promise<string> {
  const art = require("@safe-global/safe-smart-account/build/artifacts/contracts/test/ERC20Token.sol/ERC20Token.json");
  const token = await new hre.ethers.ContractFactory(art.abi, art.bytecode, signer).deploy(txOverrides);
  await token.waitForDeployment();
  return token.getAddress();
}
