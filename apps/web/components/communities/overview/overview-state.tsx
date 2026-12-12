import { getChromeI18n } from "../../../lib/i18n-chrome";

export function OverviewState({
  type,
  onRetry
}: {
  type: "not-found" | "partial-failure";
  onRetry?: () => void;
}) {
  const c = getChromeI18n().state;
  const title = type === "not-found" ? c.notFoundTitle : c.partialTitle;
  const description =
    type === "not-found"
      ? c.notFoundDescription
      : c.partialDescription;

  return (
    <section className="card space-y-3">
      <h2 className="text-lg font-semibold">{title}</h2>
      <p className="text-sm text-muted-foreground">{description}</p>
      {onRetry ? (
        <button className="btn-outline" onClick={onRetry}>
          {c.retry}
        </button>
      ) : null}
    </section>
  );
}
