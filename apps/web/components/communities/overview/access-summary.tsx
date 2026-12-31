import type { AccessHolderState, AccessInspection, AccessSignal } from "../../../lib/community-overview/access-inspection";
import { formatModuleAddress } from "../../../lib/community-overview/formatters";
import { getChromeI18n } from "../../../lib/i18n-chrome";

const SIGNAL_CLASS: Record<AccessSignal, string> = {
  pass: "text-emerald-700",
  fail: "text-red-700",
  unavailable: "text-amber-700"
};

export function AccessSummary({ inspection, loading }: { inspection: AccessInspection; loading: boolean }) {
  const c = getChromeI18n().access;
  const SIGNAL_LABEL: Record<AccessSignal, string> = c.signal;
  const HOLDER_LABEL: Record<Exclude<AccessHolderState, "address_only">, string> = c.holder;
  const MODE_LABEL: Record<AccessInspection["authorityMode"], string> = c.mode;
  const overallLabel = loading ? c.checking : SIGNAL_LABEL[inspection.overall];
  const overallClass = loading ? "text-muted-foreground" : SIGNAL_CLASS[inspection.overall];
  const problems = inspection.rows.filter((row) => row.status !== "pass");

  return (
    <section className="card min-w-0 space-y-3">
      <h2 className="text-lg font-semibold">{c.title}</h2>
      <p className="text-sm">
        {c.wiring}: <span data-testid="access-overall" className={overallClass}>{overallLabel}</span>
      </p>
      <p className="text-sm">
        {c.authorityMode}:{" "}
        <span data-testid="access-authority-mode" className={loading ? "text-muted-foreground" : "font-medium"}>
          {loading ? c.checking : MODE_LABEL[inspection.authorityMode]}
        </span>
      </p>
      <p className="text-sm">
        {c.timelockAdmin}:{" "}
        <span data-testid="access-timelock-admin" className={loading ? "text-muted-foreground" : SIGNAL_CLASS[inspection.timelockAdmin]}>
          {loading ? c.checking : SIGNAL_LABEL[inspection.timelockAdmin]}
        </span>
      </p>
      <ul className="space-y-1" data-testid="access-holders">
        {inspection.holders.map((holder) => (
          <li key={holder.key} data-testid={`access-holder-${holder.key}`} className="break-words text-xs">
            <span className="font-medium">{holder.label}</span>{" "}
            {holder.address ? <span className="break-all font-mono">{holder.address}</span> : null}{" "}
            {holder.state === "address_only" ? null : (
              <span>{loading ? c.checking : HOLDER_LABEL[holder.state]}</span>
            )}
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {c.bindingsVerified(inspection.rows.length - problems.length, inspection.rows.length)}
      </p>
      {!loading && problems.length > 0 ? (
        <ul className="space-y-1">
          {problems.map((row) => (
            <li key={`${row.targetKey}:${row.signature}`} className="break-words rounded-lg border border-border px-3 py-1 text-xs">
              <span className="font-medium">{row.targetKey}</span> {formatModuleAddress(row.target)}{" "}
              <span className="break-all font-mono">{row.signature}</span>{" "}
              <span className={SIGNAL_CLASS[row.status]}>
                {SIGNAL_LABEL[row.status]} {c.rowDetail(row.expectedRole ?? "?", row.actualRole ?? "?")}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
    </section>
  );
}
