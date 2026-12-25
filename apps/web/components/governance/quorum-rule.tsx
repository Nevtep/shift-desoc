"use client";

import { useGovernorQuorum } from "../../hooks/useGovernorQuorum";
import type { AppLocale } from "../../lib/i18n";
import { getQuorumI18n } from "../../lib/i18n-quorum";
import { getModuleReadI18n } from "../../lib/i18n-module-read";

type Props = {
  communityId: number;
  locale?: AppLocale;
  /** Given in a proposal view: the quorum at that proposal's snapshot (null = id unknown). */
  proposalId?: bigint | null;
  /** Voting mode of the proposal; omitted or null describes both. */
  multiChoice?: boolean | null;
};

/** SHI-285: the participation quorum the community's Governor enforces (`ShiftGovernor._quorumReached`). */
export function QuorumRule({ communityId, locale, proposalId, multiChoice }: Props) {
  const t = getQuorumI18n(locale);
  const { percent, isError, refetch } = useGovernorQuorum(communityId, proposalId);
  const forProposal = proposalId !== undefined;
  const counting = multiChoice === true ? t.multiChoice : multiChoice === false ? t.binary : t.both;
  return (
    <p className="text-sm text-muted-foreground" data-testid="quorum-rule">
      {percent !== null ? `${t.rule(String(percent))} ${counting}` : isError ? (forProposal ? t.proposalUnavailable : t.unavailable) : t.loading}
      {!forProposal && percent !== null && percent !== 51 ? ` ${t.differs}` : null}
      {percent === null && isError && proposalId !== null ? (
        <>
          {" "}
          <button type="button" className="underline" onClick={refetch}>
            {getModuleReadI18n(locale).retry}
          </button>
        </>
      ) : null}
    </p>
  );
}
