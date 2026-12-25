"use client";

import Link from "next/link";
import type { Route } from "next";
import { useQueryClient } from "@tanstack/react-query";
import { useMemo, useState, type ReactNode } from "react";
import { useAccount } from "wagmi";
import type { Address } from "viem";

import { useIpfsDocument } from "../../hooks/useIpfsDocument";
import { useValuableActionCatalog } from "../../hooks/useValuableActionCatalog";
import { HISTORY_PAGE_SIZE, useCurrencies, useOfferState, useWorkOfferRecord, useWorkOffersModule, workOfferKeys } from "../../hooks/useWorkOffers";
import { evidenceHref } from "../../lib/commerce/disputes";
import { engagementPath } from "../../lib/engagements/engagement-id";
import { getWorkOffersI18n } from "../../lib/i18n-work-offers";
import { scheduleIndexerRefresh } from "../../lib/indexer-refresh";
import { parseOfferDto, sameAddress, type WorkOffer } from "../../lib/work-offers/offer";
import type { OfferState } from "../../lib/work-offers/read-offer";
import { nextSteps, type NextStep } from "../../lib/work-offers/rules";
import { OfferActions } from "./offer-actions";
import { OfferHistory } from "./offer-history";
import { Account, BackToOffers, ReadError, formatMoment, formatPayment, formatPeriod } from "./offer-text";

/** The indexer serves at most this many history rows at once. */
const HISTORY_MAX = 200;

/** One work offer (SHI-337): its terms, what comes next, what the connected account can do and its whole history. */
export function OfferDetail({ communityId, moduleAddress, offerId }: { communityId: number; moduleAddress: Address; offerId: bigint }) {
  const t = getWorkOffersI18n();
  const queryClient = useQueryClient();
  const [historySize, setHistorySize] = useState(HISTORY_PAGE_SIZE);
  const current = useWorkOffersModule(communityId);
  const record = useWorkOfferRecord(communityId, moduleAddress, String(offerId), historySize);
  // The address comes from the link: only a contract of this community gets to show anything to sign. The registry knows
  // the current one; the indexer also the ones the community replaced.
  const isCurrent = sameAddress(moduleAddress, current.address);
  const trusted = isCurrent || record.offer !== null;
  const chain = useOfferState(communityId, moduleAddress, offerId, trusted);

  const state = useMemo(() => withRefusal(chain.state ?? null, record.offer?.cannotTakeAgain), [chain.state, record.offer]);
  const offer = state?.offer ?? (chain.isError && record.offer ? parseOfferDto(record.offer) : null);
  const currency = offer?.currency;
  const currencies = useCurrencies(useMemo(() => (currency ? [currency] : []), [currency]));

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: workOfferKeys.chain(communityId) });
    scheduleIndexerRefresh(queryClient, [[...workOfferKeys.indexer(communityId)]]);
  }
  function retry() {
    void record.refetch();
    void chain.refetch();
  }

  const header = (
    <header className="space-y-2">
      <BackToOffers communityId={communityId} />
      <h1 className="text-2xl font-semibold">{t.detail.title(String(offerId))}</h1>
      {offer ? <p className="text-sm font-medium text-primary">{t.statuses[offer.status]}</p> : null}
    </header>
  );

  if (!offer) {
    let body: ReactNode;
    if (chain.state === null) body = <p>{t.detail.notFound}</p>;
    else if (chain.isError) body = <ReadError text={t.detail.unverified} onRetry={retry} />;
    else if (chain.isLoading || (!trusted && (current.isLoading || record.isLoading))) body = <p role="status">{t.loading}</p>;
    else if (!trusted && (current.isError || record.isError)) body = <ReadError text={t.detail.unverified} onRetry={retry} />;
    else if (!trusted) body = <p>{t.detail.notFound}</p>;
    else body = <p role="status">{t.loading}</p>;
    return (
      <div className="space-y-6">
        {header}
        {body}
      </div>
    );
  }

  const payment = (amount: bigint) => formatPayment(amount, offer.currency, currencies);
  return (
    <div className="space-y-6">
      {header}
      {!state ? <ReadError text={t.detail.chainError} onRetry={retry} /> : null}
      {current.address && !isCurrent ? <p className="text-sm">{t.detail.replacedModule}</p> : null}

      <div className="grid gap-6 md:grid-cols-2">
        <section className="card-tight space-y-3 text-sm" aria-label={t.detail.whatToDo}>
          <h2 className="text-lg font-semibold">{t.detail.whatToDo}</h2>
          <OfferDescription uri={offer.descriptionUri} />
        </section>
        <OfferTerms communityId={communityId} offer={offer} payment={payment(offer.amount)} />
      </div>

      {state ? (
        <>
          <section className="card-tight space-y-2 text-sm" aria-label={t.detail.nextStep} data-testid="next-step">
            <h2 className="text-lg font-semibold">{t.detail.nextStep}</h2>
            <NextSteps offer={offer} steps={nextSteps(offer, state.facts)} />
          </section>
          <section className="card-tight space-y-4" aria-label={t.detail.yourActions}>
            <h2 className="text-lg font-semibold">{t.detail.yourActions}</h2>
            <OfferActions communityId={communityId} state={state} onDone={refresh} />
          </section>
        </>
      ) : null}

      <OfferHistory
        history={record.history}
        isLoading={record.isLoading}
        isError={record.isError}
        payment={payment}
        onMore={record.history && record.history.length >= historySize && historySize < HISTORY_MAX ? () => setHistorySize(HISTORY_MAX) : undefined}
      />
    </div>
  );
}

/** Why the account cannot take the offer again is only in the events, so the indexer says it. */
function withRefusal(state: OfferState | null, refusals: Array<{ account: string; reason: NonNullable<OfferStateViewer["refusal"]> }> | undefined): OfferState | null {
  const viewer = state?.facts.viewer;
  if (!state || !viewer) return state;
  const refusal = refusals?.find((r) => sameAddress(r.account, viewer.address))?.reason;
  return { ...state, facts: { ...state.facts, viewer: { ...viewer, refusal } } };
}
type OfferStateViewer = NonNullable<OfferState["facts"]["viewer"]>;

function NextSteps({ offer, steps }: { offer: WorkOffer; steps: NextStep[] }) {
  const t = getWorkOffersI18n();
  if (steps.length === 0) return <p>{t.detail.closed}</p>;
  return (
    <ul className="space-y-2">
      {steps.map((step) => (
        <li key={step.step}>
          {step.from !== undefined ? `${t.detail.from(formatMoment(step.from))} ` : null}
          <span className="font-medium">{step.who === "funder" && offer.fromTreasury ? t.who.treasuryManager : t.who[step.who]}</span> {t.steps[step.step]}
          {step.until !== undefined ? ` ${t.detail.until(formatMoment(step.until))}` : null}
        </li>
      ))}
    </ul>
  );
}

function OfferTerms({ communityId, offer, payment }: { communityId: number; offer: WorkOffer; payment: string }) {
  const t = getWorkOffersI18n();
  const { address: me } = useAccount();
  const { items } = useValuableActionCatalog(communityId);
  const action = items.find((item) => BigInt(item.actionId) === offer.actionTypeId)?.title ?? `#${offer.actionTypeId}`;
  const rows: Array<[string, ReactNode]> = [
    [t.detail.amount, <strong key="amount">{payment}</strong>],
    [t.detail.paidBy, offer.fromTreasury ? t.treasury : <Account address={offer.funder} me={me} />],
    [t.action, action],
    [t.detail.deliveryPeriod, formatPeriod(offer.deliveryPeriod)],
    [t.detail.reviewPeriod, formatPeriod(offer.reviewPeriod)],
    [
      t.detail.who,
      offer.chosenWorker ? (
        <>
          {t.detail.onlyChosen}: <Account address={offer.chosenWorker} me={me} />
        </>
      ) : (
        t.detail.anyMember
      ),
    ],
  ];
  if (offer.worker) rows.push([t.detail.worker, <Account key="worker" address={offer.worker} me={me} />]);
  if (offer.status === "TAKEN" && offer.deadline) rows.push([t.detail.deadline, formatMoment(offer.deadline)]);
  if (offer.engagementId !== null) {
    rows.push([
      t.detail.engagement,
      <Link key="engagement" className="underline" href={engagementPath(communityId, String(offer.engagementId)) as Route}>
        Engagement {String(offer.engagementId)}
      </Link>,
    ]);
  }
  rows.push([t.detail.arbitrator, <Account key="arbitrator" address={offer.arbitrator} />]);
  return (
    <section className="card-tight space-y-3 text-sm" aria-label={t.detail.terms} data-testid="offer-terms">
      <h2 className="text-lg font-semibold">{t.detail.terms}</h2>
      <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-[auto,1fr]">
        {rows.map(([label, value]) => (
          <div key={label} className="contents">
            <dt className="text-muted-foreground">{label}</dt>
            <dd className="min-w-0 break-words">{value}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

function OfferDescription({ uri }: { uri: string }) {
  const t = getWorkOffersI18n();
  const cid = /^ipfs:\/\/([a-zA-Z0-9]+)$/.exec(uri)?.[1];
  const { data, isLoading } = useIpfsDocument(cid);
  // The URI is written on chain by whoever published: only web and IPFS addresses become links
  const href = evidenceHref(uri);
  if (cid && isLoading) return <p role="status">{t.loading}</p>;
  if (cid && data?.html?.body) {
    const title = "title" in data.data ? data.data.title : undefined;
    return (
      <div className="space-y-2">
        {title ? <h3 className="font-semibold">{title}</h3> : null}
        <article className="prose prose-sm max-w-none break-words dark:prose-invert" dangerouslySetInnerHTML={{ __html: data.html.body }} />
      </div>
    );
  }
  return (
    <div className="space-y-1">
      <p>{cid || !href ? t.detail.descriptionMissing : `${t.detail.externalLink}.`}</p>
      {href ? (
        <a className="break-all underline" href={href} target="_blank" rel="noopener noreferrer">
          {t.detail.openDescription}
        </a>
      ) : (
        <p className="break-all">{uri}</p>
      )}
    </div>
  );
}
