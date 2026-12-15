import { hexToString, type Hex } from "viem";

import type { credentials, engagementSbts, positions, positionTypes } from "../../ponder.schema";

const KINDS = ["WORK", "CREDENTIAL", "POSITION", "ROLE", "INVESTMENT"] as const;
export type SbtKind = (typeof KINDS)[number];

export type WalletSbt = {
  communityId: number;
  /** Points only where the indexer knows them (position types); null for WORK/CREDENTIAL/INVESTMENT. */
  points: number | null;
  kind: SbtKind;
  tokenId: string;
  status: "active" | "revoked" | "closed";
  label: string | null;
  outcome: string | null;
  detail: string | null;
  linkedTokenId: string | null;
  issuedAt: Date;
  endedAt: Date | null;
  txHash: string | null;
};

type SbtRow = typeof engagementSbts.$inferSelect;
type CredentialRow = typeof credentials.$inferSelect;
type PositionRow = typeof positions.$inferSelect;
type PositionTypeRow = typeof positionTypes.$inferSelect;

export type WalletSbtRows = {
  sbts: SbtRow[];
  credentials: CredentialRow[];
  positions: PositionRow[];
  positionTypes?: PositionTypeRow[];
  /** `EngagementRevocationEffects` of this wallet: the named SBT no longer counts. */
  revoked?: { communityId: number; tokenId: bigint | null; at: Date }[];
};

/** bytes32 text ids ("community-member"); anything that is not printable text stays null. */
function textLabel(id: string | null): string | null {
  if (!id) return null;
  try {
    const text = hexToString(id as Hex).replace(/\0+$/g, "");
    return /^[\x20-\x7e]+$/.test(text) ? text : null;
  } catch {
    return null;
  }
}

/**
 * One typed list per wallet. The SBT table (every ValuableActionSBT kind) is the base; credential and
 * position projections overlay status, outcome and labels, and fill in rows whose SBT mint was not indexed.
 */
export function buildWalletSbtsResponse(
  communityId: number,
  address: string,
  rows: WalletSbtRows
) {
  const pointsByRole = new Map((rows.positionTypes ?? []).map((p) => [p.roleTypeId.toLowerCase(), p.points]));
  const pointsFor = (roleTypeId: string | null) => (roleTypeId ? (pointsByRole.get(roleTypeId.toLowerCase()) ?? null) : null);
  const items = new Map<string, WalletSbt>();
  const key = (kind: SbtKind, tokenId: string) => `${kind}:${tokenId}`;
  const upsert = (item: WalletSbt) => {
    const k = key(item.kind, item.tokenId);
    const existing = items.get(k);
    items.set(k, existing ? { ...existing, ...item, issuedAt: existing.issuedAt, txHash: existing.txHash ?? item.txHash } : item);
  };
  const base = (kind: SbtKind, tokenId: string, issuedAt: Date, txHash: string | null): WalletSbt => ({
    communityId, points: null, kind, tokenId, status: "active", label: null, outcome: null, detail: null, linkedTokenId: null, issuedAt, endedAt: null, txHash,
  });

  for (const row of rows.sbts) {
    const kind = (KINDS as readonly string[]).includes(row.kind) ? (row.kind as SbtKind) : null;
    if (!kind) continue;
    const revocation = rows.revoked?.find((r) => r.communityId === row.communityId && r.tokenId === BigInt(row.tokenId));
    items.set(key(kind, String(row.tokenId)), {
      ...base(kind, String(row.tokenId), row.issuedAt, row.txHash),
      ...(revocation ? { status: "revoked" as const, endedAt: revocation.at } : {}),
    });
  }
  for (const row of rows.credentials) {
    upsert({
      ...base("CREDENTIAL", String(row.tokenId), row.issuedAt, row.issuedTxHash),
      status: row.status === "revoked" ? "revoked" : "active",
      label: textLabel(row.courseId),
      detail: row.revocationReason,
      endedAt: row.revokedAt,
    });
  }
  for (const row of rows.positions) {
    const closed = row.status === "closed";
    upsert({
      ...base("POSITION", String(row.positionTokenId), row.assignedAt, row.assignedTxHash),
      status: closed ? "closed" : "active",
      label: textLabel(row.roleTypeId),
      points: pointsFor(row.roleTypeId),
      outcome: row.outcome,
      endedAt: closed ? row.closedAt : null,
    });
    if (row.roleTokenId != null) {
      upsert({
        ...base("ROLE", String(row.roleTokenId), row.closedAt ?? row.assignedAt, row.closedTxHash),
        label: textLabel(row.roleTypeId),
        points: pointsFor(row.roleTypeId),
        linkedTokenId: String(row.positionTokenId),
      });
    }
  }

  const list = [...items.values()].sort((a, b) => b.issuedAt.getTime() - a.issuedAt.getTime());
  const counts = Object.fromEntries(KINDS.map((k) => [k, list.filter((i) => i.kind === k && i.status === "active").length])) as Record<SbtKind, number>;
  const totalPoints = list.filter((i) => i.status === "active").reduce((sum, i) => sum + (i.points ?? 0), 0);
  return { communityId, address, counts, totalPoints, items: list };
}

/** All of a wallet's SBTs across communities: one summary per community plus the flat typed list. */
export function buildWalletProfileResponse(address: string, rows: WalletSbtRows) {
  const ids = [...new Set([...rows.sbts.map((r) => r.communityId), ...rows.credentials.map((r) => r.communityId), ...rows.positions.map((r) => r.communityId)])].sort((a, b) => a - b);
  const perCommunity = ids.map((id) =>
    buildWalletSbtsResponse(id, address, {
      sbts: rows.sbts.filter((r) => r.communityId === id),
      credentials: rows.credentials.filter((r) => r.communityId === id),
      positions: rows.positions.filter((r) => r.communityId === id),
      positionTypes: (rows.positionTypes ?? []).filter((r) => r.communityId === id),
      revoked: rows.revoked,
    })
  );
  return {
    address,
    communities: perCommunity.map(({ communityId, counts, totalPoints }) => ({ communityId, counts, totalPoints })),
    items: perCommunity.flatMap((c) => c.items),
  };
}
