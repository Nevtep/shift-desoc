import { projectTreasurySafeRegistered } from "../economy/safe-treasury-handlers";
import { asSavedStep } from "../ponder";
import { abiOfContract } from "./abis";
import { catchUpMaxBlocks, catchUpPast, hasCatchUp, pastOf, type CatchUpPlan } from "./catch-up";
import { applyModuleAddressUpdate, recordPending } from "./mapping-windows";
import { communityOf, proveRegistration, type Proof } from "./module-proof";
import { moduleKeys } from "./module-keys";
import { writeUnmappedEmitterTelemetry } from "./unmapped-emitter-telemetry";
import { everCounted, openWindowId, pendingCommunitiesOf, pendingWindowsOf, windowsOfEmitter } from "./windows";

const ZERO = "0x0000000000000000000000000000000000000000";

export type Registration = {
  communityId: number;
  moduleKey: string;
  oldAddress: string;
  newAddress: string;
  blockNumber: bigint;
  logIndex: number;
  txHash: string;
  timestamp: Date;
  /** A registration proven after it happened keeps the id of its window (src/discovery/windows.ts). */
  windowId?: string;
};

/** The registration does not count: the previous contract of the role stops counting all the same, as the registry says. */
const ignore = async (context: any, input: Registration, reason: string, extra: Record<string, unknown> = {}) => {
  console.warn(`[indexer] registration ignored: ${reason}`, {
    communityId: input.communityId,
    moduleKey: input.moduleKey,
    contract: input.newAddress,
    transaction: input.txHash,
    ...extra,
  });
  await applyModuleAddressUpdate(context, { ...input, newAddress: ZERO });
};

/**
 * The other community that proved this contract is its own and holds it now. Only a proof blocks: a registration that
 * proves nothing (`kept`) gives no right over the contract, so several communities may keep it, and an event goes to
 * the one it names (src/discovery/resolve-community-from-emitter.ts).
 */
const otherHolder = async (context: any, input: Registration) => {
  if (input.moduleKey === moduleKeys.PARAM_CONTROLLER) return undefined; // shared by every community
  const windows = await windowsOfEmitter(context.db, input.newAddress.toLowerCase(), input.blockNumber);
  return windows.find((window) => window.activeToBlock == null && window.proof === "proven" && Number(window.communityId) !== input.communityId)
    ?.communityId;
};

/**
 * What the contract said before this registration, for a contract that proved its community (or the ParamController)
 * and that never counted before: once it counted, its logs were indexed. Undefined: no catch-up.
 */
const catchUp = async (context: any, input: Registration, proof: Proof): Promise<{ startBlock: bigint; plan?: CatchUpPlan } | undefined> => {
  const address = input.newAddress.toLowerCase();
  const reads = proof === "proven" || input.moduleKey === moduleKeys.PARAM_CONTROLLER;
  if (!reads || (await everCounted(context.db, address))) return undefined;
  const past = await pastOf(context, address, input.blockNumber);
  if (past === undefined) return undefined;
  const startBlock = past.fromBlock;
  if (!hasCatchUp(input.moduleKey)) return { startBlock };
  if (!past.tooFar) {
    const plan: CatchUpPlan = {
      chainId: context.network.chainId,
      address,
      moduleKey: input.moduleKey,
      fromBlock: startBlock,
      toBlock: input.blockNumber,
      toLogIndex: input.logIndex,
      txHash: input.txHash,
      timestamp: input.timestamp,
    };
    return { startBlock, plan };
  }
  // Too far to read: the contract counts from its registration, and an alert says what was not read
  await writeUnmappedEmitterTelemetry({
    db: context.db,
    chainId: context.network.chainId,
    emitterAddress: address,
    moduleKeyHint: input.moduleKey,
    eventName: `catch-up skipped: more than ${catchUpMaxBlocks()} blocks`,
    blockNumber: input.blockNumber,
    txHash: input.txHash,
    logIndex: input.logIndex,
    timestamp: input.timestamp,
  });
  return undefined;
};

/** The registration counts. Once these rows are saved, the past logs go to their handlers and waiting registrations are checked again. */
const confirm = async (context: any, event: any, input: Registration, proof: Proof) => {
  const address = input.newAddress.toLowerCase();
  let startBlock: bigint | undefined;
  let plan: CatchUpPlan | undefined;
  if (address !== ZERO) {
    const holder = await otherHolder(context, input);
    if (holder !== undefined) return ignore(context, input, "the contract counts for another community", { holder });
    ({ startBlock, plan } = (await catchUp(context, input, proof)) ?? {});
    // The Safe is set up before its registration: its registration reads its state (SHI-247)
    if (input.moduleKey === moduleKeys.TREASURY_VAULT) await projectTreasurySafeRegistered(context, event, { communityId: input.communityId, safe: input.newAddress });
  }
  await applyModuleAddressUpdate(context, { ...input, startBlock, proof: proof === "proven" ? "proven" : "kept" });
  context.later(async (saved: any) => {
    if (plan) await catchUpPast(saved, plan); // read and given one range at a time, once these rows are saved
    await checkPending(saved, event, [input.communityId]);
  });
};

/**
 * The registrations that nothing proved yet at the last block checked. Reads are made at a block, not at an event, so
 * the answer is the same at every other event of that block: it is not asked again for each module of a new community
 * (SHI-449).
 */
let unproven: { block: string; ids: Set<string> } = { block: "", ids: new Set() };

/** Registrations of these communities that waited for a proof: some may be proven now, at the current event. */
export const checkPending = async (context: any, event: any, communityIds: number[]) => {
  const block = `${context.network.chainId}:${event.block.hash}`;
  if (unproven.block !== block) unproven = { block, ids: new Set() };
  const { ids } = unproven;
  for (const communityId of communityIds) {
    for (const pending of await pendingWindowsOf(context.db, communityId)) {
      if (event.block.hash && ids.has(String(pending.id))) continue;
      const [, chainId, txHash, logIndex] = String(pending.id).split(":");
      await asSavedStep("CommunityRegistry:ModuleAddressUpdated", context, async (inner) => {
        const proof = await proveRegistration(inner, { communityId, moduleKey: pending.moduleKey, address: pending.emitterAddress });
        if (proof === "pending") {
          ids.add(String(pending.id));
          return;
        }
        // It counts from this event, the one that proves it; its window keeps the id of its registration
        const input: Registration = {
          communityId,
          moduleKey: pending.moduleKey,
          oldAddress: ZERO,
          newAddress: pending.emitterAddress,
          blockNumber: BigInt(event.block.number),
          logIndex: Number(event.log.logIndex),
          txHash: String(event.transaction.hash),
          timestamp: new Date(Number(event.block.timestamp) * 1000),
          windowId: openWindowId(Number(chainId), String(txHash), Number(logIndex)),
        };
        if (proof === "refused") return ignore(inner, input, "the contract is of another community");
        await confirm(inner, event, input, proof);
      }, event);
    }
  }
};

/**
 * An event of the contract that may prove one of its registrations that waited: an AccessManager restricted a function
 * (`TargetFunctionRoleUpdated`), a Safe got its guard (`ChangedGuard`).
 */
export const checkPendingOfEmitter = async (context: any, event: any) => {
  const communities = await pendingCommunitiesOf(context.db, String(event.log.address));
  if (communities.length > 0) context.later((saved: any) => checkPending(saved, event, communities));
};

/** The last block whose registrations were read together. Only to not do it again at each registration of the block. */
let readTogether = "";

/**
 * Reads at the same time what the registrations of one block ask one after another (SHI-449): a new community registers
 * all its modules at once, and events wait for each other. The answers stay in Ponder's cache, by block, where each
 * registration finds them. Nothing is decided here: a read that fails is made again by the registration that needs it.
 */
const readBlockTogether = async (context: any, event: any, input: Registration) => {
  const block = `${context.network.chainId}:${input.communityId}:${input.blockNumber}:${event.block.hash ?? ""}`;
  if (readTogether === block) return;
  readTogether = block;
  const registry = context.contracts?.CommunityRegistry?.address;
  if (!registry) return;
  const record = await context.client
    .readContract({ address: registry, abi: abiOfContract("CommunityRegistry"), functionName: "getCommunityModules", args: [BigInt(input.communityId)] })
    .catch((error: Error) => console.warn("[indexer] the modules of a block are read one by one", { block, reason: error?.message }));
  const modules = Object.values((record ?? {}) as Record<string, unknown>).filter((module): module is string => typeof module === "string");
  const fresh: string[] = [];
  for (const module of new Set(modules.map((address) => address.toLowerCase()))) {
    if (module !== ZERO && !(await everCounted(context.db, module))) fresh.push(module);
  }
  if (fresh.length < 2) return;
  await Promise.allSettled(
    fresh.map(async (module) => {
      // The past of a contract of another community is never read: its registration is refused
      if ((await communityOf(context, module)) === input.communityId) await pastOf(context, module, input.blockNumber);
    })
  );
};

/** `ModuleAddressUpdated`: the registry gave a role of a community to a contract. */
export const applyRegistration = async (context: any, event: any, input: Registration) => {
  if (input.newAddress.toLowerCase() === ZERO) return confirm(context, event, input, "kept");
  await readBlockTogether(context, event, input);
  const proof = await proveRegistration(context, { communityId: input.communityId, moduleKey: input.moduleKey, address: input.newAddress });
  if (proof === "refused") return ignore(context, input, "the contract is of another community");
  if (proof === "pending") {
    await applyModuleAddressUpdate(context, { ...input, newAddress: ZERO }); // the role of the community is replaced all the same
    await recordPending(context, { ...input, proof: "pending" });
    return;
  }
  await confirm(context, event, input, proof);
};

/** `GuardSet` of a TreasuryAdapter: the Safe of its community may be proven now. */
export const checkPendingOfCommunity = (context: any, event: any, communityId: number) =>
  context.later((saved: any) => checkPending(saved, event, [communityId]));
