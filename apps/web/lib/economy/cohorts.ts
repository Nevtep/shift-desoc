import { formatUnits, keccak256, stringToHex } from "viem";

export type CohortDto = {
  id: string;
  communityId: number;
  cohortId: number;
  targetRoiBps: number;
  priorityWeight: number;
  termsHash: string;
  active: boolean;
  completed: boolean;
  investedTotal: string;
  recoveredTotal: string;
  roiProgressBps: number;
  updatedAt: string;
  /** Caps, only when the indexer reports them (staged-release sizing). */
  maxInvestors?: number | null;
  minInvestment?: string | null;
  maxTotalRaise?: string | null;
  startAt?: number | null;
};

/** `weightExact` is the exact decimal string; `weight` loses precision past 2^53. */
export type CohortInvestorDto = { investor: string; weight: number; weightExact?: string; tokens: number };

export type CohortStatus = "active" | "inactive" | "completed";

export function cohortStatus(c: { active: boolean; completed: boolean }): CohortStatus {
  if (c.completed) return "completed";
  return c.active ? "active" : "inactive";
}

/** Recovery target (basis points of the invested amount) as a percentage. */
export function formatRecoveryTarget(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** Indexed `investedTotal`/`recoveredTotal` are base-unit strings; shows them in token units once decimals are known. */
export function formatCohortAmount(raw: string, decimals: number | null): string {
  if (decimals === null || !/^\d+$/.test(raw)) return raw;
  return formatUnits(BigInt(raw), decimals);
}

export type CohortCap = { key: "maxInvestors" | "minInvestment" | "maxTotalRaise" | "startAt"; value: string };

export function cohortCaps(c: Pick<CohortDto, "maxInvestors" | "minInvestment" | "maxTotalRaise" | "startAt">, decimals: number | null): CohortCap[] {
  const out: CohortCap[] = [];
  if (c.maxInvestors) out.push({ key: "maxInvestors", value: String(c.maxInvestors) });
  if (c.minInvestment) out.push({ key: "minInvestment", value: decimals === null ? c.minInvestment : formatUnits(BigInt(c.minInvestment), decimals) });
  if (c.maxTotalRaise) out.push({ key: "maxTotalRaise", value: decimals === null ? c.maxTotalRaise : formatUnits(BigInt(c.maxTotalRaise), decimals) });
  if (c.startAt) out.push({ key: "startAt", value: new Date(c.startAt * 1000).toISOString().slice(0, 10) });
  return out;
}

/** A bytes32 stays as-is; any other non-empty text is keccak256-hashed (the contract stores only the hash). */
export function toTermsHash(raw: string): `0x${string}` {
  const value = raw.trim();
  if (!value) throw new Error("Cohort terms are required");
  if (/^0x[0-9a-fA-F]{64}$/.test(value)) return value as `0x${string}`;
  return keccak256(stringToHex(value));
}
