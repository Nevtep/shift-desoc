"use client";

import Link from "next/link";
import type { Route } from "next";
import { useMemo, useState } from "react";
import { useAccount } from "wagmi";

import { useValuableActionCatalog } from "../../hooks/useValuableActionCatalog";
import { OFFERS_PAGE_SIZE, useCurrencies, useMyTask, useWorkOfferList, useWorkOffersModule } from "../../hooks/useWorkOffers";
import { getWorkOffersI18n } from "../../lib/i18n-work-offers";
import type { TokenMeta } from "../../lib/treasury/token-meta";
import { OFFER_STATUSES, offerPath, parseOfferDto, workOffersPath, type OfferStatus, type WorkOffer } from "../../lib/work-offers/offer";
import { Field } from "../ui/field";
import { Select } from "../ui/select";
import { Account, ReadError, formatMoment, formatPayment, formatPeriod } from "./offer-text";

type Show = "everyone" | "funded" | "working";

/** Every work offer of a community, with filters, and the connected account's own task (SHI-337). */
export function OffersPanel({ communityId }: { communityId: number }) {
  const t = getWorkOffersI18n();
  const { address } = useAccount();
  const current = useWorkOffersModule(communityId);
  const [status, setStatus] = useState<OfferStatus | "">("");
  const [show, setShow] = useState<Show>("everyone");
  const [offset, setOffset] = useState(0);
  const mine = address?.toLowerCase();
  // Disconnecting while looking at one's own offers goes back to all of them
  const shown: Show = mine ? show : "everyone";
  const { offers, hasMore, isLoading, isError, refetch } = useWorkOfferList(communityId, {
    status: status || undefined,
    funder: shown === "funded" ? mine : undefined,
    worker: shown === "working" ? mine : undefined,
    offset,
  });
  const rows = useMemo(() => (offers ?? []).map(parseOfferDto).filter((offer): offer is WorkOffer => offer !== null), [offers]);
  const currencies = useCurrencies(useMemo(() => rows.map((offer) => offer.currency), [rows]));
  const { items } = useValuableActionCatalog(communityId);
  const filtered = status !== "" || shown !== "everyone";

  // A community without the module can still have offers of one it removed, so the list stays
  const missing = !current.address && !current.isLoading && !current.isError;
  if (missing && offers?.length === 0 && !filtered && offset === 0) {
    return (
      <div className="space-y-6">
        <PanelHeader />
        <p>{t.moduleMissing}</p>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <PanelHeader publishHref={current.address ? `${workOffersPath(communityId)}/new` : undefined} />
      {current.isError ? <p role="alert">{t.moduleError}</p> : null}
      {missing ? <p>{t.moduleMissing}</p> : <MyTask communityId={communityId} />}

      <section className="space-y-4" aria-label={t.list.filters}>
        <div className="grid gap-3 sm:grid-cols-2">
          <Field label={t.list.status}>
            {(control) => (
              <Select
                {...control}
                value={status}
                onChange={(event) => {
                  setStatus(event.target.value as OfferStatus | "");
                  setOffset(0);
                }}
              >
                <option value="">{t.list.anyStatus}</option>
                {OFFER_STATUSES.filter((s) => s !== "NONE").map((s) => (
                  <option key={s} value={s}>
                    {t.statuses[s]}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <Field label={t.list.show} hint={mine ? undefined : t.list.connectForMine}>
            {(control) => (
              <Select
                {...control}
                value={shown}
                disabled={!mine}
                onChange={(event) => {
                  setShow(event.target.value as Show);
                  setOffset(0);
                }}
              >
                <option value="everyone">{t.list.everyone}</option>
                <option value="funded">{t.list.funded}</option>
                <option value="working">{t.list.working}</option>
              </Select>
            )}
          </Field>
        </div>

        {isLoading ? <p role="status">{t.loading}</p> : null}
        {isError ? <ReadError text={t.indexerError} onRetry={() => void refetch()} /> : null}
        {offers?.length === 0 ? <p>{filtered || offset > 0 ? t.list.emptyFiltered : t.list.empty}</p> : null}
        {rows.length > 0 ? (
          <ul className="grid gap-4 md:grid-cols-2" aria-label={t.title}>
            {rows.map((offer) => (
              <OfferCard
                key={`${offer.moduleAddress}:${offer.offerId}`}
                communityId={communityId}
                offer={offer}
                action={items.find((item) => BigInt(item.actionId) === offer.actionTypeId)?.title ?? `${t.action} #${offer.actionTypeId}`}
                currencies={currencies}
                me={mine}
              />
            ))}
          </ul>
        ) : null}
        {offset > 0 || hasMore ? (
          <div className="flex flex-wrap gap-3">
            <button type="button" className="btn-outline-pill" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - OFFERS_PAGE_SIZE))}>
              {t.list.previous}
            </button>
            <button type="button" className="btn-outline-pill" disabled={!hasMore} onClick={() => setOffset(offset + OFFERS_PAGE_SIZE)}>
              {t.list.next}
            </button>
          </div>
        ) : null}
        <p className="text-xs text-muted-foreground">{t.list.updating}</p>
      </section>
    </div>
  );
}

function PanelHeader({ publishHref }: { publishHref?: string }) {
  const t = getWorkOffersI18n();
  return (
    <header className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0 space-y-1">
        <h1 className="text-2xl font-semibold">{t.title}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t.subtitle}</p>
      </div>
      {publishHref ? (
        <Link className="btn-primary" href={publishHref as Route}>
          {t.list.publish}
        </Link>
      ) : null}
    </header>
  );
}

function OfferCard({ communityId, offer, action, currencies, me }: { communityId: number; offer: WorkOffer; action: string; currencies: Record<string, TokenMeta>; me?: string }) {
  const t = getWorkOffersI18n();
  return (
    <li className="card-tight flex flex-col gap-2 text-sm">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <strong className="text-lg">{formatPayment(offer.amount, offer.currency, currencies)}</strong>
        <span className="text-primary">{t.statuses[offer.status]}</span>
      </div>
      <p className="break-words">{action}</p>
      <p className="text-muted-foreground">
        {t.list.paidBy}: {offer.fromTreasury ? t.treasury : <Account address={offer.funder} me={me} />}
      </p>
      {offer.status === "OPEN" ? (
        <p className="text-muted-foreground">
          {t.list.deliverIn}: {formatPeriod(offer.deliveryPeriod)}
        </p>
      ) : null}
      {offer.status === "OPEN" && offer.chosenWorker ? (
        <p className="text-muted-foreground">
          {t.list.reservedFor}: <Account address={offer.chosenWorker} me={me} />
        </p>
      ) : null}
      {offer.status === "TAKEN" && offer.deadline ? (
        <p className="text-muted-foreground">
          {t.list.deadline}: {formatMoment(offer.deadline)}
        </p>
      ) : null}
      {(offer.status === "REVIEW" || offer.status === "REJECTED") && offer.reviewEnds ? (
        <p className="text-muted-foreground">
          {t.list.reviewEnds}: {formatMoment(offer.reviewEnds)}
        </p>
      ) : null}
      <Link className="mt-auto underline" href={offerPath(communityId, offer.moduleAddress, offer.offerId) as Route}>
        {t.list.open(String(offer.offerId))}
      </Link>
    </li>
  );
}

function MyTask({ communityId }: { communityId: number }) {
  const t = getWorkOffersI18n();
  const { tasks, connected, isLoading, isError } = useMyTask(communityId);
  return (
    <section className="card-tight space-y-2 text-sm" aria-label={t.myTask.title}>
      <h2 className="text-lg font-semibold">{t.myTask.title}</h2>
      {!connected ? <p>{t.myTask.connect}</p> : null}
      {connected && isLoading && tasks.length === 0 ? <p role="status">{t.loading}</p> : null}
      {connected && isError ? <p role="alert">{t.myTask.error}</p> : null}
      {connected && !isLoading && !isError && tasks.length === 0 ? <p>{t.myTask.none}</p> : null}
      {tasks.map((task) => (
        <div key={`${task.moduleAddress}:${task.offerId}`} className="flex flex-wrap items-center justify-between gap-3">
          <p>
            <strong>{t.myTask.task(String(task.offerId))}.</strong>{" "}
            {task.deadline === null ? null : (task.now > task.deadline ? t.myTask.late : t.myTask.deliverBy)(formatMoment(task.deadline))}
          </p>
          <Link className="btn-primary" href={offerPath(communityId, task.moduleAddress, task.offerId) as Route}>
            {t.myTask.open}
          </Link>
        </div>
      ))}
    </section>
  );
}
