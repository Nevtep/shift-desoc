"use client";

import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useEngagementChainState } from "../../hooks/useEngagementChainState";
import { useEngagementJury } from "../../hooks/useJury";
import { useNow } from "../../hooks/useNow";
import { appealUntil } from "../../lib/engagements/appeal";
import { normalizeEngagementStatus } from "../../lib/engagements/engagement-status";
import { engagementJury, parseJuryRequest, requestFrom, timeLeft } from "../../lib/engagements/jury-progress";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { shortAddress } from "../../lib/verifiers/roster";
import { JuryWait } from "./jury-wait";

type Props = {
  communityId: number;
  engagementId: number;
  /** The contract that holds it, when it may not be the community's current one. */
  engagements?: `0x${string}`;
  /** Indexed (projection) status. */
  status: string;
  indexedJurorCount?: number;
  resolvedAt?: string | null;
  /** It already has an appeal. */
  appealed?: boolean;
};

/** From submitting to voting: the jury is being drawn, who is on it and how long they have, or what to do without one. */
export function JuryStatus({ communityId, engagementId, engagements, status, indexedJurorCount = 0, resolvedAt, appealed = false }: Props) {
  const t = getEngagementsUiI18n().juryStatus;
  const now = useNow();
  const { modules } = useCommunityModules({ communityId, chainId: useChainId(), enabled: !engagements });
  const indexed = normalizeEngagementStatus(status);
  const pending = indexed === "PENDING";
  const { chain, refetch } = useEngagementChainState({ communityId, engagementId, engagements, enabled: pending, waitForJury: true });
  const waiting = pending && chain !== null && !chain.resolved && chain.jurors.length === 0;
  const { data } = useEngagementJury(communityId, engagementId, { enabled: waiting, refetchInterval: 5_000 });
  const request = requestFrom(parseJuryRequest(data?.juryRequest), engagements ?? modules?.engagementsManager);

  const jury = pending
    ? engagementJury(chain, request, now)
    : indexed === "REJECTED" && indexedJurorCount === 0
      ? ({ phase: "closedWithoutJury" } as const)
      : null;
  if (!jury || jury.phase === "done") return null;

  const deadline = chain?.verifyDeadline;
  const until = appealUntil(resolvedAt);
  return (
    <section className="card space-y-2 text-sm" aria-label={t.title}>
      <h2 className="text-base font-semibold">{t.title}</h2>
      {jury.phase === "waiting" && deadline ? (
        <>
          {jury.ended ? (
            <>
              <p className="text-amber-600">{t.ended}</p>
              {/* Until somebody closes it the number can still be used */}
              {jury.wait === "numberReceived" ? <JuryWait wait={jury.wait} request={request} onAssigned={() => void refetch()} /> : null}
              <p>{t.endedNext}</p>
              <p className="text-muted-foreground">{t.workOffer}</p>
            </>
          ) : (
            <>
              <JuryWait wait={jury.wait} request={request} onAssigned={() => void refetch()} />
              <p className="text-xs text-muted-foreground">{t.waitUntil(deadline.toLocaleString())}</p>
            </>
          )}
        </>
      ) : null}
      {jury.phase === "voting" && chain && deadline ? (
        <>
          <h3 className="font-medium">{t.jurors}</h3>
          <ul className="flex flex-wrap gap-2 font-mono text-xs" aria-label={t.jurors}>
            {chain.jurors.map((juror) => (
              <li key={juror} title={juror} className="rounded border border-border px-2 py-1">
                {shortAddress(juror)}
              </li>
            ))}
          </ul>
          <p>{jury.ended ? t.voteOver(deadline.toLocaleString()) : t.timeLeft(timeLeft(deadline.getTime() - now), deadline.toLocaleString())}</p>
        </>
      ) : null}
      {jury.phase === "closedWithoutJury" ? (
        <>
          <p>{t.closed}</p>
          {!appealed && until ? <p>{now <= until.getTime() ? t.canAppeal(until.toLocaleString()) : t.appealOver(until.toLocaleString())}</p> : null}
          <p className="text-muted-foreground">{t.workOffer}</p>
        </>
      ) : null}
    </section>
  );
}
