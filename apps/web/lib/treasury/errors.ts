import { fillTemplate } from "../i18n-economy-treasury";
import { getTreasurySpendI18n } from "../i18n-treasury-spend";

type SpendI18n = ReturnType<typeof getTreasurySpendI18n>;
export type TreasuryFormErrorCode = keyof SpendI18n["builder"]["errors"];
export type TreasuryFormField = keyof SpendI18n["builder"]["fields"];
export type TreasuryFormErrorParams = { field?: TreasuryFormField; n?: number; max?: number };

function render(t: SpendI18n, code: TreasuryFormErrorCode, params: TreasuryFormErrorParams): string {
  const field = params.field ? `${t.builder.fields[params.field]}${params.n ? ` ${params.n}` : ""}` : "";
  return fillTemplate(t.builder.errors[code], { field, max: params.max ?? "" });
}

/**
 * A validation failure of the spend / emergency forms. `code` + `params` are mapped to the active locale by the UI;
 * `message` is the English fallback for logs and tests.
 */
export class TreasuryFormError extends Error {
  constructor(
    readonly code: TreasuryFormErrorCode,
    readonly params: TreasuryFormErrorParams = {}
  ) {
    super(render(getTreasurySpendI18n("en"), code, params));
    this.name = "TreasuryFormError";
  }
}

/** Localized text of a form error; any other error (a raw viem revert, a network failure) becomes the generic message. */
export function formErrorText(error: unknown, t: SpendI18n): string {
  if (error instanceof TreasuryFormError) return render(t, error.code, error.params);
  return t.builder.errors.wrapFailed;
}
