export const SBT_KIND_ORDER = ["WORK", "ROLE", "CREDENTIAL", "POSITION", "INVESTMENT"] as const;
export type SbtKind = (typeof SBT_KIND_ORDER)[number];

export type WalletSbtDto = {
  communityId?: number;
  points?: number | null;
  kind: SbtKind;
  tokenId: string;
  status: "active" | "revoked" | "closed";
  label: string | null;
  outcome: string | null;
  detail: string | null;
  linkedTokenId: string | null;
  issuedAt: string;
  endedAt: string | null;
  txHash: string | null;
};

export type WalletSbtsDto = {
  communityId: number;
  address: string;
  counts: Record<SbtKind, number>;
  items: WalletSbtDto[];
};

const day = (iso: string) => new Date(iso).toISOString().slice(0, 10);

/** "Active", or "Revoked 2026-01-06 — reason" / "Closed 2026-01-07 — SUCCESS" so ended tokens are never mistaken for live ones. */
export function describeSbtStatus(sbt: WalletSbtDto): string {
  if (sbt.status === "active") return "Active";
  const head = sbt.status === "revoked" ? "Revoked" : "Closed";
  const when = sbt.endedAt ? ` ${day(sbt.endedAt)}` : "";
  const why = sbt.status === "revoked" ? sbt.detail : sbt.outcome;
  return `${head}${when}${why ? ` — ${why}` : ""}`;
}

export function groupSbtsByKind(items: WalletSbtDto[]): Array<{ kind: SbtKind; items: WalletSbtDto[] }> {
  return SBT_KIND_ORDER.map((kind) => ({ kind, items: items.filter((i) => i.kind === kind) })).filter((g) => g.items.length > 0);
}

export type WalletProfileDto = {
  address: string;
  communities: Array<{ communityId: number; counts: Record<SbtKind, number>; totalPoints: number }>;
  items: WalletSbtDto[];
};
