import type { verifierEvents } from "../../ponder.schema";

type EventRow = typeof verifierEvents.$inferSelect;

/**
 * VerifierElection has no open/apply/vote/finalize lifecycle on chain: the elected set lands via
 * `setVerifierSet` (`VerifierSetUpdated`). This is the history of those results, newest first.
 */
export function buildSetUpdatesResponse(communityId: number, events: EventRow[]) {
  const updates = events
    .filter((e) => e.kind === "SET_UPDATED")
    .sort((a, b) => (a.blockNumber === b.blockNumber ? b.logIndex - a.logIndex : a.blockNumber > b.blockNumber ? -1 : 1));
  const items = updates.map((e, i) => {
    const previous = updates[i + 1];
    return {
      id: e.id,
      verifierCount: e.verifierCount,
      totalPower: e.totalPower,
      reasonCid: e.reasonCid,
      txHash: e.txHash,
      blockNumber: e.blockNumber,
      occurredAt: e.occurredAt,
      current: i === 0,
      countDelta: i === 0 && previous && e.verifierCount != null && previous.verifierCount != null ? Number(e.verifierCount - previous.verifierCount) : null,
    };
  });
  return { communityId, items };
}
