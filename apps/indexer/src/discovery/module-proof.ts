import { getAddress, parseAbi, type Abi } from "viem";

import { GUARD_STORAGE_SLOT } from "../economy/safe-treasury";
import { isContractRefusal } from "../rpc/contract-refusal";
import { abiOfContract } from "./abis";
import { moduleKeys } from "./module-keys";

/**
 * Whether a registration of the registry counts for its community (SHI-359). Any community admin can register any
 * contract, so the registry alone proves nothing. The contract must say it is of that community:
 *
 * - `confirmed`: it proves it, or it is of a kind that cannot (see below) and counts as before.
 * - `refused`: it says it is of another community. The registration is ignored.
 * - `pending`: nothing proves it yet. It is checked again at the next registration of the community that counts.
 *
 * Reads are made at the block of the event. A read the contract refuses (revert, no such function, no code) is its
 * answer; any other failure is no answer and is thrown, so Ponder reads the event again.
 */
export type Proof = "confirmed" | "refused" | "pending";

const reads = parseAbi([
  "function communityId() view returns (uint256)",
  "function authority() view returns (address)",
  "function token() view returns (address)",
  "function safe() view returns (address)",
]);

const ZERO = "0x0000000000000000000000000000000000000000";

/** The value, or `refused` when the contract itself refuses the read. */
const read = async (context: any, address: string, functionName: string, abi: Abi = reads, args: readonly unknown[] = []) => {
  try {
    return { value: (await context.client.readContract({ address: getAddress(address), abi, functionName, args })) as unknown };
  } catch (error) {
    if (isContractRefusal(error)) return { refused: true as const };
    throw error;
  }
};

const sameAddress = (a: unknown, b: string) => typeof a === "string" && a.toLowerCase() === b.toLowerCase();

/** The community a contract says it is of, or `undefined` when it has no `communityId()`. */
export const communityOf = async (context: any, address: string): Promise<number | undefined> => {
  const answer = await read(context, address, "communityId");
  if ("refused" in answer) return undefined;
  if (typeof answer.value !== "bigint" && typeof answer.value !== "number") throw new Error(`communityId() of ${address} gave no number`);
  const id = BigInt(answer.value);
  return id > 0n && id <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(id) : 0; // 0: of no community
};

const ofCommunity = (said: number | undefined, communityId: number): Proof | undefined =>
  said === undefined ? undefined : said === communityId ? "confirmed" : "refused";

/** Registry fields whose contracts are not AccessManaged by the community, or are not modules of it. */
const NOT_MANAGED_FIELDS = new Set(["accessManager", "governor", "timelock", "countingMultiChoice", "treasuryVault", "paramController"]);

/** ShiftAccessManager: a module in the registry record of the community says it is of it and names it as `authority()`. */
const proveAccessManager = async (context: any, address: string, communityId: number): Promise<Proof> => {
  const registry = context.contracts?.CommunityRegistry?.address;
  const registryAbi = abiOfContract("CommunityRegistry");
  if (!registry || !registryAbi) return "pending";
  const record = await read(context, registry, "getCommunityModules", registryAbi, [BigInt(communityId)]);
  if ("refused" in record) return "pending";
  for (const [field, module] of Object.entries((record.value ?? {}) as Record<string, unknown>)) {
    if (NOT_MANAGED_FIELDS.has(field) || typeof module !== "string" || sameAddress(module, ZERO) || sameAddress(module, address)) continue;
    if ((await communityOf(context, module)) !== communityId) continue;
    const authority = await read(context, module, "authority");
    if (!("refused" in authority) && sameAddress(authority.value, address)) return "confirmed";
  }
  return "pending";
};

/** ShiftGovernor: the membership token it was built with says it is of the community. */
const proveGovernor = async (context: any, address: string, communityId: number): Promise<Proof> => {
  const token = await read(context, address, "token");
  if ("refused" in token || typeof token.value !== "string") return "confirmed"; // not a governor of Shift: as before
  return ofCommunity(await communityOf(context, token.value), communityId) ?? "confirmed";
};

/** Safe: its guard is a TreasuryPolicyGuard of the community that guards this very Safe. */
const proveSafe = async (context: any, address: string, communityId: number): Promise<Proof> => {
  const slot = (await context.client.getStorageAt({ address: getAddress(address), slot: GUARD_STORAGE_SLOT })) as string | undefined;
  const guard = slot && /^0x[0-9a-f]{64}$/i.test(slot) ? `0x${slot.slice(-40)}` : ZERO;
  if (sameAddress(guard, ZERO)) return "confirmed"; // no guard yet: as before
  const said = ofCommunity(await communityOf(context, guard), communityId);
  if (said !== "confirmed") return said ?? "confirmed"; // a guard that is not of Shift says nothing
  const guarded = await read(context, guard, "safe");
  if ("refused" in guarded) return "confirmed";
  return sameAddress(guarded.value, address) ? "confirmed" : "refused";
};

export const proveRegistration = async (context: any, input: { communityId: number; moduleKey: string; address: string }): Promise<Proof> => {
  const { communityId, moduleKey, address } = input;
  if (moduleKey === moduleKeys.PARAM_CONTROLLER) return "confirmed"; // shared by every community
  const code = await context.client.getCode({ address: getAddress(address) });
  if (!code || code === "0x") return "confirmed"; // an account without code emits nothing and answers nothing: as before
  const said = ofCommunity(await communityOf(context, address), communityId);
  if (said) return said;
  if (moduleKey === moduleKeys.TREASURY_VAULT) return proveSafe(context, address, communityId);
  if (moduleKey === moduleKeys.SHIFT_GOVERNOR) return proveGovernor(context, address, communityId);
  if (moduleKey === moduleKeys.ACCESS_MANAGER) return proveAccessManager(context, address, communityId);
  // The timelock, keys that are not of Shift and older modules without communityId(): first community keeps it, as before
  return "confirmed";
};
