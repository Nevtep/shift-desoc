import { getI18n } from "../../lib/i18n";
import type { VerifierStatus } from "../../lib/verifiers/roster";

const STYLES: Record<VerifierStatus, string> = {
  ACTIVE: "bg-emerald-100 text-emerald-800 ring-emerald-200",
  BANNED: "bg-red-100 text-red-800 ring-red-200",
  NOT_ELIGIBLE: "bg-muted text-muted-foreground ring-border"
};

export function VerifierStatusChip({ status }: { status: VerifierStatus }) {
  const t = getI18n().verifiers;
  return (
    <span
      title={t.statusHint[status]}
      className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-bold uppercase tracking-wide ring-1 ${STYLES[status]}`}
    >
      {t.status[status]}
    </span>
  );
}
