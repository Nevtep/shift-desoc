import { formatShare } from "./roster";

/** Indexer `reputation` object (SHI-302 S7). `accuracyBps` is null while `votes = 0`. */
export type VerifierReputationData = {
  votes: number;
  matches: number;
  missed: number;
  accuracyBps: number | null;
};

const isCount = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** Null when the object is absent or malformed: the UI then says "unavailable", it never invents zeros. */
export function parseVerifierReputation(raw: unknown): VerifierReputationData | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (!isCount(r.votes) || !isCount(r.matches) || !isCount(r.missed)) return null;
  return {
    votes: r.votes,
    matches: r.matches,
    missed: r.missed,
    accuracyBps: isCount(r.accuracyBps) ? r.accuracyBps : null
  };
}

export function formatAccuracy(accuracyBps: number | null | undefined): string {
  return accuracyBps === null || accuracyBps === undefined ? "—" : formatShare(accuracyBps);
}
