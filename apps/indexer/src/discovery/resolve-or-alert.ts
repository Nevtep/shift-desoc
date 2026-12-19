import { contractModuleKeyAllowlists } from "./module-key-allowlists";
import { applyModuleAddressUpdate } from "./mapping-windows";
import { resolveCommunityFromEmitter } from "./resolve-community-from-emitter";
import { writeUnmappedEmitterTelemetry } from "./unmapped-emitter-telemetry";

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
  const resolved = await resolveCommunityFromEmitter({
    db: context.db,
    emitterAddress: meta.emitterAddress,
    blockNumber: meta.blockNumber,
    expectedModuleKeys,
  });

  if (resolved) {
    return resolved;
  }

  // Recovery path for events that emit communityId directly.
  // This seeds mapping windows on first-seen module emitters and avoids deterministic drops.
  const communityIdFromEvent = Number(event?.args?.communityId);
  if (
    Number.isFinite(communityIdFromEvent) &&
    communityIdFromEvent > 0 &&
    expectedModuleKeys &&
    expectedModuleKeys.length === 1
  ) {
    const moduleKey = String(expectedModuleKeys[0]);
    await applyModuleAddressUpdate(
      {
        db: context.db,
        network: context.network,
      },
      {
        communityId: communityIdFromEvent,
        moduleKey,
        oldAddress: "0x0000000000000000000000000000000000000000",
        newAddress: meta.emitterAddress,
        blockNumber: meta.blockNumber,
        logIndex: meta.logIndex,
        txHash: meta.txHash,
        timestamp: meta.timestamp,
      }
    );

    return {
      communityId: communityIdFromEvent,
      moduleKey,
    };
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
