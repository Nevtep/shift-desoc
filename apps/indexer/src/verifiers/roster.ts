import { deriveVerifierStatus, type VerifierStatus } from "./projection";

export type VerifierRow = {
  verifier: string;
  power: bigint;
  isBanned: boolean;
  banReasonCid: string | null;
  lastEventName: string;
  lastEventTxHash: string;
  lastEventBlock: bigint;
  updatedAt: Date;
};

export type RosterItem = {
  verifier: string;
  power: string;
  shareBps: number;
  status: VerifierStatus;
  banReasonCid: string | null;
  lastEventName: string;
  lastEventTxHash: string;
  lastEventBlock: string;
  updatedAt: string;
};

export type RosterResponse = {
  communityId: number;
  summary: { verifiers: number; eligibleVerifiers: number; bannedVerifiers: number; totalPower: string };
  items: RosterItem[];
};

/**
 * Roster view model. Rows are sorted ACTIVE (by power), BANNED, then NOT_ELIGIBLE (held power before).
 * `verifiers` counts active plus banned rows; `totalPower` and shares only count active verifiers.
 */
export function buildRosterResponse(communityId: number, rows: VerifierRow[]): RosterResponse {
  const withStatus = rows.map((r) => ({ r, status: deriveVerifierStatus(r) }));
  const eligible = withStatus.filter((x) => x.status === "ACTIVE");
  const totalPower = eligible.reduce((sum, x) => sum + x.r.power, 0n);
  const banned = withStatus.filter((x) => x.status === "BANNED").length;

  const rank = { ACTIVE: 0, BANNED: 1, NOT_ELIGIBLE: 2 } as const;
  const items = withStatus
    .sort((a, b) => rank[a.status] - rank[b.status] || (a.r.power === b.r.power ? 0 : a.r.power > b.r.power ? -1 : 1))
    .map(({ r, status }) => ({
      verifier: r.verifier,
      power: r.power.toString(),
      shareBps: status === "ACTIVE" && totalPower > 0n ? Number((r.power * 10_000n) / totalPower) : 0,
      status,
      banReasonCid: r.banReasonCid,
      lastEventName: r.lastEventName,
      lastEventTxHash: r.lastEventTxHash,
      lastEventBlock: r.lastEventBlock.toString(),
      updatedAt: r.updatedAt.toISOString(),
    }));

  return {
    communityId,
    summary: {
      verifiers: eligible.length + banned,
      eligibleVerifiers: eligible.length,
      bannedVerifiers: banned,
      totalPower: totalPower.toString(),
    },
    items,
  };
}
