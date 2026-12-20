import { parseEventLogs, type Log } from "viem";

import engagementsAbi from "../../abis/Engagements.json";
import { evaluateDrawReadiness, formatDrawJuryError, type DrawReadiness } from "./draw-jury";
import { normalizeEngagementStatus } from "./engagement-status";
import type { ChainAppeal } from "./chain-state";

export type { ChainAppeal } from "./chain-state";

export type AppealDecision = "APPROVE" | "REJECT" | "NO_VOTE";

export type AppealJurorRow = {
  juror: string;
  /** null = no vote recorded (or unknown when the indexer could not be read). */
  decision: AppealDecision | null;
  decidedAt: string | null;
};

/** Indexer response of `GET /communities/:communityId/appeals/:appealId` (SHI-309 S5). */
export type AppealDetail = {
  appealId: number;
  status: string | null;
  panelDrawnAt: string | null;
  approvalsCount: number | null;
  rejectionsCount: number | null;
  jurors: AppealJurorRow[];
};

export function appealDetailPath(communityId: number, appealId: number): string {
  return `/communities/${communityId}/appeals/${appealId}`;
}

const DECISIONS: readonly string[] = ["APPROVE", "REJECT", "NO_VOTE"];

/** Reads the documented shape defensively; absent fields stay null, never zero. */
export function parseAppealDetail(raw: unknown): AppealDetail | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const list = Array.isArray(r.jurors) ? r.jurors : Array.isArray(r.appealJurors) ? r.appealJurors : [];
  const jurors: AppealJurorRow[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    if (typeof e.juror !== "string") continue;
    const decision = typeof e.decision === "string" && DECISIONS.includes(e.decision.toUpperCase()) ? (e.decision.toUpperCase() as AppealDecision) : null;
    jurors.push({
      juror: e.juror.toLowerCase(),
      decision,
      decidedAt: typeof e.decidedAt === "string" ? e.decidedAt : null
    });
  }
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : null);
  return {
    appealId: Number(r.appealId),
    status: typeof r.status === "string" ? r.status : null,
    panelDrawnAt: typeof r.panelDrawnAt === "string" ? r.panelDrawnAt : null,
    approvalsCount: num(r.approvalsCount),
    rejectionsCount: num(r.rejectionsCount),
    jurors
  };
}

/** Chain jurors are authoritative for who sits on the panel; the indexer only adds the recorded decisions. */
export function mergeAppealPanel(chainJurors: string[] | null | undefined, indexed: AppealJurorRow[]): AppealJurorRow[] {
  if (!chainJurors || chainJurors.length === 0) return indexed;
  const byJuror = new Map(indexed.map((row) => [row.juror.toLowerCase(), row]));
  return chainJurors.map((juror) => {
    const key = juror.toLowerCase();
    const hit = byJuror.get(key);
    return { juror: key, decision: hit?.decision ?? null, decidedAt: hit?.decidedAt ?? null };
  });
}

export type AppealPhase =
  | { phase: "loading" }
  | { phase: "needs-draw"; readiness: DrawReadiness }
  | { phase: "voting" }
  | { phase: "expired" }
  | { phase: "resolved"; outcome: "APPROVED" | "REJECTED" | null };

/**
 * Decides which action an appeal shows. The deadline only ever comes from the chain read
 * (it is draw time + verify window and is not projected by the indexer).
 */
export function evaluateAppealPhase(params: {
  indexedStatus: string | null | undefined;
  chain: ChainAppeal | null | undefined;
  nowMs: number;
  currentBlock: bigint | null | undefined;
}): AppealPhase {
  const { indexedStatus, chain, nowMs, currentBlock } = params;
  const indexed = normalizeEngagementStatus(indexedStatus);
  if (chain?.resolved) {
    return { phase: "resolved", outcome: chain.status === "APPROVED" || chain.status === "REJECTED" ? chain.status : null };
  }
  if (indexed === "APPROVED" || indexed === "REJECTED") return { phase: "resolved", outcome: indexed };
  if (!chain) return { phase: "loading" };
  if (chain.jurors.length === 0) {
    return { phase: "needs-draw", readiness: evaluateDrawReadiness({ seedBlock: chain.seedBlock, currentBlock }) };
  }
  const deadline = chain.deadline.getTime();
  return deadline > 0 && nowMs > deadline ? { phase: "expired" } : { phase: "voting" };
}

/** `Engagements.APPEAL_WINDOW`: an appeal whose panel was never drawn can be closed once it has passed. */
export const APPEAL_WINDOW_MS = 7 * 24 * 60 * 60 * 1000;

/** The contract needs `block.timestamp > createdAt + APPEAL_WINDOW`, so `from` is the first second it accepts. */
export function closeWithoutPanelState(createdAt: Date, nowMs: number): { closable: boolean; from: Date } {
  const from = new Date(createdAt.getTime() + APPEAL_WINDOW_MS + 1000);
  return { closable: nowMs >= from.getTime(), from };
}

export type AppealActionErrorKind =
  | "not-assigned"
  | "already-voted"
  | "deadline-not-reached"
  | "deadline-passed"
  | "not-drawn"
  | "already-resolved"
  | "invalid-appeal"
  | "seed-not-reached"
  | "insufficient-jurors"
  | "already-drawn"
  | "cancelled"
  | "other";

const APPEAL_ACTION_REVERTS: Array<[RegExp, AppealActionErrorKind]> = [
  [/not.?authorized/i, "not-assigned"],
  [/juror.?already.?voted/i, "already-voted"],
  [/appeal.?deadline.?not.?reached/i, "deadline-not-reached"],
  [/appeal.?deadline.?passed/i, "deadline-passed"],
  [/appeal.?panel.?not.?drawn/i, "not-drawn"],
  [/appeal.?already.?resolved/i, "already-resolved"],
  [/invalid.?appeal.?id|appeal.?not.?found/i, "invalid-appeal"]
];

/** Maps a revert to a stable kind (the UI localizes it); `message` is the readable English fallback. */
export function classifyAppealActionError(err: unknown): { kind: AppealActionErrorKind; message: string } {
  const shaped = formatDrawJuryError(err);
  const short = (err as { shortMessage?: unknown } | null)?.shortMessage;
  const hay = `${typeof short === "string" ? short : ""} ${err instanceof Error ? err.message : String(err)}`;
  for (const [pattern, kind] of APPEAL_ACTION_REVERTS) {
    if (pattern.test(hay)) return { kind, message: shaped.message };
  }
  if (shaped.kind === "other") return { kind: "other", message: shaped.message };
  return { kind: shaped.kind === "not-pending" ? "other" : shaped.kind, message: shaped.message };
}

/**
 * `selectAppealJurors` emits AppealJurorsAssigned when it draws; when the seed is older than the
 * blockhash window it re-arms silently (no event). So "no event for this appeal" means re-armed.
 */
export function didDrawAppealPanel(logs: readonly unknown[], appealId: number): boolean {
  try {
    const events = parseEventLogs({
      abi: engagementsAbi.abi,
      logs: logs as Log[],
      eventName: "AppealJurorsAssigned",
      strict: false
    }) as unknown as Array<{ args: { appealId?: bigint } }>;
    return events.some((e) => e.args?.appealId === BigInt(appealId));
  } catch {
    return false;
  }
}
