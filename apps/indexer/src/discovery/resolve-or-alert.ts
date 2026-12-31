import { contractModuleKeyAllowlists } from "./module-key-allowlists";
import { resolveCommunityFromEmitter } from "./resolve-community-from-emitter";
import { isOfOtherModule } from "./shared-events";
import { writeUnmappedEmitterTelemetry } from "./unmapped-emitter-telemetry";
import { windowsOfEmitter } from "./windows";

const toDate = (timestamp: bigint) => new Date(Number(timestamp) * 1000);

export const getEventMeta = (event: any) => ({
  emitterAddress: String(event?.log?.address ?? "").toLowerCase(),
  blockNumber: BigInt(event?.block?.number ?? 0n),
  logIndex: Number(event?.log?.logIndex ?? 0),
  txHash: String(event?.transaction?.hash ?? ""),
  timestamp: toDate(BigInt(event.block.timestamp)),
  eventName: String(event?.name ?? "unknown"),
});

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

  const registered = await windowsOfEmitter(context.db, meta.emitterAddress, meta.blockNumber);
  if (isOfOtherModule(meta.eventName, registered, contractName)) return null;

  // A module that its community replaced still finishes the work it started. A contract that no community registered
  // is believed about nothing: what it said before its registration is read again when it is registered (catch-up).
  const finishing = registered.find(
    (window) => Number(window.communityId) === claimedCommunityId && (!expectedModuleKeys?.length || expectedModuleKeys.includes(window.moduleKey))
  );
  if (finishing) return { communityId: Number(finishing.communityId), moduleKey: String(finishing.moduleKey) };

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
