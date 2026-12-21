import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Abi } from "viem";

const loaded = new Map<string, Abi>();

/**
 * The ABI that ponder.config.ts gives to a contract, from `abis/`. A missing or broken file is an error: read as "no
 * events", the catch-up would skip the contract and its rows would differ from a reindex without anyone knowing.
 */
export const abiOfContract = (contractName: string): Abi => {
  if (!loaded.has(contractName)) {
    const file = join(__dirname, "../../abis", `${contractName}.json`);
    let abi: unknown;
    try {
      abi = JSON.parse(readFileSync(file, "utf8")).abi;
    } catch (error) {
      throw new Error(`The ABI of ${contractName} cannot be read from ${file}`, { cause: error });
    }
    if (!Array.isArray(abi)) throw new Error(`The ABI of ${contractName} in ${file} has no "abi" list`);
    loaded.set(contractName, abi as Abi);
  }
  return loaded.get(contractName)!;
};
