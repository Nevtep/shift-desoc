import { keccak256, stringToHex } from "viem";

import type { FormFieldSpec } from "../admin/module-call";

/** `percent`: stored in basis points, shown and edited as a percentage. `days`: stored in seconds, edited in days. */
export type ParamUnit = "seconds" | "count" | "bool" | "percent" | "days";

/** `zeroIsDefault`: 0 is a valid value, and leaves the default of the contract that reads it. */
export type ParamField = FormFieldSpec & { unit: ParamUnit; zeroIsDefault?: boolean };

export type ParamGroup = {
  id: "governance" | "eligibility" | "revenue" | "cohort" | "currency" | "verifier" | "workOffers";
  getter: string;
  /** Getter arguments after `communityId` (e.g. the key of `getUint256`). */
  getterArgs?: readonly unknown[];
  setter: string;
  /** Setter arguments between `communityId` and the fields (e.g. the key of `setUint256`). */
  setterArgs?: readonly unknown[];
  fields: ParamField[];
  /** Positional setter arguments nothing consumes: never offered, the current on-chain value is passed back. */
  preserved?: { name: string; index: number }[];
};

const f = (name: string, kind: FormFieldSpec["kind"], unit: ParamUnit): ParamField => ({ name, label: name, kind, unit });

const DAY = 86_400n;
/** CURRENCY_OBJECTION_WINDOW bounds enforced by ParamController.setCurrencyObjectionWindow. */
const WINDOW_DAYS = { min: 1, max: 30 } as const;
/** WorkOffers.sol: the review period new offers are published with. ParamController checks the same 1 to 30 days. */
const WORK_OFFER_REVIEW_PERIOD = keccak256(stringToHex("WORK_OFFER_REVIEW_PERIOD"));

/** ParamController group getters/setters. Group setters enforce the contract invariants; raw key setters are not exposed. */
export const PARAM_GROUPS: ParamGroup[] = [
  {
    id: "revenue",
    getter: "getRevenuePolicy",
    setter: "setRevenuePolicy",
    fields: [f("investorShareCapBps", "text", "percent"), f("workShareBps", "text", "percent")],
  },
  {
    id: "cohort",
    getter: "getCohortParams",
    setter: "setCohortParams",
    fields: [f("maxActiveCohorts", "uint", "count")],
  },
  {
    id: "currency",
    getter: "getUint256",
    getterArgs: [keccak256(stringToHex("CURRENCY_OBJECTION_WINDOW"))],
    setter: "setCurrencyObjectionWindow",
    fields: [f("currencyObjectionWindow", "number", "days")],
  },
  {
    id: "workOffers",
    getter: "getUint256",
    getterArgs: [WORK_OFFER_REVIEW_PERIOD],
    setter: "setUint256",
    setterArgs: [WORK_OFFER_REVIEW_PERIOD],
    fields: [{ ...f("workOfferReviewPeriod", "number", "days"), zeroIsDefault: true }],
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

/** Basis points as a percentage string ("1250" -> "12.5"). */
export function bpsToPercent(bps: bigint | number | string): string {
  return String(Number(BigInt(bps)) / 100);
}

/** A percentage with at most two decimals, 0-100, as basis points; throws naming the field otherwise. */
export function percentToBps(name: string, raw: unknown): number {
  const value = String(raw ?? "").trim();
  if (!/^\d{1,3}(\.\d{1,2})?$/.test(value)) throw new Error(`${name}: expected a percentage with up to two decimals`);
  const [whole, fraction = ""] = value.split(".");
  const bps = Number(whole) * 100 + Number(fraction.padEnd(2, "0"));
  if (bps > 10_000) throw new Error(`${name}: must be 100% or less`);
  return bps;
}

function toDisplay(field: ParamField | undefined, value: unknown): string {
  if (value === undefined || value === null) return "";
  if (field?.unit === "percent") return bpsToPercent(value as bigint);
  if (field?.unit === "days") return String(BigInt(value as bigint) / DAY);
  return String(value);
}

function toArgument(field: ParamField, value: unknown): unknown {
  if (field.unit === "percent") return percentToBps(field.name, value);
  if (field.unit === "days") {
    const days = Number(value);
    if (field.zeroIsDefault && days === 0 && String(value).trim() !== "") return 0n;
    if (!Number.isInteger(days) || days < WINDOW_DAYS.min || days > WINDOW_DAYS.max) {
      throw new Error(`${field.name}: expected ${WINDOW_DAYS.min} to ${WINDOW_DAYS.max} days`);
    }
    return BigInt(days) * DAY;
  }
  return value;
}

/** Maps a getter's return tuple (or named object, or single value) to display strings keyed by field name. */
export function mapGroupResult(group: ParamGroup, raw: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  const names = tupleNames(group);
  const single = names.length === 1 && (typeof raw !== "object" || raw === null);
  names.forEach((name, index) => {
    const value = single ? raw : Array.isArray(raw) ? raw[index] : (raw as Record<string, unknown> | null)?.[name];
    out[name] = toDisplay(
      group.fields.find((field) => field.name === name),
      value
    );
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
    ...(group.setterArgs ?? []),
    ...tupleNames(group).map((name) => {
      if (!preserved.has(name)) return toArgument(group.fields.find((field) => field.name === name)!, values[name]);
      if (!/^\d+$/.test(current[name] ?? "")) throw new Error(`Current value of ${name} is unknown`);
      return BigInt(current[name]);
    }),
  ];
}
