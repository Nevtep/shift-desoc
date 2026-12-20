import { and, asc, eq, lte } from "@ponder/core";

import { emitterMappingWindows } from "../../ponder.schema";
import type { ModuleKey } from "./module-keys";

/**
 * Communities in which this address was ever registered under `moduleKey`, up to this block, active or replaced, the
 * first to register it first. Replacing a module closes its mapping window, but it still finishes the work it started.
 */
export const communitiesOfModule = async (db: any, emitter: string, blockNumber: bigint, moduleKey: ModuleKey): Promise<number[]> => {
  const rows: any[] =
    typeof db.__getEmitterWindows === "function"
      ? (db.__getEmitterWindows(emitter) ?? []).filter((w: any) => BigInt(w.activeFromBlock) <= blockNumber)
      : await db.sql
          .select()
          .from(emitterMappingWindows)
          .where(and(eq(emitterMappingWindows.emitterAddress, emitter), lte(emitterMappingWindows.activeFromBlock, blockNumber)))
          .orderBy(asc(emitterMappingWindows.activeFromBlock), asc(emitterMappingWindows.activeFromLogIndex));
  return [...new Set(rows.filter((w) => w.moduleKey === moduleKey).map((w) => Number(w.communityId)))];
};
