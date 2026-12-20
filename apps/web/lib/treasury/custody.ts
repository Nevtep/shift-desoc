import { zeroAddress, type Address } from "viem";

import guardArtifact from "../../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import adapterArtifact from "../../abis/TreasuryAdapter.json" assert { type: "json" };
import safeArtifact from "../../abis/ISafe.json" assert { type: "json" };
import { SAFE_GUARD_SLOT, SAFE_MODULE_GUARD_SLOT } from "../deploy/safe-treasury";

const GUARD_ABI = guardArtifact.abi as readonly unknown[];
const ADAPTER_ABI = adapterArtifact.abi as readonly unknown[];
const SAFE_ABI = safeArtifact.abi as readonly unknown[];
const SENTINEL_MODULES = "0x0000000000000000000000000000000000000001" as const;

export type CustodyReadClient = {
  readContract(args: { address: Address; abi: readonly unknown[]; functionName: string; args?: readonly unknown[] }): Promise<unknown>;
  getStorageAt(args: { address: Address; slot: `0x${string}` }): Promise<`0x${string}` | undefined>;
};

/** Custody facts read ON CHAIN (SHI-247 S7). `null` = the read failed (unknown), never a default. */
export type CustodyFacts = {
  safe: Address;
  owners: Address[] | null;
  threshold: number | null;
  /** Safe transaction-guard slot. */
  txGuard: Address | null;
  moduleGuard: Address | null;
  /** The guard the TreasuryAdapter points at. */
  policyGuard: Address | null;
  timelock: Address | null;
  modules: Address[] | null;
  paused: boolean | null;
  pausedUntil: number | null;
  repauseAvailableAt: number | null;
};

export type CustodyAlert = "guardMismatch" | "moduleGuardMismatch" | "modulesEnabled" | "paused" | "notGoverned" | "unreadable";

async function attempt<T>(read: () => Promise<T>): Promise<T | null> {
  try {
    return await read();
  } catch {
    return null;
  }
}

function slotToAddress(slot: `0x${string}` | undefined | null): Address | null {
  if (!slot || slot.length < 42) return null;
  const hex = slot.replace(/^0x/, "").padStart(64, "0");
  return `0x${hex.slice(24)}` as Address;
}

export async function readCustody(
  client: CustodyReadClient,
  input: { safe: Address; adapter: Address; now?: number }
): Promise<CustodyFacts> {
  const { safe, adapter } = input;
  const read = <T,>(address: Address, abi: readonly unknown[], functionName: string) =>
    attempt(async () => (await client.readContract({ address, abi, functionName })) as T);

  const [owners, thresholdRaw, txGuardSlot, moduleGuardSlot, modulesRaw, policyGuard] = await Promise.all([
    read<Address[]>(safe, SAFE_ABI, "getOwners"),
    read<bigint>(safe, SAFE_ABI, "getThreshold"),
    attempt(() => client.getStorageAt({ address: safe, slot: SAFE_GUARD_SLOT })),
    attempt(() => client.getStorageAt({ address: safe, slot: SAFE_MODULE_GUARD_SLOT })),
    attempt(async () => (await client.readContract({ address: safe, abi: SAFE_ABI, functionName: "getModulesPaginated", args: [SENTINEL_MODULES, 50n] })) as readonly [Address[], Address]),
    read<Address>(adapter, ADAPTER_ABI, "guard"),
  ]);

  const guardKnown = policyGuard && policyGuard !== zeroAddress ? policyGuard : null;
  const [timelock, pausedUntilRaw, repauseRaw] = guardKnown
    ? await Promise.all([
        read<Address>(guardKnown, GUARD_ABI, "timelock"),
        read<bigint>(guardKnown, GUARD_ABI, "pausedUntil"),
        read<bigint>(guardKnown, GUARD_ABI, "repauseAvailableAt"),
      ])
    : [null, null, null];

  const now = input.now ?? Math.floor(Date.now() / 1000);
  const pausedUntil = pausedUntilRaw === null ? null : Number(pausedUntilRaw);
  return {
    safe,
    owners,
    threshold: thresholdRaw === null ? null : Number(thresholdRaw),
    txGuard: txGuardSlot === null ? null : slotToAddress(txGuardSlot) ?? zeroAddress,
    moduleGuard: moduleGuardSlot === null ? null : slotToAddress(moduleGuardSlot) ?? zeroAddress,
    policyGuard: guardKnown ?? (policyGuard === zeroAddress ? zeroAddress : null),
    timelock,
    modules: modulesRaw ? [...modulesRaw[0]] : null,
    paused: pausedUntil === null ? null : now < pausedUntil,
    pausedUntil,
    repauseAvailableAt: repauseRaw === null ? null : Number(repauseRaw),
  };
}

const same = (a: string | null, b: string | null) => a !== null && b !== null && a.toLowerCase() === b.toLowerCase();

/** Whether the Timelock alone can move the Safe's money, so that a proposal can; null when it was not read. */
export function isGovernedBy(f: Pick<CustodyFacts, "owners" | "threshold">, timelock: Address | null): boolean | null {
  if (f.owners === null || f.threshold === null) return null;
  return f.owners.length === 1 && same(f.owners[0], timelock) && f.threshold === 1;
}

/** Warnings shown on the Custody section. Unknown facts raise `unreadable` rather than passing silently. */
export function deriveCustodyAlerts(f: CustodyFacts): CustodyAlert[] {
  const alerts: CustodyAlert[] = [];
  if (f.owners === null || f.threshold === null || f.policyGuard === null || f.txGuard === null || f.moduleGuard === null || f.modules === null) {
    alerts.push("unreadable");
  }
  if (f.policyGuard !== null && f.txGuard !== null && !same(f.txGuard, f.policyGuard)) alerts.push("guardMismatch");
  if (f.policyGuard !== null && f.moduleGuard !== null && !same(f.moduleGuard, f.policyGuard)) alerts.push("moduleGuardMismatch");
  if (f.modules !== null && f.modules.length > 0) alerts.push("modulesEnabled");
  if (f.paused) alerts.push("paused");
  if (isGovernedBy(f, f.timelock) === false) alerts.push("notGoverned");
  return alerts;
}
