"use client";

import { useProposalSchedule } from "../../hooks/useProposalSchedule";
import { getClientLocale, type AppLocale } from "../../lib/i18n";
import { getVotingI18n } from "../../lib/i18n-voting";

type Props = { communityId: number; proposalId: bigint | null; locale?: AppLocale };

/** SHI-347: when the vote opens and closes, in the reader's language and time zone. */
export function VotingSchedule({ communityId, proposalId, locale = getClientLocale() }: Props) {
  const t = getVotingI18n(locale);
  const schedule = useProposalSchedule(communityId, proposalId);
  if (!schedule) return null;
  const format = (date: Date) =>
    date.toLocaleString(locale === "es" ? "es-ES" : "en-US", { dateStyle: "medium", timeStyle: "short" });
  return (
    <dl className="grid gap-1 text-sm text-muted-foreground" data-testid="voting-schedule">
      <div className="flex flex-wrap gap-x-2">
        <dt className="font-medium text-foreground">{t.opens}</dt>
        <dd>{format(schedule.opens)}</dd>
      </div>
      <div className="flex flex-wrap gap-x-2">
        <dt className="font-medium text-foreground">{t.closes}</dt>
        <dd>{format(schedule.closes)}</dd>
      </div>
    </dl>
  );
}
