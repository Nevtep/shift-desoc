import type { HandoffCheckState, HandoffStatus, HandoffVerification as HandoffVerificationState } from "../../../lib/community-overview/handoff-verification";

const STATUS_LABEL: Record<HandoffStatus, string> = {
  complete: "Handoff complete",
  failed: "Former admin authority lingering",
  not_performed: "Handoff not performed",
  unknown: "unknown"
};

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
  return (
    <section className="card space-y-3">
      <h2 className="text-lg font-semibold">Governance handoff verification</h2>
      <p className="text-sm">
        Handoff:{" "}
        <span data-testid="handoff-status" className={loading ? "text-muted-foreground" : STATUS_CLASS[handoff.status]}>
          {loading ? "checking" : STATUS_LABEL[handoff.status]}
        </span>
      </p>
      <ul className="space-y-1">
        {handoff.checks.map((check) => (
          <li key={check.key} data-testid={`handoff-check-${check.key}`} className="text-xs">
            <span className="font-medium">{check.kind === "positive" ? "Positive" : "Negative"}:</span> {check.label}{" "}
            {check.detail ? <span className="font-mono">{check.detail}</span> : null}{" "}
            <span className={loading ? "text-muted-foreground" : STATE_CLASS[check.state]}>{loading ? "checking" : check.state}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs text-muted-foreground">
        Same ADMIN-holder probes as scripts/verify-handoff-admin-role.ts. A probe that cannot be read is shown as unknown, never as pass.
      </p>
    </section>
  );
}
