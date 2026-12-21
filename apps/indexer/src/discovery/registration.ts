import { projectTreasurySafeRegistered } from "../economy/safe-treasury-handlers";
import { asSavedStep } from "../ponder";
import { creationBlock, deliverPastEvents, readPastEvents, type PastEvent } from "./catch-up";
import { applyModuleAddressUpdate, recordPending } from "./mapping-windows";
import { proveRegistration } from "./module-proof";
import { moduleKeys } from "./module-keys";
import { pendingWindowsOf, windowsOfEmitter } from "./windows";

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
};

type Point = { blockNumber: bigint; logIndex: number };

/**
 * The registration counts. A contract that starts to count for this role in this community has its window from the
 * block where it got its code, and what it said until `upTo` is given to the handlers once these rows are saved.
 */
const confirm = async (context: any, event: any, input: Registration, upTo: Point) => {
  const address = input.newAddress.toLowerCase();
  let startBlock: bigint | undefined;
  let past: PastEvent[] = [];
  if (address !== ZERO) {
    const windows = await windowsOfEmitter(context.db, address, upTo.blockNumber);
    const known = windows.some((window) => Number(window.communityId) === input.communityId && window.moduleKey === input.moduleKey);
    if (!known) {
      startBlock = await creationBlock(context, address, upTo.blockNumber);
      if (startBlock !== undefined) {
        past = await readPastEvents(context, { address, moduleKey: input.moduleKey, fromBlock: startBlock, toBlock: upTo.blockNumber, toLogIndex: upTo.logIndex });
      }
    }
    // The Safe is set up before its registration: its registration reads its state (SHI-247)
    if (input.moduleKey === moduleKeys.TREASURY_VAULT) await projectTreasurySafeRegistered(context, event, { communityId: input.communityId, safe: input.newAddress });
  }
  await applyModuleAddressUpdate(context, { ...input, startBlock });
  context.later(async (saved: any) => {
    await deliverPastEvents(saved, past);
    await checkPending(saved, event, input.communityId);
  });
};

/** Registrations of the community that waited for a proof: one of them may be proven now. */
const checkPending = async (context: any, event: any, communityId: number) => {
  for (const pending of await pendingWindowsOf(context.db, communityId)) {
    const [, , txHash, logIndex] = String(pending.id).split(":");
    await asSavedStep("CommunityRegistry:ModuleAddressUpdated", context, async (inner) => {
      const proof = await proveRegistration(inner, { communityId, moduleKey: pending.moduleKey, address: pending.emitterAddress });
      if (proof !== "confirmed") return;
      const now = { blockNumber: BigInt(event.block.number), logIndex: Number(event.log.logIndex) };
      const input = {
        communityId,
        moduleKey: pending.moduleKey,
        oldAddress: ZERO,
        newAddress: pending.emitterAddress,
        blockNumber: now.blockNumber,
        logIndex: Number(logIndex),
        txHash: String(txHash),
        timestamp: new Date(Number(event.block.timestamp) * 1000),
      };
      await confirm(inner, event, input, now);
    });
  }
};

/** `ModuleAddressUpdated`: the registry gave a role of a community to a contract. */
export const applyRegistration = async (context: any, event: any, input: Registration) => {
  if (input.newAddress.toLowerCase() !== ZERO) {
    const proof = await proveRegistration(context, { communityId: input.communityId, moduleKey: input.moduleKey, address: input.newAddress });
    if (proof === "refused") {
      console.warn("[indexer] registration ignored: the contract is of another community", {
        communityId: input.communityId,
        moduleKey: input.moduleKey,
        contract: input.newAddress,
        transaction: input.txHash,
      });
      return;
    }
    if (proof === "pending") {
      await applyModuleAddressUpdate(context, { ...input, newAddress: ZERO }); // the role of the community is replaced all the same
      await recordPending(context, input);
      return;
    }
  }
  await confirm(context, event, input, { blockNumber: input.blockNumber, logIndex: input.logIndex });
};
