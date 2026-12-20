import type { Abi, PublicClient } from "viem";

import requestHubArtifact from "../../abis/RequestHub.json" assert { type: "json" };
import { COMMUNITY_REGISTRY_ABI, WORK_OFFERS_ABI } from "./compiled-abis";

type Address = `0x${string}`;

const REQUEST_HUB_ABI = requestHubArtifact.abi as Abi;

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

/**
 * Every deployed module that stores the community id or the CommunityRegistry. They are written once, when the module is
 * deployed, with the id the registry was about to assign; `bootstrapCommunity` assigns the real one later. A unit test
 * compares this list with the bundled ABIs. `key` is the run address; `registryKey` its name in `getCommunityModules`
 * when it differs.
 */
export const COMMUNITY_BOUND_MODULES = [
  { key: "membershipToken", name: "MembershipTokenERC20Votes", idGetter: "communityId", storesRegistry: false },
  { key: "verifierPowerToken", name: "VerifierPowerToken1155", idGetter: "communityId", storesRegistry: false },
  { key: "verifierElection", name: "VerifierElection", idGetter: "communityId", storesRegistry: true },
  { key: "verifierManager", name: "VerifierManager", idGetter: "communityId", storesRegistry: false },
  { key: "valuableActionRegistry", name: "ValuableActionRegistry", idGetter: "communityId", storesRegistry: true },
  { key: "valuableActionSBT", name: "ValuableActionSBT", idGetter: "communityId", storesRegistry: false },
  { key: "engagements", registryKey: "engagementsManager", name: "Engagements", idGetter: "communityId", storesRegistry: false },
  { key: "positionManager", name: "PositionManager", idGetter: "communityId", storesRegistry: false },
  { key: "credentialManager", name: "CredentialManager", idGetter: "communityId", storesRegistry: false },
  { key: "cohortRegistry", name: "CohortRegistry", idGetter: "communityId", storesRegistry: false },
  { key: "investmentCohortManager", name: "InvestmentCohortManager", idGetter: "communityId", storesRegistry: true },
  { key: "revenueRouter", name: "RevenueRouter", idGetter: "communityId", storesRegistry: false },
  { key: "treasuryAdapter", name: "TreasuryAdapter", idGetter: "communityId", storesRegistry: true },
  { key: "treasuryGuard", name: "TreasuryPolicyGuard", idGetter: "communityId", storesRegistry: false },
  { key: "commerceDisputes", name: "CommerceDisputes", idGetter: "communityId", storesRegistry: false },
  { key: "marketplace", name: "Marketplace", idGetter: "communityId", storesRegistry: false },
  { key: "housingManager", name: "HousingManager", idGetter: "communityId", storesRegistry: false },
  { key: "projectFactory", name: "ProjectFactory", idGetter: "communityId", storesRegistry: false },
  { key: "storeCatalog", name: "StoreCatalog", idGetter: "communityId", storesRegistry: false },
  { key: "sbtPermissions", name: "SBTPermissions", idGetter: "communityId", storesRegistry: false },
  { key: "positionSanctions", name: "PositionSanctions", idGetter: "communityId", storesRegistry: false },
  // The hub takes its id from the first request, so zero means "not bound yet" and says nothing about the run.
  { key: "requestHub", name: "RequestHub", idGetter: "boundCommunityId", storesRegistry: true },
  { key: "draftsManager", name: "DraftsManager", idGetter: "communityId", storesRegistry: true },
  { key: "membershipInvites", name: "MembershipInvites", idGetter: "communityId", storesRegistry: false },
  { key: "workOffers", name: "WorkOffers", idGetter: "communityId", storesRegistry: true },
] as const;

export type CommunityBoundKey = (typeof COMMUNITY_BOUND_MODULES)[number]["key"];
export type CommunityBoundAddresses = Partial<Record<CommunityBoundKey, Address>>;

/** `null` is a value that could not be read. `communityId` is absent for a hub nobody has used yet. */
export type CommunityBinding = { name: string; communityId?: bigint | null; registry?: string | null };

const isSet = (value: unknown): value is Address =>
  typeof value === "string" && /^0x[a-fA-F0-9]{40}$/.test(value) && value.toLowerCase() !== ZERO_ADDRESS;

/** Reads the id and the registry each present module was built with. */
export async function readCommunityBindings(
  client: Pick<PublicClient, "readContract">,
  addresses: CommunityBoundAddresses,
): Promise<CommunityBinding[]> {
  // The getters have the same signature in every module, so one compiled ABI serves them all.
  const read = (address: Address, functionName: string): Promise<unknown> =>
    client
      .readContract({ address, abi: functionName === "boundCommunityId" ? REQUEST_HUB_ABI : WORK_OFFERS_ABI, functionName })
      .catch(() => null);
  return Promise.all(
    COMMUNITY_BOUND_MODULES.filter((module) => isSet(addresses[module.key])).map(async (module) => {
      const address = addresses[module.key] as Address;
      const [id, registry] = await Promise.all([
        read(address, module.idGetter),
        module.storesRegistry ? read(address, "communityRegistry") : undefined,
      ]);
      const communityId = typeof id === "bigint" ? id : null;
      const unused = module.idGetter === "boundCommunityId" && communityId === 0n;
      return {
        name: module.name,
        ...(unused ? {} : { communityId }),
        ...(module.storesRegistry ? { registry: typeof registry === "string" ? registry : null } : {}),
      };
    }),
  );
}

export type CommunityBindingProblems = {
  /** Modules built for another community or another registry. */
  wrong: string[];
  /** Modules whose id or registry could not be read. */
  unreadable: string[];
};

export function findBindingProblems(
  bindings: readonly CommunityBinding[],
  communityId: bigint,
  communityRegistry: string,
): CommunityBindingProblems {
  const wrong: string[] = [];
  const unreadable: string[] = [];
  for (const { name, communityId: id, registry } of bindings) {
    if (id === null || registry === null) unreadable.push(name);
    if (typeof id === "bigint" && id !== communityId) wrong.push(`${name} belongs to community ${id}`);
    if (typeof registry === "string" && registry.toLowerCase() !== communityRegistry.toLowerCase()) {
      wrong.push(`${name} uses registry ${registry}`);
    }
  }
  return { wrong, unreadable };
}

export function describeBindingProblems(...args: Parameters<typeof findBindingProblems>): string[] {
  const { wrong, unreadable } = findBindingProblems(...args);
  return [...wrong, ...unreadable.map((name) => `${name} could not be read`)];
}

/** The run addresses with every module the registry lists on top: those are the ones the community really uses. */
export function withRegistryModules(run: CommunityBoundAddresses, registered: Record<string, unknown>): CommunityBoundAddresses {
  const addresses = { ...run };
  for (const module of COMMUNITY_BOUND_MODULES) {
    const address = registered["registryKey" in module ? module.registryKey : module.key];
    if (isSet(address)) addresses[module.key] = address;
  }
  return addresses;
}

/**
 * The modules of the run cannot serve the community. Earlier attempts may have given them roles, so the message speaks
 * only of this one; every caller throws it before sending any role or money.
 */
export class CommunityIdMismatchError extends Error {
  constructor(reason: string) {
    super(
      `Community ID mismatch: ${reason}. This attempt moved no role or money. Use Resume first, in case the network node was behind; deploy the contract layers again with "Start over" only if it says the same.`,
    );
    this.name = "CommunityIdMismatchError";
  }
}

export function assertBindings(bindings: readonly CommunityBinding[], communityId: bigint, communityRegistry: string): void {
  const { wrong, unreadable } = findBindingProblems(bindings, communityId, communityRegistry);
  if (wrong.length > 0) {
    throw new CommunityIdMismatchError(
      `the contracts of this deployment must belong to community ${communityId} of registry ${communityRegistry}, but ${wrong.join(", ")}`,
    );
  }
  if (unreadable.length > 0) {
    throw new Error(
      `Cannot confirm which community these contracts were built for: ${unreadable.join(", ")} could not be read. Nothing was sent; use Resume to try again.`,
    );
  }
}

/**
 * The one community id all the modules of the run were built for; undefined when none is deployed yet. Throws when they
 * disagree or cannot be read.
 */
export async function readBuiltCommunityId(
  client: Pick<PublicClient, "readContract">,
  addresses: CommunityBoundAddresses,
  communityRegistry: string,
): Promise<bigint | undefined> {
  const bindings = await readCommunityBindings(client, addresses);
  if (bindings.length === 0) return undefined;
  // Coordination is the last layer deployed, so when ids are mixed the older modules are the ones named as wrong.
  const readable = bindings.filter((binding) => typeof binding.communityId === "bigint");
  const reference = readable.find((binding) => binding.name === "WorkOffers") ?? readable[0];
  const builtId = reference?.communityId ?? 0n;
  assertBindings(bindings, builtId, communityRegistry);
  return builtId;
}

/**
 * Compares the id the modules were built for with the one the registry would assign next. "free" means the registration
 * would get exactly that id; "taken" means somebody (maybe this run) already registered it.
 */
export async function readCommunityIdStatus(
  client: Pick<PublicClient, "readContract">,
  communityRegistry: Address,
  builtId: bigint,
): Promise<"free" | "taken"> {
  const next = (await client.readContract({
    address: communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    functionName: "nextCommunityId",
  })) as bigint;
  if (next < builtId) {
    throw new Error(
      `Cannot register the community yet: the network node is behind (its next community ID is ${next}, these contracts were built for ${builtId}). Nothing was sent; use Resume to try again.`,
    );
  }
  return next === builtId ? "free" : "taken";
}

/** First and last block with exactly this timestamp. Walks back from the head, so a recent registration costs few reads. */
async function findBlocksAt(client: PublicClient, timestamp: bigint): Promise<{ fromBlock: bigint; toBlock: bigint }> {
  const timeOf = async (blockNumber: bigint) => (await client.getBlock({ blockNumber })).timestamp;
  const head = await client.getBlock();
  const latest = head.number;
  if (head.timestamp < timestamp) throw new Error("the network node is behind the registration");

  let high = latest;
  let low = latest;
  for (let step = 1n; low > 0n; step *= 2n) {
    low = low > step ? low - step : 0n;
    if ((await timeOf(low)) < timestamp) break;
    high = low;
  }
  while (high - low > 1n) {
    const middle = (high + low) / 2n;
    if ((await timeOf(middle)) < timestamp) low = middle;
    else high = middle;
  }
  let toBlock = high;
  while (toBlock < latest && (await timeOf(toBlock + 1n)) === timestamp) toBlock += 1n;
  return { fromBlock: high, toBlock };
}

/**
 * Whether the community registered with this id was created by this run. Both must hold:
 * - the registry's own CommunityRegistered event names `deployer` as the creator. The registry writes `msg.sender`
 *   there, so nobody else can produce it. The current admins and modules are not enough: a stranger can register the id,
 *   point it at these contracts and make the deployer an admin.
 * - the registered modules are exactly the ones of this run, which tells it apart from other runs of the same wallet.
 * A failed read throws: it is never taken as a yes or a no.
 */
export async function isCommunityOfThisRun(
  client: PublicClient,
  run: { communityRegistry: Address; communityId: bigint; deployer: Address; modules: Record<string, string> },
): Promise<boolean> {
  const { communityRegistry, communityId, deployer, modules } = run;
  const read = (functionName: string, args: readonly unknown[]) =>
    client.readContract({ address: communityRegistry, abi: COMMUNITY_REGISTRY_ABI, functionName, args });

  if ((await read("communityAdmins", [communityId, deployer])) !== true) return false;
  const registered = (await read("getCommunityModules", [communityId])) as Record<string, string>;
  const sameModules = Object.entries(modules).every(
    ([key, address]) => !isSet(address) || registered[key]?.toLowerCase() === address.toLowerCase(),
  );
  if (!sameModules) return false;

  const { createdAt } = (await read("getCommunity", [communityId])) as { createdAt: bigint };
  const logs = await client.getContractEvents({
    address: communityRegistry,
    abi: COMMUNITY_REGISTRY_ABI,
    eventName: "CommunityRegistered",
    args: { communityId, creator: deployer },
    ...(await findBlocksAt(client, createdAt)),
  });
  return logs.some((log) => {
    const args = (log as unknown as { args?: { communityId?: bigint; creator?: string } }).args;
    return args?.communityId === communityId && args.creator?.toLowerCase() === deployer.toLowerCase();
  });
}

const OWNERSHIP_READS = 4;
const OWNERSHIP_WAIT_MS = 2_000;

/**
 * Passes only when `isCommunityOfThisRun`; otherwise the id belongs to somebody else and the run cannot continue. A node
 * that is behind also answers "no" (not admin, no modules, no event), so it is asked again before concluding.
 */
export async function requireCommunityOfThisRun(client: PublicClient, run: Parameters<typeof isCommunityOfThisRun>[1]): Promise<void> {
  let failure: unknown;
  for (let read = 1; read <= OWNERSHIP_READS; read += 1) {
    try {
      if (await isCommunityOfThisRun(client, run)) return;
      failure = undefined;
    } catch (error) {
      failure = error;
    }
    if (read < OWNERSHIP_READS) await new Promise((resolve) => setTimeout(resolve, OWNERSHIP_WAIT_MS));
  }
  if (failure !== undefined) {
    throw new Error(
      `Cannot confirm who registered community ${run.communityId}: ${failure instanceof Error ? failure.message : String(failure)}. This attempt moved no role or money; use Resume to try again.`,
    );
  }
  throw new CommunityIdMismatchError(
    `the contracts of this deployment were built for community ${run.communityId} of registry ${run.communityRegistry}, but another deployment registered that community first`,
  );
}
