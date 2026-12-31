import type { Address } from "viem";

import type { ChainEngagement } from "./chain-state";

/** Where the random number of a jury is, as the indexer serves it in `juryRequest`. */
export type JuryRequest = {
  engagements: Address;
  /** The provider that was asked. The community may use another one by now. */
  randomness: Address;
  requestId: bigint;
  status: (typeof STATUSES)[number];
};

const STATUSES = ["WAITING_NUMBER", "NUMBER_RECEIVED", "ASSIGNED", "CLOSED_WITHOUT_JURY"] as const;
const isAddress = (value: unknown): value is Address => typeof value === "string" && /^0x[0-9a-fA-F]{40}$/.test(value);

export function parseJuryRequest(raw: unknown): JuryRequest | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const status = STATUSES.find((known) => known === r.status);
  if (!status || !isAddress(r.engagementsAddress) || !isAddress(r.randomness)) return null;
  if (typeof r.requestId !== "string" || !/^\d+$/.test(r.requestId)) return null;
  return { engagements: r.engagementsAddress, randomness: r.randomness, requestId: BigInt(r.requestId), status };
}

/** The request, if it was made in this contract: ids restart when a community replaces its Engagements. */
export function requestFrom(request: JuryRequest | null, engagements: string | undefined): JuryRequest | null {
  return request && engagements && request.engagements.toLowerCase() === engagements.toLowerCase() ? request : null;
}

/** The oracle answers within a few blocks, so most juries arrive in under two minutes. */
export const JURY_LATE_MS = 5 * 60 * 1000;

/** `numberReceived`: the number is in the contract but the jury could not be assigned, and anyone can finish it. */
export type JuryWaitState = "waiting" | "late" | "numberReceived";

/** For work or an appeal that has no jury on chain. The request is made in the transaction that creates it. */
export function juryWait(createdAt: Date, request: JuryRequest | null, nowMs: number): JuryWaitState {
  if (request?.status === "NUMBER_RECEIVED") return "numberReceived";
  if (request?.status === "ASSIGNED") return "waiting";
  return nowMs > createdAt.getTime() + JURY_LATE_MS ? "late" : "waiting";
}

export type EngagementJury =
  /** `ended`: the window is over, so anyone can close it, but until then the jury can still arrive. */
  | { phase: "waiting"; wait: JuryWaitState; ended: boolean }
  | { phase: "voting"; ended: boolean }
  | { phase: "closedWithoutJury" }
  | { phase: "done" };

/** Null while the chain has not been read: the indexer alone does not say whether there is a jury now. */
export function engagementJury(chain: ChainEngagement | null | undefined, request: JuryRequest | null, nowMs: number): EngagementJury | null {
  if (!chain) return null;
  const hasJury = chain.jurors.length > 0;
  if (chain.resolved) return chain.status === "REJECTED" && !hasJury ? { phase: "closedWithoutJury" } : { phase: "done" };
  const ended = nowMs > chain.verifyDeadline.getTime();
  return hasJury ? { phase: "voting", ended } : { phase: "waiting", wait: juryWait(chain.createdAt, request, nowMs), ended };
}

/** "3 d 4 h", "5 h 20 min", "59 min": the two largest units. The abbreviations are the same in Spanish and English. */
export function timeLeft(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "< 1 min";
  const parts: Array<[number, string]> = [
    [Math.floor(minutes / 1440), "d"],
    [Math.floor(minutes / 60) % 24, "h"],
    [minutes % 60, "min"],
  ];
  const first = parts.findIndex(([amount]) => amount > 0);
  return parts.slice(first, first + 2).filter(([amount]) => amount > 0).map(([amount, unit]) => `${amount} ${unit}`).join(" ");
}
