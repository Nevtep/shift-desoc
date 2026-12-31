import { BaseError, ContractFunctionRevertedError } from "viem";

import { WriteFailedError } from "../admin/write-surface";

/** Name of the custom error a call reverted with (`HoldsTask`, `TooEarly`…); null when it was something else. */
export function offerErrorName(error: unknown): string | null {
  const source = error instanceof WriteFailedError ? error.cause : error;
  if (!(source instanceof BaseError)) return null;
  const revert = source.walk((cause) => cause instanceof ContractFunctionRevertedError);
  return revert instanceof ContractFunctionRevertedError ? (revert.data?.errorName ?? null) : null;
}

type ErrorTexts = { unknown: (reason: string) => string } & Record<string, string | ((reason: string) => string)>;

export function offerErrorText(error: unknown, texts: ErrorTexts): string {
  const known = texts[offerErrorName(error) ?? ""];
  return typeof known === "string" ? known : texts.unknown(error instanceof Error ? error.message : String(error));
}
