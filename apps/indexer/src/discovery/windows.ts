import { and, asc, eq, isNull, like, lte } from "@ponder/core";

import { emitterMappingWindows } from "../../ponder.schema";
import { checkId } from "../store/ids";

export type Window = typeof emitterMappingWindows.$inferSelect;

// Every window starts with the registry saying "this contract has this role in this community" (`open:`), or with a
// contract that said it about itself before the registry did (`claim:`). Any contract can claim any community.
export const openWindowId = (chainId: number, txHash: string, logIndex: number) => `open:${chainId}:${txHash.toLowerCase()}:${logIndex}`;
export const claimWindowId = (chainId: number, txHash: string, logIndex: number) => openWindowId(chainId, txHash, logIndex).replace("open:", "claim:");
export const isClaim = (window: Pick<Window, "id">) => String(window.id).startsWith("claim:");

export const isOpenAt = (window: Pick<Window, "activeToBlock">, blockNumber: bigint) =>
  window.activeToBlock == null || BigInt(window.activeToBlock) >= blockNumber;

/** Every window of a contract up to a block, the first one first. Unit tests give them without a database. */
export const windowsOfEmitter = async (db: any, emitter: string, blockNumber: bigint): Promise<Window[]> => {
  if (typeof db.__getEmitterWindows === "function") {
    return [...(db.__getEmitterWindows(emitter) ?? [])].filter((window) => BigInt(window.activeFromBlock) <= blockNumber);
  }
  return db.sql
    .select()
    .from(emitterMappingWindows)
    .where(and(eq(emitterMappingWindows.emitterAddress, emitter.toLowerCase()), lte(emitterMappingWindows.activeFromBlock, blockNumber)))
    .orderBy(asc(emitterMappingWindows.activeFromBlock), asc(emitterMappingWindows.activeFromLogIndex));
};

/** The windows still open for a role in a community: from the registry, or claimed. */
export const openWindowsOfRole = async (db: any, kind: "open" | "claim", communityId: number, moduleKey: string): Promise<Window[]> => {
  if (typeof db.__getEmitterWindows === "function") return [];
  checkId("communityId", communityId);
  return db.sql
    .select()
    .from(emitterMappingWindows)
    .where(
      and(
        eq(emitterMappingWindows.communityId, communityId),
        eq(emitterMappingWindows.moduleKey, moduleKey),
        isNull(emitterMappingWindows.activeToBlock),
        like(emitterMappingWindows.id, `${kind}:%`)
      )
    );
};
