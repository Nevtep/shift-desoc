import type { FormFieldSpec } from "../admin/module-call";

export type ParamUnit = "seconds" | "bps" | "count" | "bool" | "enum";

export type ParamField = FormFieldSpec & { unit: ParamUnit };

export type ParamGroup = {
  id: "governance" | "eligibility" | "revenue" | "cohort" | "verifier";
  getter: string;
  setter: string;
  fields: ParamField[];
};

const f = (name: string, kind: FormFieldSpec["kind"], unit: ParamUnit): ParamField => ({ name, label: name, kind, unit });

/** ParamController group getters/setters. Group setters enforce the contract invariants; raw key setters are not exposed. */
export const PARAM_GROUPS: ParamGroup[] = [
  {
    id: "governance",
    getter: "getGovernanceParams",
    setter: "setGovernanceParams",
    fields: [f("debateWindow", "uint", "seconds"), f("voteWindow", "uint", "seconds"), f("executionDelay", "uint", "seconds")],
  },
  {
    id: "eligibility",
    getter: "getEligibilityParams",
    setter: "setEligibilityParams",
    fields: [f("minSeniority", "uint", "seconds"), f("minSBTs", "uint", "count"), f("proposalThreshold", "uint", "count")],
  },
  {
    id: "revenue",
    getter: "getRevenuePolicy",
    setter: "setRevenuePolicy",
    fields: [
      f("minTreasuryBps", "number", "bps"),
      f("minPositionsBps", "number", "bps"),
      f("spilloverTarget", "number", "enum"),
      f("spilloverSplitBpsToTreasury", "number", "bps"),
    ],
  },
  {
    id: "cohort",
    getter: "getCohortParams",
    setter: "setCohortParams",
    fields: [f("maxActiveCohorts", "uint", "count"), f("priorityScheme", "number", "enum")],
  },
  {
    id: "verifier",
    getter: "getVerifierParams",
    setter: "setVerifierParams",
    fields: [
      f("verifierPanelSize", "uint", "count"),
      f("verifierMin", "uint", "count"),
      f("maxPanelsPerEpoch", "uint", "count"),
      f("useVPTWeighting", "bool", "bool"),
      f("maxWeightPerVerifier", "uint", "count"),
      f("cooldownAfterFraud", "uint", "seconds"),
    ],
  },
];

/** Maps a getter's return tuple (or named object) to display strings keyed by field name. */
export function mapGroupResult(group: ParamGroup, raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  group.fields.forEach((field, index) => {
    const value = Array.isArray(raw) ? raw[index] : (raw as Record<string, unknown> | null)?.[field.name];
    out[field.name] = value === undefined || value === null ? "" : String(value);
  });
  return out;
}

/** Setter arguments in ABI order: communityId first, then each field from parsed form values. */
export function buildSetterArgs(group: ParamGroup, communityId: number, values: Record<string, unknown>): unknown[] {
  return [BigInt(communityId), ...group.fields.map((field) => values[field.name])];
}
