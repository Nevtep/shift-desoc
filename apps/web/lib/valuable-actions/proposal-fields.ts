/**
 * Pure field schema for `Types.ValuableAction`, the tuple argument of
 * `proposeValuableAction`. Field order and ABI types mirror the on-chain struct;
 * the form builds the same `paramsJson` the guided template already consumes, so
 * the encoded calldata path stays single-sourced in guided-templates.ts.
 */

export type ValuableActionFieldKind = "uint" | "bool" | "enum" | "bytes32" | "address" | "string" | "bytes32List";

export type ValuableActionFieldKey =
  | "membershipTokenReward"
  | "communityTokenReward"
  | "investorSBTReward"
  | "category"
  | "rules"
  | "verifyWindow"
  | "verifierPolicy"
  | "metadataCIDHash"
  | "jurorsMin"
  | "panelSize"
  | "quorumBps"
  | "minVotingPowerToVote"
  | "minVotingPowerToPropose"
  | "slashAmount"
  | "cooldownPeriod"
  | "revocable"
  | "evidenceTypes"
  | "proposalThreshold"
  | "proposer"
  | "evidenceSpecCID"
  | "titleTemplate"
  | "automationRules"
  | "activationDelay"
  | "deprecationWarning";

export type ValuableActionField = {
  key: ValuableActionFieldKey;
  abiType: string;
  kind: ValuableActionFieldKind;
  /** Bit width for `uint` and `enum` kinds. */
  bits?: 8 | 32 | 64 | 256;
  /** Number of enum options (values 0..optionCount-1). */
  optionCount?: number;
  required?: boolean;
  maxLength?: number;
  default: string;
  group: "rewards" | "verification" | "limits" | "metadata";
};

export type ValuableActionFormValues = Record<ValuableActionFieldKey, string>;

export type ValuableActionFieldError =
  | "required"
  | "uint"
  | "overflow"
  | "option"
  | "bytes32"
  | "address"
  | "bool"
  | "bps"
  | "jurorsExceedPanel"
  | "tooLong";

const ZERO_BYTES32 = `0x${"0".repeat(64)}`;
const ZERO_ADDRESS = `0x${"0".repeat(40)}`;

export const VALUABLE_ACTION_FIELDS: readonly ValuableActionField[] = [
  { key: "membershipTokenReward", abiType: "uint32", kind: "uint", bits: 32, default: "1", group: "rewards" },
  { key: "communityTokenReward", abiType: "uint32", kind: "uint", bits: 32, default: "0", group: "rewards" },
  { key: "investorSBTReward", abiType: "uint32", kind: "uint", bits: 32, default: "0", group: "rewards" },
  { key: "category", abiType: "uint8", kind: "enum", bits: 8, optionCount: 4, default: "0", group: "verification" },
  { key: "rules", abiType: "bytes32", kind: "bytes32", default: ZERO_BYTES32, group: "metadata" },
  { key: "verifyWindow", abiType: "uint32", kind: "uint", bits: 32, default: "604800", group: "verification" },
  { key: "verifierPolicy", abiType: "uint8", kind: "enum", bits: 8, optionCount: 5, default: "3", group: "verification" },
  { key: "metadataCIDHash", abiType: "bytes32", kind: "bytes32", default: ZERO_BYTES32, group: "metadata" },
  { key: "jurorsMin", abiType: "uint32", kind: "uint", bits: 32, default: "2", group: "verification" },
  { key: "panelSize", abiType: "uint32", kind: "uint", bits: 32, default: "3", group: "verification" },
  { key: "quorumBps", abiType: "uint32", kind: "uint", bits: 32, default: "6000", group: "verification" },
  { key: "minVotingPowerToVote", abiType: "uint32", kind: "uint", bits: 32, default: "0", group: "limits" },
  { key: "minVotingPowerToPropose", abiType: "uint32", kind: "uint", bits: 32, default: "0", group: "limits" },
  { key: "slashAmount", abiType: "uint32", kind: "uint", bits: 32, default: "0", group: "limits" },
  { key: "cooldownPeriod", abiType: "uint32", kind: "uint", bits: 32, default: "86400", group: "limits" },
  { key: "revocable", abiType: "bool", kind: "bool", default: "true", group: "limits" },
  { key: "evidenceTypes", abiType: "uint32", kind: "uint", bits: 32, default: "0", group: "metadata" },
  { key: "proposalThreshold", abiType: "uint256", kind: "uint", bits: 256, default: "0", group: "limits" },
  { key: "proposer", abiType: "address", kind: "address", default: ZERO_ADDRESS, group: "limits" },
  { key: "evidenceSpecCID", abiType: "string", kind: "string", required: true, maxLength: 512, default: "", group: "metadata" },
  { key: "titleTemplate", abiType: "string", kind: "string", required: true, maxLength: 256, default: "", group: "metadata" },
  { key: "automationRules", abiType: "bytes32[]", kind: "bytes32List", default: "", group: "metadata" },
  { key: "activationDelay", abiType: "uint64", kind: "uint", bits: 64, default: "0", group: "limits" },
  { key: "deprecationWarning", abiType: "uint64", kind: "uint", bits: 64, default: "0", group: "limits" }
];

export function getValuableActionFormDefaults(): ValuableActionFormValues {
  return Object.fromEntries(VALUABLE_ACTION_FIELDS.map((f) => [f.key, f.default])) as ValuableActionFormValues;
}

function splitList(raw: string): string[] {
  return raw
    .split(/[\s,]+/)
    .map((entry) => entry.trim())
    .filter(Boolean);
}

function validateField(field: ValuableActionField, raw: string): ValuableActionFieldError | null {
  const value = raw.trim();
  switch (field.kind) {
    case "uint":
    case "enum": {
      if (!value) return "required";
      if (!/^\d+$/.test(value)) return "uint";
      const parsed = BigInt(value);
      if (parsed >= 1n << BigInt(field.bits ?? 256)) return "overflow";
      if (field.kind === "enum" && parsed >= BigInt(field.optionCount ?? 0)) return "option";
      return null;
    }
    case "bool":
      return value === "true" || value === "false" ? null : "bool";
    case "bytes32":
      return !value || /^0x[a-fA-F0-9]{64}$/.test(value) ? null : "bytes32";
    case "address":
      return !value || /^0x[a-fA-F0-9]{40}$/.test(value) ? null : "address";
    case "bytes32List":
      return splitList(value).every((entry) => /^0x[a-fA-F0-9]{64}$/.test(entry)) ? null : "bytes32";
    case "string":
      if (field.required && !value) return "required";
      if (field.maxLength && raw.length > field.maxLength) return "tooLong";
      return null;
  }
}

export function validateValuableActionForm(
  values: ValuableActionFormValues
): Partial<Record<ValuableActionFieldKey, ValuableActionFieldError>> {
  const errors: Partial<Record<ValuableActionFieldKey, ValuableActionFieldError>> = {};
  for (const field of VALUABLE_ACTION_FIELDS) {
    const error = validateField(field, values[field.key] ?? "");
    if (error) errors[field.key] = error;
  }

  if (!errors.quorumBps && Number(values.quorumBps) > 10_000) errors.quorumBps = "bps";
  if (!errors.jurorsMin && !errors.panelSize && Number(values.jurorsMin) > Number(values.panelSize)) {
    errors.jurorsMin = "jurorsExceedPanel";
  }
  return errors;
}

/**
 * Serializes the form into the exact JSON object shape consumed by the guided
 * template `var.proposeValuableAction`. Throws while any field is invalid.
 */
export function buildValuableActionParamsJson(values: ValuableActionFormValues): string {
  const errors = validateValuableActionForm(values);
  const firstInvalid = Object.keys(errors)[0];
  if (firstInvalid) {
    throw new Error(`Invalid Valuable Action field: ${firstInvalid} (${errors[firstInvalid as ValuableActionFieldKey]})`);
  }

  const params: Record<string, unknown> = {};
  for (const field of VALUABLE_ACTION_FIELDS) {
    const value = (values[field.key] ?? "").trim();
    switch (field.kind) {
      case "uint":
      case "enum":
        // Strings keep uint256 values lossless; the JSON path accepts decimal strings.
        params[field.key] = field.bits === 256 ? value : Number(value);
        break;
      case "bool":
        params[field.key] = value === "true";
        break;
      case "bytes32":
        params[field.key] = value || ZERO_BYTES32;
        break;
      case "address":
        params[field.key] = value || ZERO_ADDRESS;
        break;
      case "bytes32List":
        params[field.key] = splitList(value);
        break;
      case "string":
        params[field.key] = value;
        break;
    }
  }
  return JSON.stringify(params);
}
