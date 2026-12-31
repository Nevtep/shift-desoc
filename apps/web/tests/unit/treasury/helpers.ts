import { encodeFunctionData, type Hex } from "viem";

/** Loosely typed encodeFunctionData for ABIs imported from JSON (their types are not literal). */
export function enc(params: { abi: unknown; functionName: string; args?: readonly unknown[] }): Hex {
  return encodeFunctionData(params as never);
}
