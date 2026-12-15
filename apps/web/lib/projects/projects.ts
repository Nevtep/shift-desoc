import { parseUnits, zeroAddress } from "viem";

export type ProjectStatus = "draft" | "active" | "completed" | "cancelled";

export type ProjectDto = {
  id: string;
  projectId: string;
  creator: string;
  cid: string;
  token1155: string;
  createdAt: string;
  /** `ProjectDetailsSet` / `ProjectStatusChanged`; null until the indexer has projected them. */
  status?: string | null;
  /** Base units of the community payment token; "0" means unspecified. */
  goal?: string | null;
  /** "0" means no cohort. */
  cohortId?: string | null;
  /** JSON array of strings. */
  links?: string | null;
};

export type ProjectsResponse = { communityId: number; summary: { total: number; creators: number }; projects: ProjectDto[] };

/** ProjectFactory.ProjectStatus order: the index is the on-chain enum value. */
export const PROJECT_STATUSES: readonly ProjectStatus[] = ["draft", "active", "completed", "cancelled"];

const TRANSITIONS: Record<ProjectStatus, ProjectStatus[]> = {
  draft: ["active", "cancelled"],
  active: ["completed", "cancelled"],
  completed: [],
  cancelled: [],
};

/** Transitions `setProjectStatus` accepts; none for a closed or unknown status. */
export function nextStatuses(status: string | null | undefined): ProjectStatus[] {
  return TRANSITIONS[status as ProjectStatus] ?? [];
}

export const MAX_LINKS = 8;
export const MAX_LINK_BYTES = 256;

export type ProjectForm = { cid: string; token1155: string; cohortId: string; goal: string; links: string; active: boolean };

export type ProjectInputError = "missing-cid" | "invalid-token" | "invalid-cohort" | "invalid-goal" | "too-many-links" | "link-too-long";

export function parseLinks(raw: string): string[] {
  return raw.split(/[,\n]/).map((link) => link.trim()).filter(Boolean);
}

/** Indexed `links` column (a JSON string array); anything else yields no links. */
export function readLinks(raw: string | null | undefined): string[] {
  try {
    const parsed: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((l): l is string => typeof l === "string") : [];
  } catch {
    return [];
  }
}

function parseGoal(raw: string, decimals: number | null): bigint {
  const value = raw.trim();
  if (!value) return 0n;
  const match = /^\d+(?:\.(\d+))?$/.exec(value);
  if (!match || (match[1]?.length ?? 0) > (decimals ?? 0)) throw new Error("invalid-goal");
  return parseUnits(value, decimals ?? 0);
}

/**
 * Arguments of `ProjectFactory.create(cid, token1155, cohortId, goal, links, initialStatus)`. Empty token and
 * cohort mean none. `decimals` null (unknown token) takes the goal in base units. Throws a `ProjectInputError` code.
 */
export function buildCreateArgs(form: ProjectForm, decimals: number | null): [string, string, bigint, bigint, string[], number] {
  const cid = form.cid.trim();
  if (!cid) throw new Error("missing-cid");
  const token = form.token1155.trim() || zeroAddress;
  if (!/^0x[a-fA-F0-9]{40}$/.test(token)) throw new Error("invalid-token");
  const cohort = form.cohortId.trim() || "0";
  if (!/^\d+$/.test(cohort)) throw new Error("invalid-cohort");
  const goal = parseGoal(form.goal, decimals);
  const links = parseLinks(form.links);
  if (links.length > MAX_LINKS) throw new Error("too-many-links");
  if (links.some((link) => new TextEncoder().encode(link).length > MAX_LINK_BYTES)) throw new Error("link-too-long");
  return [cid, token, BigInt(cohort), goal, links, form.active ? 1 : 0];
}
