import type { ParameterSummaryItem } from "../../../lib/community-overview/types";
import { getChromeI18n } from "../../../lib/i18n-chrome";

export function ParameterSummary({ items }: { items: ParameterSummaryItem[] }) {
  const c = getChromeI18n().parameters;
  return (
    <section className="card min-w-0 space-y-3">
      <h2 className="text-lg font-semibold">{c.title}</h2>
      <ul className="space-y-2">
        {items.map((item) => (
          <li key={item.id} className="rounded-lg border border-border px-3 py-2">
            <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 text-sm">
              <span className="min-w-0 break-words font-medium">{item.label}</span>
              <span className="min-w-0 break-words">{item.value}</span>
            </div>
            <p className="break-words text-xs text-muted-foreground">{item.source} · {c.lastChecked} {new Date(item.lastCheckedAt).toLocaleString()}</p>
          </li>
        ))}
      </ul>
    </section>
  );
}
