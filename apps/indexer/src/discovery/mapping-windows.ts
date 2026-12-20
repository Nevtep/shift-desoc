import { emitterMappingActive, emitterMappingWindows } from "../../ponder.schema";
import { claimWindowId, openWindowId, openWindowsOfRole, windowsOfEmitter } from "./windows";

const ZERO_ADDRESS = "0x0000000000000000000000000000000000000000";

type DbContext = {
  db: any;
  network: { chainId: number };
};

type WindowInput = {
  communityId: number;
  moduleKey: string;
  newAddress: string;
  blockNumber: bigint;
  logIndex: number;
  txHash: string;
  timestamp: Date;
};

const newWindow = (id: string, chainId: number, input: WindowInput) => ({
  id,
  chainId,
  emitterAddress: input.newAddress.toLowerCase(),
  communityId: input.communityId,
  moduleKey: input.moduleKey,
  activeFromBlock: input.blockNumber,
  activeFromLogIndex: input.logIndex,
  activeToBlock: null,
  activeToLogIndex: null,
  discoveredAt: input.timestamp,
  closedAt: null,
});

/** The registry gave a role of a community to a contract. Changes only windows of that role in that community. */
export const applyModuleAddressUpdate = async ({ db, network: { chainId } }: DbContext, input: WindowInput & { oldAddress: string }) => {
  const { communityId, moduleKey } = input;
  const oldAddress = input.oldAddress.toLowerCase();
  const newAddress = input.newAddress.toLowerCase();

  const ofOldAddress = oldAddress === ZERO_ADDRESS ? [] : await windowsOfEmitter(db, oldAddress, input.blockNumber);
  const ownWindow = openWindowId(chainId, input.txHash, input.logIndex); // open already when the event is indexed again
  const replaced = ofOldAddress.filter(
    (window) => window.id !== ownWindow && window.activeToBlock == null && window.communityId === communityId && window.moduleKey === moduleKey
  );
  const claims = await openWindowsOfRole(db, "claim", communityId, moduleKey); // the registry has answered
  for (const id of new Set([...replaced, ...claims].map((window) => window.id))) {
    await db.update(emitterMappingWindows, { id }).set({
      activeToBlock: input.blockNumber,
      activeToLogIndex: Math.max(input.logIndex - 1, 0),
      closedAt: input.timestamp,
    });
  }
  if (oldAddress !== ZERO_ADDRESS) {
    // Even with no window to close: indexing the events again makes the old contract active, but its window stays closed
    const active = await db.find(emitterMappingActive, { emitterAddress: oldAddress });
    if (active?.communityId === communityId && active.moduleKey === moduleKey) await db.delete(emitterMappingActive, { emitterAddress: oldAddress });
  }
  if (newAddress === ZERO_ADDRESS) return;

  await db.insert(emitterMappingWindows).values(newWindow(ownWindow, chainId, input)).onConflictDoNothing();

  // One row for each contract: it stays with the first community that registered it
  const active = await db.find(emitterMappingActive, { emitterAddress: newAddress });
  if (active && active.communityId !== communityId) return;
  const values = {
    chainId,
    communityId,
    moduleKey,
    activeFromBlock: input.blockNumber,
    activeFromLogIndex: input.logIndex,
    updatedAt: input.timestamp,
  };
  await db.insert(emitterMappingActive).values({ emitterAddress: newAddress, ...values }).onConflictDoUpdate(values);
};

/** A contract spoke for a community before the registry named it. Its next events may not say the community. */
export const recordClaim = ({ db, network: { chainId } }: DbContext, input: WindowInput) =>
  db.insert(emitterMappingWindows).values(newWindow(claimWindowId(chainId, input.txHash, input.logIndex), chainId, input)).onConflictDoNothing();
