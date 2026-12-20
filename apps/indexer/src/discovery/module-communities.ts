import type { ModuleKey } from "./module-keys";
import { windowsOfEmitter } from "./windows";

/**
 * Communities in which this address was ever registered under `moduleKey`, up to this block, active or replaced, the
 * first to register it first. Replacing a module closes its mapping window, but it still finishes the work it started.
 */
export const communitiesOfModule = async (db: any, emitter: string, blockNumber: bigint, moduleKey: ModuleKey): Promise<number[]> => {
  const windows = await windowsOfEmitter(db, emitter, blockNumber);
  return [...new Set(windows.filter((window) => window.moduleKey === moduleKey).map((window) => Number(window.communityId)))];
};
