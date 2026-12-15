import type { FormFieldSpec } from "../admin/module-call";

export type ParamUnit = "seconds" | "bps" | "count" | "bool" | "enum";

export type ParamField = FormFieldSpec & { unit: ParamUnit };

export type ParamGroup = {
  id: "governance" | "eligibility" | "revenue" | "cohort" | "verifier";
  getter: string;
  setter: string;
  fields: ParamField[];
  /** Positional setter arguments nothing consumes: never offered, the current on-chain value is passed back. */
  preserved?: { name: string; index: number }[];
};

const f = (name: string, kind: FormFieldSpec["kind"], unit: ParamUnit): ParamField => ({ name, label: name, kind, unit });

/** ParamController group getters/setters. Group setters enforce the contract invariants; raw key setters are not exposed. */
export const PARAM_GROUPS: ParamGroup[] = [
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
    // SHI-300: panel size and minimum come from each ValuableAction; these two keys are never read.
    preserved: [
      { name: "verifierPanelSize", index: 0 },
      { name: "verifierMin", index: 1 },
    ],
    fields: [
      f("maxPanelsPerEpoch", "uint", "count"),
      f("useVPTWeighting", "bool", "bool"),
      f("maxWeightPerVerifier", "uint", "count"),
      f("cooldownAfterFraud", "uint", "seconds"),
    ],
  },
];

/** Every name of the getter/setter tuple in ABI order (offered fields plus preserved ones). */
function tupleNames(group: ParamGroup): string[] {
  const names = group.fields.map((field) => field.name);
  for (const { name, index } of group.preserved ?? []) names.splice(index, 0, name);
  return names;
}

/** Maps a getter's return tuple (or named object) to display strings keyed by field name. */
export function mapGroupResult(group: ParamGroup, raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  tupleNames(group).forEach((name, index) => {
    const value = Array.isArray(raw) ? raw[index] : (raw as Record<string, unknown> | null)?.[name];
    out[name] = value === undefined || value === null ? "" : String(value);
  });
  return out;
}

/** Setter arguments in ABI order: communityId first; preserved arguments come from the current on-chain values. */
export function buildSetterArgs(
  group: ParamGroup,
  communityId: number,
  values: Record<string, unknown>,
  current: Record<string, string> = {}
): unknown[] {
  const preserved = new Set((group.preserved ?? []).map((p) => p.name));
  return [
    BigInt(communityId),
    ...tupleNames(group).map((name) => {
      if (!preserved.has(name)) return values[name];
      if (!/^\d+$/.test(current[name] ?? "")) throw new Error(`Current value of ${name} is unknown`);
      return BigInt(current[name]);
    }),
  ];
}
