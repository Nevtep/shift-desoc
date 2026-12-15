"use client";

import { useGovernorQuorum } from "../../hooks/useGovernorQuorum";
import type { AppLocale } from "../../lib/i18n";
import { getQuorumI18n } from "../../lib/i18n-quorum";

/** SHI-285: the participation quorum the community's Governor enforces. */
export function QuorumRule({ communityId, locale }: { communityId: number; locale?: AppLocale }) {
  const t = getQuorumI18n(locale);
  const { percent, isError } = useGovernorQuorum(communityId);
  return (
    <p className="text-sm text-muted-foreground" data-testid="quorum-rule">
      {percent !== null ? t.rule(String(percent)) : isError ? t.unavailable : t.loading}
      {percent !== null && percent !== 51 ? ` ${t.differs}` : null}
    </p>
  );
}
