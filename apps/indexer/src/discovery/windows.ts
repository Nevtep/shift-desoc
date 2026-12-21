import { and, asc, eq, isNull, like, lte } from "@ponder/core";

import { emitterMappingWindows } from "../../ponder.schema";
import { checkId } from "../store/ids";

export type Window = typeof emitterMappingWindows.$inferSelect;

// A window starts when the registry says "this contract has this role in this community" and the contract proves it
// (`open:`, src/discovery/module-proof.ts). A registration that nothing proves yet waits as `pending:` and resolves nothing.
export const openWindowId = (chainId: number, txHash: string, logIndex: number) => `open:${chainId}:${txHash.toLowerCase()}:${logIndex}`;
export const pendingWindowId = (chainId: number, txHash: string, logIndex: number) => openWindowId(chainId, txHash, logIndex).replace("open:", "pending:");
const isOpenWindow = (window: Partial<Pick<Window, "id">>) => window.id == null || String(window.id).startsWith("open:");

export const isOpenAt = (window: Pick<Window, "activeToBlock">, blockNumber: bigint) =>
  window.activeToBlock == null || BigInt(window.activeToBlock) >= blockNumber;

/** The first registration first; two that start at the same point (a catch-up starts at the code block) by their id. */
const inOrder = (a: Window, b: Window) =>
  BigInt(a.activeFromBlock) === BigInt(b.activeFromBlock)
    ? a.activeFromLogIndex === b.activeFromLogIndex
      ? String(a.id).localeCompare(String(b.id))
      : Number(a.activeFromLogIndex) - Number(b.activeFromLogIndex)
    : BigInt(a.activeFromBlock) < BigInt(b.activeFromBlock)
      ? -1
      : 1;

/** Every registration of a contract that counts, up to a block, the first one first. Unit tests give them without a database. */
export const windowsOfEmitter = async (db: any, emitter: string, blockNumber: bigint): Promise<Window[]> => {
  if (typeof db.__getEmitterWindows === "function") {
    return [...(db.__getEmitterWindows(emitter) ?? [])].filter((window) => isOpenWindow(window) && BigInt(window.activeFromBlock) <= blockNumber).sort(inOrder);
  }
  return db.sql
    .select()
    .from(emitterMappingWindows)
    .where(
      and(
        eq(emitterMappingWindows.emitterAddress, emitter.toLowerCase()),
        lte(emitterMappingWindows.activeFromBlock, blockNumber),
        like(emitterMappingWindows.id, "open:%")
      )
    )
    .orderBy(asc(emitterMappingWindows.activeFromBlock), asc(emitterMappingWindows.activeFromLogIndex), asc(emitterMappingWindows.id));
};

/** Whether any registration of the contract ever counted, in any community: then its past logs were indexed already. */
export const everCounted = async (db: any, emitter: string): Promise<boolean> => {
  const rows = await db.sql
    .select({ id: emitterMappingWindows.id })
    .from(emitterMappingWindows)
    .where(and(eq(emitterMappingWindows.emitterAddress, emitter.toLowerCase()), like(emitterMappingWindows.id, "open:%")))
    .limit(1);
  return rows.length > 0;
};

/** The communities whose registration of the contract waits for a proof, the first one first. */
export const pendingCommunitiesOf = async (db: any, emitter: string): Promise<number[]> => {
  const rows: Window[] = await db.sql
    .select()
    .from(emitterMappingWindows)
    .where(and(eq(emitterMappingWindows.emitterAddress, emitter.toLowerCase()), isNull(emitterMappingWindows.activeToBlock), like(emitterMappingWindows.id, "pending:%")))
    .orderBy(asc(emitterMappingWindows.activeFromBlock), asc(emitterMappingWindows.activeFromLogIndex), asc(emitterMappingWindows.id));
  return [...new Set(rows.map((window) => Number(window.communityId)))];
};

/** The registrations of a community that wait for a proof, the first one first. */
export const pendingWindowsOf = async (db: any, communityId: number): Promise<Window[]> => {
  if (typeof db.__getEmitterWindows === "function") return [];
  checkId("communityId", communityId);
  return db.sql
    .select()
    .from(emitterMappingWindows)
    .where(and(eq(emitterMappingWindows.communityId, communityId), isNull(emitterMappingWindows.activeToBlock), like(emitterMappingWindows.id, "pending:%")))
    .orderBy(asc(emitterMappingWindows.activeFromBlock), asc(emitterMappingWindows.activeFromLogIndex), asc(emitterMappingWindows.id));
};
