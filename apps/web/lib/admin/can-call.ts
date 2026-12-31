import type { Hex } from "viem";

import { SHIFT_ACCESS_MANAGER_ABI } from "../deploy/compiled-abis";
import { mapCanCallToDirectAuthority, type CanCallStatus } from "./write-surface";

export type CanCallReader = {
  // Method syntax keeps this assignable from viem's generic PublicClient.
  readContract(args: {
    address: `0x${string}`;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }): Promise<unknown>;
};

/**
 * The single AccessManager `canCall(who, target, selector)` read behind every write surface.
 * Fails closed: a missing input or any read error is `unavailable`.
 */
export async function readCanCall(input: {
  client?: CanCallReader | null;
  accessManager?: string;
  who?: string;
  target?: string;
  selector?: Hex | null;
}): Promise<CanCallStatus> {
  const { client, accessManager, who, target, selector } = input;
  if (!client || !accessManager || !who || !target || !selector) return "unavailable";
  try {
    const result = await client.readContract({
      address: accessManager as `0x${string}`,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "canCall",
      args: [who, target, selector],
    });
    return mapCanCallToDirectAuthority(result);
  } catch {
    return "unavailable";
  }
}

/** AccessManager role guarding `selector` on `target` (`getTargetFunctionRole`); null when unreadable. */
export async function readTargetFunctionRole(input: {
  client?: CanCallReader | null;
  accessManager?: string;
  target?: string;
  selector?: Hex | null;
}): Promise<number | null> {
  const { client, accessManager, target, selector } = input;
  if (!client || !accessManager || !target || !selector) return null;
  try {
    const role = await client.readContract({
      address: accessManager as `0x${string}`,
      abi: SHIFT_ACCESS_MANAGER_ABI,
      functionName: "getTargetFunctionRole",
      args: [target, selector],
    });
    const value = typeof role === "bigint" ? Number(role) : typeof role === "number" ? role : null;
    return value !== null && Number.isSafeInteger(value) ? value : null;
  } catch {
    return null;
  }
}
