export type ParamKind = "uint" | "bool" | "addressArray";

export const buildParamChangeId = (txHash: string, logIndex: number) => `${txHash}:${logIndex}`;

/** Canonical text form stored in the history: decimal, true/false, or comma-joined lowercase addresses. */
export function formatParamValue(kind: ParamKind, value: bigint | boolean | readonly string[]): string {
  if (kind === "addressArray") return (value as readonly string[]).map((a) => a.toLowerCase()).join(",");
  return String(value);
}
