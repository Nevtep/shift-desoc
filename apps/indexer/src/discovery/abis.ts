import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { Abi } from "viem";

const loaded = new Map<string, Abi | null>();

/** The ABI that ponder.config.ts gives to a contract, from `abis/`. Null when there is none. */
export const abiOfContract = (contractName: string): Abi | null => {
  if (!loaded.has(contractName)) {
    try {
      loaded.set(contractName, JSON.parse(readFileSync(join(__dirname, "../../abis", `${contractName}.json`), "utf8")).abi as Abi);
    } catch {
      loaded.set(contractName, null);
    }
  }
  return loaded.get(contractName)!;
};
