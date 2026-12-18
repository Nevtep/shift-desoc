import { parseEventLogs, type Log } from "viem";

import engagementsAbi from "../../abis/Engagements.json";
import { formatResolveExpiredError } from "./resolve-expired";

/** `selectJurors` needs `block.number > jurySeedBlock(engagementId)`. */
export function blocksUntilSeed(seedBlock: bigint, currentBlock: bigint): number {
  const left = seedBlock - currentBlock + 1n;
  return left > 0n ? Number(left) : 0;
}

export type DrawReadiness = { state: "unknown" } | { state: "waiting"; blocksLeft: number } | { state: "ready" };

/** Never `ready` until both reads are available: an unread seed must not enable the write. */
export function evaluateDrawReadiness(params: {
  seedBlock: bigint | null | undefined;
  currentBlock: bigint | null | undefined;
}): DrawReadiness {
  const { seedBlock, currentBlock } = params;
  if (seedBlock === null || seedBlock === undefined || currentBlock === null || currentBlock === undefined) {
    return { state: "unknown" };
  }
  const blocksLeft = blocksUntilSeed(seedBlock, currentBlock);
  return blocksLeft > 0 ? { state: "waiting", blocksLeft } : { state: "ready" };
}

export type DrawReceiptOutcome = { kind: "drawn" } | { kind: "rearmed"; seedBlock: bigint } | { kind: "unknown" };

/**
 * `selectJurors` either emits JurorsAssigned (panel drawn) or, when the seed is older than the
 * blockhash window, only JurySeedCommitted (re-armed, no jurors yet).
 */
export function classifyDrawReceipt(logs: readonly unknown[], engagementId: number): DrawReceiptOutcome {
  let events: ReturnType<typeof parseEventLogs>;
  try {
    events = parseEventLogs({
      abi: engagementsAbi.abi,
      logs: logs as Log[],
      eventName: ["JurorsAssigned", "JurySeedCommitted"],
      strict: false
    });
  } catch {
    return { kind: "unknown" };
  }
  const id = BigInt(engagementId);
  let rearmed: DrawReceiptOutcome = { kind: "unknown" };
  for (const event of events as Array<{ eventName: string; args: { engagementId?: bigint; seedBlock?: bigint } }>) {
    if (event.args?.engagementId !== id) continue;
    if (event.eventName === "JurorsAssigned") return { kind: "drawn" };
    if (event.eventName === "JurySeedCommitted" && typeof event.args.seedBlock === "bigint") {
      rearmed = { kind: "rearmed", seedBlock: event.args.seedBlock };
    }
  }
  return rearmed;
}

export type DrawJuryError = {
  kind: "seed-not-reached" | "insufficient-jurors" | "already-drawn" | "not-pending" | "cancelled" | "other";
  message: string;
};

export function formatDrawJuryError(err: unknown): DrawJuryError {
  const raw = formatResolveExpiredError(err);
  const hay = `${raw} ${err instanceof Error ? err.message : ""}`;
  if (/cancelled in the wallet/i.test(raw)) return { kind: "cancelled", message: raw };
  if (/seed.?block.?not.?reached/i.test(hay)) {
    return { kind: "seed-not-reached", message: "The seed block has not been reached yet. Try again in a few blocks." };
  }
  if (/insufficient.?(jurors|verifiers)/i.test(hay)) {
    return { kind: "insufficient-jurors", message: "Not enough eligible verifiers: add verifiers first." };
  }
  if (/jurors.?already.?assigned/i.test(hay)) {
    return { kind: "already-drawn", message: "The jury has already been drawn for this engagement." };
  }
  if (/no longer pending|engagement.?not.?pending/i.test(hay)) {
    return { kind: "not-pending", message: "This engagement is no longer pending." };
  }
  return { kind: "other", message: raw };
}
