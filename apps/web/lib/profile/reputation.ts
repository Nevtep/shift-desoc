import { SBT_KIND_ORDER, type SbtKind } from "./sbts";
import { parseVerifierReputation, type VerifierReputationData } from "../verifiers/reputation";

/** One community row of `GET /wallets/:address/reputation` (SHI-325 S2). */
export type WalletReputationCommunity = {
  communityId: number;
  communityName: string | null;
  counts: Partial<Record<SbtKind, number>>;
  /** WORK reputation points (SHI-279 read model); null until that read model exists. */
  reputationPoints: number | null;
  verifier: VerifierReputationData | null;
  firstSeenAt: string | null;
};

export type WalletReputation = {
  address: string;
  communities: WalletReputationCommunity[];
};

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

export function isWalletAddress(value: string): boolean {
  return ADDRESS.test(value);
}

export function walletReputationPath(address: string): string {
  return `/wallets/${address.toLowerCase()}/reputation`;
}

export function publicProfilePath(address: string): string {
  return `/profile/${address.toLowerCase()}`;
}

/** `fallback` localizes the numbered name used when the projection has no community name. */
export function communityDisplayName(
  c: { communityId: number; communityName?: string | null },
  fallback: (communityId: number) => string = (id) => `Community #${id}`
): string {
  const name = c.communityName?.trim();
  return name ? name : fallback(c.communityId);
}

/** `YYYY-MM-DD` of an indexer timestamp; null when absent or unparsable (never throws). */
export function formatFirstSeen(value: string | null | undefined): string | null {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
}

const finite = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);

/**
 * Defensive read of the documented shape. Anything missing stays absent (null / empty), never zero.
 * Returns null when the body is not the expected envelope, so the page can say "unavailable".
 */
export function parseWalletReputation(raw: unknown): WalletReputation | null {
  if (!raw || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  if (typeof r.address !== "string" || !Array.isArray(r.communities)) return null;
  const communities: WalletReputationCommunity[] = [];
  for (const entry of r.communities) {
    if (!entry || typeof entry !== "object") continue;
    const e = entry as Record<string, unknown>;
    if (!finite(e.communityId)) continue;
    const counts: Partial<Record<SbtKind, number>> = {};
    const rawCounts = e.counts && typeof e.counts === "object" ? (e.counts as Record<string, unknown>) : {};
    for (const kind of SBT_KIND_ORDER) {
      const n = rawCounts[kind];
      if (finite(n)) counts[kind] = n;
    }
    communities.push({
      communityId: e.communityId,
      communityName: typeof e.communityName === "string" ? e.communityName : null,
      counts,
      reputationPoints: finite(e.reputationPoints) ? e.reputationPoints : null,
      verifier: parseVerifierReputation(e.verifier),
      firstSeenAt: typeof e.firstSeenAt === "string" ? e.firstSeenAt : null
    });
  }
  return { address: r.address.toLowerCase(), communities };
}
