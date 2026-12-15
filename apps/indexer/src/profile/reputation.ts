import { toReputation, type Totals } from "../verifiers/reputation";
import { buildWalletSbtsResponse, type WalletSbtRows } from "./sbts";

export type WalletReputationRows = WalletSbtRows & {
  communities: { id: number; name: string }[];
  verifierReputation: (Totals & { communityId: number })[];
  roster: { communityId: number }[];
  verifierEvents: { communityId: number; occurredAt: Date }[];
};

/**
 * One wallet across communities (SHI-325). Verifier accuracy and reputation points are never blended;
 * `reputationPoints` stays null until the WORK points read model (SHI-279) exists.
 */
export function buildWalletReputationResponse(address: string, rows: WalletReputationRows) {
  const ids = [
    ...new Set([...rows.sbts, ...rows.credentials, ...rows.positions, ...rows.verifierReputation, ...rows.roster].map((r) => r.communityId)),
  ].sort((a, b) => a - b);

  const communities = ids.map((communityId) => {
    const here = <T extends { communityId: number }>(list: T[]) => list.filter((r) => r.communityId === communityId);
    const { counts, items } = buildWalletSbtsResponse(communityId, address, {
      sbts: here(rows.sbts),
      credentials: here(rows.credentials),
      positions: here(rows.positions),
      revoked: rows.revoked,
    });
    const scored = rows.verifierReputation.find((r) => r.communityId === communityId);
    const isVerifier = scored !== undefined || here(rows.roster).length > 0;
    const seen = [...items.map((i) => i.issuedAt), ...here(rows.verifierEvents).map((e) => e.occurredAt)];
    return {
      communityId,
      communityName: rows.communities.find((c) => c.id === communityId)?.name ?? null,
      counts,
      reputationPoints: null as number | null,
      verifier: isVerifier ? toReputation(scored) : null,
      firstSeenAt: seen.length ? new Date(Math.min(...seen.map((d) => d.getTime()))) : null,
    };
  });
  return { address, communities };
}
