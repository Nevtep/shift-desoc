import {
  VALUABLE_ACTION_FIELDS,
  type ValuableActionField,
  type ValuableActionFieldError,
  type ValuableActionFieldKey,
  type ValuableActionFormValues
} from "../../lib/valuable-actions/proposal-fields";
import { getDraftsRequestsI18n } from "../../lib/i18n-drafts-requests";

const GROUP_ORDER: ValuableActionField["group"][] = ["rewards", "verification", "limits", "metadata"];
const INPUT_CLASS = "rounded border border-border bg-background px-3 py-2";

export type ValuableActionParamsFormProps = {
  values: ValuableActionFormValues;
  errors: Partial<Record<ValuableActionFieldKey, ValuableActionFieldError>>;
  onChange: (key: ValuableActionFieldKey, value: string) => void;
};

function enumOptions(key: ValuableActionFieldKey, count: number, t: ReturnType<typeof getDraftsRequestsI18n>["draftCreate"]["vaForm"]) {
  const labels = key === "category" ? t.categories : t.policies;
  const prefix = key === "category" ? "c" : "p";
  return Array.from({ length: count }, (_, index) => ({
    value: String(index),
    label: labels[`${prefix}${index}` as keyof typeof labels]
  }));
}

export function ValuableActionParamsForm({ values, errors, onChange }: ValuableActionParamsFormProps) {
  const t = getDraftsRequestsI18n().draftCreate.vaForm;

  return (
    <div className="space-y-4 sm:col-span-2" data-testid="valuable-action-params-form">
      {GROUP_ORDER.map((group) => (
        <fieldset key={group} className="space-y-3 rounded border border-border p-3">
          <legend className="px-1 text-xs font-semibold uppercase text-muted-foreground">{t.groups[group]}</legend>
          <div className="grid gap-3 sm:grid-cols-2">
            {VALUABLE_ACTION_FIELDS.filter((field) => field.group === group).map((field) => {
              const copy = t.fields[field.key];
              const error = errors[field.key];
              const id = `va-field-${field.key}`;
              const common = {
                id,
                className: INPUT_CLASS,
                "aria-invalid": error ? true : undefined,
                "aria-describedby": `${id}-help`
              } as const;
              const value = values[field.key] ?? "";
              const wide = field.kind === "string" || field.kind === "bytes32List" || field.kind === "bytes32";

              return (
                <div key={field.key} className={`flex flex-col gap-1 text-sm ${wide ? "sm:col-span-2" : ""}`}>
                  <label htmlFor={id} className="text-muted-foreground">
                    {copy.label}
                    {field.required ? " *" : ""}
                  </label>
                  {field.kind === "enum" ? (
                    <select {...common} value={value} onChange={(e) => onChange(field.key, e.target.value)}>
                      {enumOptions(field.key, field.optionCount ?? 0, t).map((option) => (
                        <option key={option.value} value={option.value}>
                          {option.label}
                        </option>
                      ))}
                    </select>
                  ) : field.kind === "bool" ? (
                    <select {...common} value={value} onChange={(e) => onChange(field.key, e.target.value)}>
                      <option value="true">{t.yes}</option>
                      <option value="false">{t.no}</option>
                    </select>
                  ) : field.kind === "bytes32List" ? (
                    <textarea {...common} rows={2} value={value} onChange={(e) => onChange(field.key, e.target.value)} />
                  ) : (
                    <input
                      {...common}
                      type="text"
                      inputMode={field.kind === "uint" ? "numeric" : undefined}
                      value={value}
                      onChange={(e) => onChange(field.key, e.target.value)}
                    />
                  )}
                  <span id={`${id}-help`} className="text-xs text-muted-foreground">
                    {copy.help}
                  </span>
                  {error ? (
                    <span role="alert" className="text-xs text-destructive">
                      {t.errors[error]}
                    </span>
                  ) : null}
                </div>
              );
            })}
          </div>
        </fieldset>
      ))}
    </div>
  );
}
