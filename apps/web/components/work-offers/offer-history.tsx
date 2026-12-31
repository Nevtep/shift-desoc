"use client";

import { useChainId } from "wagmi";

import { txExplorerUrl } from "../../lib/chains/registry";
import { evidenceHref } from "../../lib/commerce/disputes";
import { getWorkOffersI18n } from "../../lib/i18n-work-offers";
import { shortAddress } from "../../lib/treasury/format";
import type { WorkOfferEventDto } from "../../lib/work-offers/offer";
import { formatMoment } from "./offer-text";

type Props = {
  /** Newest first; null = not loaded. */
  history: readonly WorkOfferEventDto[] | null;
  isLoading: boolean;
  isError: boolean;
  payment: (amount: bigint) => string;
  onMore?: () => void;
};

const RULED_FOR_NOBODY = (ruling: string | null) => ruling !== "1" && ruling !== "2";

function describe(event: WorkOfferEventDto, payment: Props["payment"]): string {
  const t = getWorkOffersI18n().history;
  const by = shortAddress(event.by);
  const worker = event.worker ? shortAddress(event.worker) : "—";
  const deadline = event.deadline === null ? "—" : formatMoment(Number(event.deadline));
  switch (event.kind) {
    case "published":
      return t.published(by);
    case "worker_chosen":
      return event.worker ? t.workerChosen(by, worker) : t.workerCleared(by);
    case "taken":
      return t.taken(worker, deadline);
    case "given_back":
      return t.givenBack(worker);
    case "reopened":
      return t.reopened(by, worker);
    case "delivered":
      return t.delivered(worker, event.engagementId ?? "—");
    case "review_started":
      return event.approved ? t.reviewApproved(deadline) : t.reviewRejected(deadline);
    case "disputed":
      return t.disputed(by, event.disputeId ?? "—");
    case "evidence":
      return t.evidenceAdded(by);
    case "ruled": {
      // A late answer does not count either, so the outcome can differ from what the arbitrator said
      const late = event.ruling === (event.forWorker ? "2" : "1");
      if (RULED_FOR_NOBODY(event.ruling) || late) return t.ruledNone(event.forWorker ? t.outcomePay : t.outcomeRefund);
      return event.forWorker ? t.ruledWorker : t.ruledFunder;
    }
    case "closed": {
      const closed = t.closed[event.closedHow as keyof typeof t.closed];
      return closed ? closed(event.amount === null ? "—" : payment(BigInt(event.amount)), event.paidTo ? shortAddress(event.paidTo) : "—") : t.unknown(event.kind);
    }
    default:
      return t.unknown(event.kind);
  }
}

export function OfferHistory({ history, isLoading, isError, payment, onMore }: Props) {
  const t = getWorkOffersI18n();
  const chainId = useChainId();
  return (
    <section className="card-tight space-y-3 text-sm" aria-label={t.history.title}>
      <h2 className="text-lg font-semibold">{t.history.title}</h2>
      {isLoading ? <p>{t.loading}</p> : null}
      {isError ? <p role="status">{t.history.error}</p> : null}
      {!isLoading && !isError && !history?.length ? <p>{t.history.empty}</p> : null}
      {history?.length ? (
        <ol className="space-y-3">
          {history.map((event) => {
            const evidence = event.kind === "evidence" && event.uri ? evidenceHref(event.uri) : null;
            const tx = txExplorerUrl(chainId, event.txHash);
            return (
              <li key={event.id} className="space-y-0.5 border-l-2 border-border pl-3">
                <p className="break-words">{describe(event, payment)}</p>
                <p className="flex flex-wrap gap-x-3 text-xs text-muted-foreground">
                  <time dateTime={event.at}>{formatMoment(Date.parse(event.at) / 1000)}</time>
                  {evidence ? (
                    <a className="underline" href={evidence} target="_blank" rel="noopener noreferrer">
                      {t.history.evidence}
                    </a>
                  ) : null}
                  {/* Evidence that is neither a web nor an IPFS address is shown as written, never as a link */}
                  {event.kind === "evidence" && event.uri && !evidence ? <span className="break-all">{event.uri}</span> : null}
                  {tx ? (
                    <a className="underline" href={tx} target="_blank" rel="noopener noreferrer">
                      {t.history.tx}
                    </a>
                  ) : null}
                </p>
              </li>
            );
          })}
        </ol>
      ) : null}
      {onMore ? (
        <button type="button" className="underline" onClick={onMore}>
          {t.history.older}
        </button>
      ) : null}
    </section>
  );
}
