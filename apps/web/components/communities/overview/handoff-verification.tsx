import type { HandoffCheckState, HandoffStatus, HandoffVerification as HandoffVerificationState } from "../../../lib/community-overview/handoff-verification";
import { getChromeI18n } from "../../../lib/i18n-chrome";

const STATUS_CLASS: Record<HandoffStatus, string> = {
  complete: "text-emerald-700",
  failed: "text-red-700",
  not_performed: "text-muted-foreground",
  unknown: "text-amber-700"
};

const STATE_CLASS: Record<HandoffCheckState, string> = {
  pass: "text-emerald-700",
  fail: "text-red-700",
  unknown: "text-amber-700"
};

export function HandoffVerification({ handoff, loading }: { handoff: HandoffVerificationState; loading: boolean }) {
  const c = getChromeI18n().handoff;
  const STATUS_LABEL: Record<HandoffStatus, string> = c.status;
  return (
    <section className="card space-y-3">
      <h2 className="text-lg font-semibold">{c.title}</h2>
      <p className="text-sm">
        {c.handoff}:{" "}
        <span data-testid="handoff-status" className={loading ? "text-muted-foreground" : STATUS_CLASS[handoff.status]}>
          {loading ? c.checking : STATUS_LABEL[handoff.status]}
        </span>
      </p>
      <ul className="space-y-1">
        {handoff.checks.map((check) => (
          <li key={check.key} data-testid={`handoff-check-${check.key}`} className="text-xs">
            <span className="font-medium">{check.kind === "positive" ? c.positive : c.negative}:</span> {check.label}{" "}
            {check.detail ? <span className="font-mono">{check.detail}</span> : null}{" "}
            <span className={loading ? "text-muted-foreground" : STATE_CLASS[check.state]}>{loading ? c.checking : c.checkState[check.state]}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        {c.note}
      </p>
    </section>
  );
}
