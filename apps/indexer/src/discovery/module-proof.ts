import { getAddress, parseAbi, toFunctionSelector, type Abi } from "viem";

import { GUARD_STORAGE_SLOT } from "../economy/safe-treasury";
import { isContractRefusal } from "../rpc/contract-refusal";
import { abiOfContract } from "./abis";
import { moduleKeys } from "./module-keys";

/**
 * Whether a registration of the registry counts for its community (SHI-359). Any community admin can register any
 * contract, so the registry alone proves nothing. The contract must say it is of that community:
 *
 * - `proven`: state that only that community could write says so. What it said before its registration is read too.
 * - `kept`: it is of a kind that cannot prove anything (see below): it counts for the first community that registers it,
 *   as before, and only from its registration.
 * - `refused`: it says it is of another community. The registration is ignored.
 * - `pending`: nothing proves it yet. It is checked again at the next registration of the community that counts, and
 *   at each `TargetFunctionRoleUpdated` of the contract (an AccessManager whose roles are wired after its registration),
 *   and at each `ChangedGuard` or `GuardSet` (a Safe without its guard yet).
 *
 * Reads are made at the block of the event. A read the contract refuses (revert, no such function, no code) is its
 * answer; any other failure is no answer and is thrown, so Ponder reads the event again.
 */
export type Proof = "proven" | "kept" | "refused" | "pending";

const reads = parseAbi([
  "function communityId() view returns (uint256)",
  "function authority() view returns (address)",
  "function token() view returns (address)",
  "function safe() view returns (address)",
  "function getTargetFunctionRole(address target, bytes4 selector) view returns (uint64)",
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
  said === undefined ? undefined : said === communityId ? "proven" : "refused";

/**
 * A function of each module that the deploy (scripts/hardhat/community-deploy-lib.ts wireCommunityRoles) and the wizard
 * (BootstrapCoordinator.configureAccessManager) restrict to a role other than ADMIN (0, the default), by registry field.
 * From apps/web/lib/deploy/access-matrix.json; test/unit/module-proof-wiring.test.ts keeps them the same.
 */
export const WIRED_FUNCTIONS: Record<string, string> = {
  membershipToken: "mint(address,uint256,string)",
  verifierManager: "freezeJury(uint256,uint256,address[])",
  verifierPowerToken: "mint(address,uint256,string)",
  valuableActionRegistry: "issueEngagement(address,uint8,bytes32,bytes)",
  valuableActionSBT: "mintEngagement(address,uint8,bytes32,bytes)",
  revenueRouter: "registerPosition(uint256)",
  cohortRegistry: "markRecovered(uint256,uint256)",
  marketplace: "holdOrder(uint256)",
  storeCatalog: "takeUnit(uint256)",
  housingManager: "consume(uint256,address,bytes,uint256,uint256)",
};

/**
 * ShiftAccessManager. It has no `communityId()`, and getters of contracts that the registering community deploys prove
 * nothing (a decoy of its own can name any AccessManager as its `authority()`). What proves it is state that only its
 * admin can write: it restricts a function of a module of the community to a role. That module must also say it is of the
 * community and name the AccessManager as its authority. The deploy wires the roles after the registration, so this is
 * mostly proven later, at a `TargetFunctionRoleUpdated` (src/discovery/registration.ts).
 */
const proveAccessManager = async (context: any, address: string, communityId: number): Promise<Proof> => {
  const registry = context.contracts?.CommunityRegistry?.address;
  if (!registry) return "pending";
  const record = await read(context, registry, "getCommunityModules", abiOfContract("CommunityRegistry"), [BigInt(communityId)]);
  if ("refused" in record) return "pending";
  for (const [field, module] of Object.entries((record.value ?? {}) as Record<string, unknown>)) {
    const wired = WIRED_FUNCTIONS[field];
    if (!wired || typeof module !== "string" || sameAddress(module, ZERO) || sameAddress(module, address)) continue;
    const role = await read(context, address, "getTargetFunctionRole", reads, [getAddress(module), toFunctionSelector(wired)]);
    if ("refused" in role || BigInt(role.value as bigint) === 0n) continue;
    if ((await communityOf(context, module)) !== communityId) continue;
    const authority = await read(context, module, "authority");
    if (!("refused" in authority) && sameAddress(authority.value, address)) return "proven";
  }
  return "pending";
};

/** ShiftGovernor: the membership token it was built with says it is of the community. */
const proveGovernor = async (context: any, address: string, communityId: number): Promise<Proof> => {
  const token = await read(context, address, "token");
  if ("refused" in token || typeof token.value !== "string") return "kept"; // not a governor of Shift: as before
  return ofCommunity(await communityOf(context, token.value), communityId) ?? "kept";
};

/**
 * Safe: its guard is a TreasuryPolicyGuard of the community that guards this very Safe. Until it has one, nothing proves
 * whose Safe it is, and the first community to register it must not take it: the registration waits, and is checked
 * again at the `ChangedGuard` of the Safe and the `GuardSet` of the community's TreasuryAdapter.
 */
const proveSafe = async (context: any, address: string, communityId: number): Promise<Proof> => {
  const slot = (await context.client.getStorageAt({ address: getAddress(address), slot: GUARD_STORAGE_SLOT })) as string | undefined;
  const guard = slot && /^0x[0-9a-f]{64}$/i.test(slot) ? `0x${slot.slice(-40)}` : ZERO;
  if (sameAddress(guard, ZERO)) return "pending";
  const said = ofCommunity(await communityOf(context, guard), communityId);
  if (said !== "proven") return said ?? "pending"; // a guard that is not of Shift says nothing
  const guarded = await read(context, guard, "safe");
  if ("refused" in guarded) return "pending";
  return sameAddress(guarded.value, address) ? "proven" : "refused";
};

export const proveRegistration = async (context: any, input: { communityId: number; moduleKey: string; address: string }): Promise<Proof> => {
  const { communityId, moduleKey, address } = input;
  if (moduleKey === moduleKeys.PARAM_CONTROLLER) return "kept"; // shared by every community
  const code = await context.client.getCode({ address: getAddress(address) });
  if (!code || code === "0x") return "kept"; // an account without code emits nothing and answers nothing: as before
  const said = ofCommunity(await communityOf(context, address), communityId);
  if (said) return said;
  if (moduleKey === moduleKeys.TREASURY_VAULT) return proveSafe(context, address, communityId);
  if (moduleKey === moduleKeys.SHIFT_GOVERNOR) return proveGovernor(context, address, communityId);
  if (moduleKey === moduleKeys.ACCESS_MANAGER) return proveAccessManager(context, address, communityId);
  // The timelock, keys that are not of Shift and older modules without communityId(): first community keeps it, as before
  return "kept";
};
