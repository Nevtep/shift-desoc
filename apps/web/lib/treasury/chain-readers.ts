import { encodeFunctionData, erc20Abi, keccak256, toBytes, zeroAddress, type Address, type Hex } from "viem";

import adapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import safeArtifact from "../../abis/ISafe.json" assert { type: "json" };
import guardArtifact from "../../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import paramControllerArtifact from "../../abis/ParamController.json" assert { type: "json" };
import { preValidatedSignature } from "../deploy/safe-treasury";
import { deriveAdminOpStatus, type AdminOpStatus } from "./emergency";
import type { PreflightChain } from "./preflight";
import type { SafeWrapReader } from "./spend-builder";

const ADAPTER_ABI = adapterArtifact.abi as readonly unknown[];
const SAFE_ABI = safeArtifact.abi as readonly unknown[];
const GUARD_ABI = guardArtifact.abi as readonly unknown[];
const PARAM_ABI = paramControllerArtifact.abi as readonly unknown[];

export type ReadClient = {
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
};

/**
 * Wraps an inner call in `Safe.execTransaction` exactly like `TreasuryAdapter._buildSafeExecTx` (Call, no gas/refund, the
 * Timelock's pre-validated signature) but LOCALLY. The adapter's own `buildSafeExecTx` runs `isSafeTxAllowed` and reverts for
 * a destination or call that is not allowed yet, which is precisely the "allow destination + pay" and "redeem" case; the
 * pre-flight check (with pending destinations) is what validates these rows (SHI-248 S1).
 */
export function createSafeWrapReader(input: { safe: Address; timelock: Address }): SafeWrapReader {
  return {
    async buildSafeExecTx(to, value, data) {
      const out = encodeFunctionData({
        abi: SAFE_ABI,
        functionName: "execTransaction",
        args: [to, value, data, 0, 0n, 0n, 0n, zeroAddress, zeroAddress, preValidatedSignature(input.timelock)],
      } as never);
      return { target: input.safe, value: 0n, data: out };
    },
  };
}

export function createPreflightChain(client: ReadClient, adapter: Address, guard: Address): PreflightChain {
  const read = (address: Address, abi: readonly unknown[], functionName: string, args: readonly unknown[] = []) => client.readContract({ address, abi, functionName, args });
  return {
    async isSafeTxAllowed(to, value, data, operation) {
      const [ok, reason] = (await read(adapter, ADAPTER_ABI, "isSafeTxAllowed", [to, value, data, operation])) as readonly [boolean, Hex];
      return { ok, reason };
    },
    async capBps(token) {
      return Number(await read(adapter, ADAPTER_ABI, "capBps", [token]));
    },
    async maxSpendPerTx(token) {
      return (await read(adapter, ADAPTER_ABI, "maxSpendPerTx", [token])) as bigint;
    },
    async windowStatus(token) {
      const [active, windowStart, windowCap, windowSpent] = (await read(guard, GUARD_ABI, "windowStatus", [token])) as readonly [boolean, bigint, bigint, bigint];
      return { active, windowStart, windowCap, windowSpent };
    },
    async isPaused() {
      return (await read(guard, GUARD_ABI, "isPaused")) as boolean;
    },
    async balanceOf(token) {
      const safe = (await read(guard, GUARD_ABI, "safe")) as Address;
      return (await read(token, erc20Abi, "balanceOf", [safe])) as bigint;
    },
    async windowPolicy(token) {
      const [pc, communityId, bpsKey, absKey] = (await Promise.all([
        read(guard, GUARD_ABI, "paramController"),
        read(guard, GUARD_ABI, "communityId"),
        read(guard, GUARD_ABI, "KEY_WINDOW_BPS"),
        read(guard, GUARD_ABI, "windowAbsKey", [token]),
      ])) as [Address, bigint, Hex, Hex];
      const [bps, abs] = (await Promise.all([
        read(pc, PARAM_ABI, "getUint256", [communityId, bpsKey]),
        read(pc, PARAM_ABI, "getUint256", [communityId, absKey]),
      ])) as [bigint, bigint];
      return { abs, bps };
    },
  };
}

const KEY_WINDOW_SECONDS = keccak256(toBytes("TREASURY_WINDOW_SECONDS"));

/** Window length: the community parameter, else the guard default; null when unreadable. */
export async function readWindowSeconds(client: ReadClient, input: { guard: Address; paramController: Address; communityId: number }): Promise<number | null> {
  try {
    const configured = (await client.readContract({
      address: input.paramController,
      abi: PARAM_ABI,
      functionName: "getUint256",
      args: [BigInt(input.communityId), KEY_WINDOW_SECONDS],
    })) as bigint;
    if (configured > 0n) return Number(configured);
  } catch {
    // fall through to the default
  }
  try {
    return Number((await client.readContract({ address: input.guard, abi: GUARD_ABI, functionName: "DEFAULT_WINDOW_SECONDS" })) as bigint);
  } catch {
    return null;
  }
}

export async function readAdminOpStatus(client: ReadClient, guard: Address, opHash: Hex, now: number): Promise<AdminOpStatus | null> {
  try {
    const [eta, grace] = await Promise.all([
      client.readContract({ address: guard, abi: GUARD_ABI, functionName: "adminOpEta", args: [opHash] }) as Promise<bigint>,
      client.readContract({ address: guard, abi: GUARD_ABI, functionName: "ADMIN_GRACE" }) as Promise<bigint>,
    ]);
    return deriveAdminOpStatus(Number(eta), Number(grace), now);
  } catch {
    return null;
  }
}
