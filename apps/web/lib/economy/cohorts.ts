import { keccak256, stringToHex } from "viem";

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
};

export type CohortInvestorDto = { investor: string; weight: number; tokens: number };

export type CohortStatus = "active" | "inactive" | "completed";

export function cohortStatus(c: { active: boolean; completed: boolean }): CohortStatus {
  if (c.completed) return "completed";
  return c.active ? "active" : "inactive";
}

export function formatRoiBps(bps: number): string {
  return `${Number((bps / 100).toFixed(2))}%`;
}

/** A bytes32 stays as-is; any other non-empty text is keccak256-hashed (the contract stores only the hash). */
export function toTermsHash(raw: string): `0x${string}` {
  const value = raw.trim();
  if (!value) throw new Error("Cohort terms are required");
  if (/^0x[0-9a-fA-F]{64}$/.test(value)) return value as `0x${string}`;
  return keccak256(stringToHex(value));
}
