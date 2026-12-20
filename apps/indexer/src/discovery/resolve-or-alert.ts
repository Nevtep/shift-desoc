import { contractModuleKeyAllowlists } from "./module-key-allowlists";
import { recordClaim } from "./mapping-windows";
import { resolveCommunityFromEmitter } from "./resolve-community-from-emitter";
import { isOfOtherModule } from "./shared-events";
import { writeUnmappedEmitterTelemetry } from "./unmapped-emitter-telemetry";
import { isClaim, openWindowsOfRole, windowsOfEmitter, type Window } from "./windows";

const toDate = (timestamp: bigint) => new Date(Number(timestamp) * 1000);

export const getEventMeta = (event: any) => ({
  emitterAddress: String(event?.log?.address ?? "").toLowerCase(),
  blockNumber: BigInt(event?.block?.number ?? 0n),
  logIndex: Number(event?.log?.logIndex ?? 0),
  txHash: String(event?.transaction?.hash ?? ""),
  timestamp: toDate(BigInt(event.block.timestamp)),
  eventName: String(event?.name ?? "unknown"),
});

/**
 * An event that names its community, from a contract without an open window. A module is set up before the registry
 * knows it, and a replaced one still finishes its work. Any contract can name any community, so it is believed only if
 * that community registered it once, or if nobody did and the community has no module in that role yet.
 */
const isCredibleClaim = async (db: any, registered: Window[], communityId: number, moduleKey: string) => {
  if (registered.length > 0) return registered.some((window) => Number(window.communityId) === communityId && window.moduleKey === moduleKey);
  return (await openWindowsOfRole(db, "open", communityId, moduleKey)).length === 0;
};

export const resolveOrAlert = async (
  context: any,
  event: any,
  contractName: keyof typeof contractModuleKeyAllowlists
) => {
  const meta = getEventMeta(event);
  const expectedModuleKeys = contractModuleKeyAllowlists[contractName];
  const named = Number(event?.args?.communityId);
  const claimedCommunityId = Number.isFinite(named) && named > 0 ? named : undefined;
  const resolved = await resolveCommunityFromEmitter({
    db: context.db,
    emitterAddress: meta.emitterAddress,
    blockNumber: meta.blockNumber,
    expectedModuleKeys,
    claimedCommunityId,
  });

  if (resolved) {
    return resolved;
  }

  const registered = (await windowsOfEmitter(context.db, meta.emitterAddress, meta.blockNumber)).filter((window) => !isClaim(window));
  if (isOfOtherModule(meta.eventName, registered, contractName)) return null;

  const moduleKey = expectedModuleKeys?.length === 1 ? String(expectedModuleKeys[0]) : undefined;
  if (claimedCommunityId && moduleKey && (await isCredibleClaim(context.db, registered, claimedCommunityId, moduleKey))) {
    const { emitterAddress: newAddress, blockNumber, logIndex, txHash, timestamp } = meta;
    await recordClaim(context, { communityId: claimedCommunityId, moduleKey, newAddress, blockNumber, logIndex, txHash, timestamp });
    return { communityId: claimedCommunityId, moduleKey };
  }

  await writeUnmappedEmitterTelemetry({
    db: context.db,
    chainId: context.network.chainId,
    emitterAddress: meta.emitterAddress,
    moduleKeyHint: expectedModuleKeys?.join(",") ?? undefined,
    eventName: meta.eventName,
    blockNumber: meta.blockNumber,
    txHash: meta.txHash,
    logIndex: meta.logIndex,
    timestamp: meta.timestamp,
  });

  return null;
};
