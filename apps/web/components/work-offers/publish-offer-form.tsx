"use client";

import Link from "next/link";
import type { Route } from "next";
import { useQueryClient } from "@tanstack/react-query";
import { useRef, useState, type ReactNode } from "react";
import { erc20Abi, isAddress, type Abi, type Address, type Hex } from "viem";
import { useAccount } from "wagmi";

import { usePrepareTreasuryOffer, usePublishContext, useReadAllowance } from "../../hooks/usePublishOffer";
import { useValuableActionCatalog } from "../../hooks/useValuableActionCatalog";
import { useWorkOffersModule, workOfferKeys } from "../../hooks/useWorkOffers";
import { useWriteSurface } from "../../hooks/useWriteSurface";
import { WriteRejectedError } from "../../lib/admin/write-surface";
import { amountInputError, needsApproval, parseTokenAmount } from "../../lib/economy/amounts";
import { getTreasurySpendI18n } from "../../lib/i18n-treasury-spend";
import { getWorkOffersI18n } from "../../lib/i18n-work-offers";
import { scheduleIndexerRefresh } from "../../lib/indexer-refresh";
import { persistSpendDraft } from "../../lib/treasury/draft";
import { formatAmount } from "../../lib/treasury/format";
import { DELIVERY_DAYS, approveArgs, publishArgs, type PublishTerms } from "../../lib/work-offers/calls";
import { offerDocument, uploadDocument } from "../../lib/work-offers/documents";
import { offerErrorText } from "../../lib/work-offers/errors";
import { offerPath, sameAddress, workOffersPath } from "../../lib/work-offers/offer";
import { PUBLISH_ABI, publishedOfferId, type PublishContext } from "../../lib/work-offers/publish";
import { Button } from "../ui/button";
import { Field } from "../ui/field";
import { CONTROL_CLASS, Input } from "../ui/input";
import { Select } from "../ui/select";
import { BackToOffers, ReadError } from "./offer-text";

/** Publishes a work offer (SHI-337) with the person's own money, or prepares the proposal for the treasury to pay. */
export function PublishOffer({ communityId }: { communityId: number }) {
  const t = getWorkOffersI18n().publish;
  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <BackToOffers communityId={communityId} />
        <h1 className="text-2xl font-semibold">{t.title}</h1>
        <p className="max-w-3xl text-sm text-muted-foreground">{t.intro}</p>
      </header>
      <PublishOfferForm communityId={communityId} />
    </div>
  );
}

export function PublishOfferForm({ communityId }: { communityId: number }) {
  const i18n = getWorkOffersI18n();
  const t = i18n.publish;
  const current = useWorkOffersModule(communityId);
  const { context, isError, isMember, refetch } = usePublishContext(communityId, current.address as Address | undefined);

  // Whatever makes publishing impossible comes before the form, so nobody fills it for nothing
  if (current.isError) return <p role="alert">{i18n.moduleError}</p>;
  if (!current.address && !current.isLoading) return <p>{i18n.moduleMissing}</p>;
  if (context && !context.hasArbitrator) return <p role="alert">{t.noArbitrator}</p>;
  if (context?.paused) return <p role="alert">{t.paused}</p>;
  if (context && context.currencies.length === 0) return <p role="alert">{t.noCurrencies}</p>;
  if (!context && isError) return <ReadError text={t.stateError} onRetry={() => void refetch()} />;
  if (!context || !current.address) return <p role="status">{i18n.loading}</p>;
  return <OfferForm communityId={communityId} moduleAddress={current.address as Address} context={context} isMember={isMember} onPublished={() => void refetch()} />;
}

type Payer = "me" | "treasury";
type Values = { actionId: string; currency: string; amount: string; days: string; worker: string; title: string; body: string };
type Outcome = { kind: "published"; offerId: bigint | null } | { kind: "draft" } | { kind: "note" | "error"; text: string };

type FormProps = { communityId: number; moduleAddress: Address; context: PublishContext; isMember: boolean | null; onPublished: () => void };

function OfferForm({ communityId, moduleAddress, context, isMember, onPublished }: FormProps) {
  const i18n = getWorkOffersI18n();
  const t = i18n.publish;
  const queryClient = useQueryClient();
  const { address: account } = useAccount();
  const catalog = useValuableActionCatalog(communityId);
  const actions = catalog.items.filter((item) => item.isActive);
  const readAllowance = useReadAllowance();
  const treasuryOffer = usePrepareTreasuryOffer(communityId);

  const [chosenPayer, setPayer] = useState<Payer>("me");
  // Only members can pay themselves
  const payer: Payer = isMember === false ? "treasury" : chosenPayer;
  const [values, setValues] = useState<Values>({ actionId: "", currency: context.currencies[0]!.address, amount: "", days: "", worker: "", title: "", body: "" });
  const [touched, setTouched] = useState(false);
  const [progress, setProgress] = useState<string | null>(null);
  const [outcome, setOutcome] = useState<Outcome | null>(null);
  // A retry after a refused signature must not store the same description again
  const stored = useRef<{ key: string; uri: string } | null>(null);

  const currency = context.currencies.find((c) => sameAddress(c.address, values.currency)) ?? context.currencies[0]!;
  const approve = useWriteSurface({ communityId, target: currency.address, abi: erc20Abi as Abi, functionName: "approve", unrestricted: true });
  const publish = useWriteSurface({ communityId, target: moduleAddress, abi: PUBLISH_ABI, functionName: "publish", unrestricted: true });

  const set = (patch: Partial<Values>) => {
    setValues((previous) => ({ ...previous, ...patch }));
    setOutcome(null);
  };
  const treasuryNotGoverned = payer === "treasury" && treasuryOffer.status === "notGoverned";
  const money = (amount: bigint) => formatAmount(amount, currency.decimals, currency.symbol);
  const amount = parseTokenAmount(values.amount, currency.decimals);
  const errors = validate(values, { amount, decimals: currency.decimals, balance: payer === "me" ? currency.balance : null, funder: payer === "me" ? account : undefined });
  const shown = (field: keyof Values) => (touched ? errors[field] : undefined);

  async function storeDescription(): Promise<string> {
    const document = offerDocument({ title: values.title, body: values.body });
    const key = JSON.stringify(document);
    if (stored.current?.key === key) return stored.current.uri;
    setProgress(t.stepUpload);
    const uri = await uploadDocument(document).catch((error) => {
      throw new UploadFailed(i18n.actions.uploadFailed(error instanceof Error ? error.message : String(error)));
    });
    stored.current = { key, uri };
    return uri;
  }

  async function payMyself(terms: Omit<PublishTerms, "descriptionUri">): Promise<Outcome> {
    const descriptionUri = await storeDescription();
    if (needsApproval(await readAllowance(terms.currency, account!, moduleAddress), terms.amount)) {
      setProgress(t.stepApprove);
      await approve.execute(approveArgs(moduleAddress, terms.amount), { waitForReceipt: true });
    }
    setProgress(t.stepPublish);
    const { receipt } = await publish.execute(publishArgs({ ...terms, descriptionUri }), { waitForReceipt: true });
    const logs = (receipt as { logs?: Array<{ address: string; topics: Hex[]; data: Hex }> } | undefined)?.logs ?? [];
    void queryClient.invalidateQueries({ queryKey: workOfferKeys.chain(communityId) });
    scheduleIndexerRefresh(queryClient, [[...workOfferKeys.indexer(communityId)]]);
    onPublished();
    return { kind: "published", offerId: publishedOfferId(logs, moduleAddress) };
  }

  async function proposeTreasury(terms: Omit<PublishTerms, "descriptionUri">): Promise<Outcome> {
    if (treasuryOffer.status !== "ready") return { kind: "error", text: t.treasuryUnavailable };
    setProgress(t.checking);
    const prepared = await treasuryOffer.prepare({
      moduleAddress,
      terms,
      upload: storeDescription,
      summaries: { approve: t.summaryApprove(money(terms.amount)), publish: t.summaryPublish(values.title.trim(), money(terms.amount)) },
    });
    if (!prepared.ok) {
      const reasons = getTreasurySpendI18n().builder.reasons as Record<string, string>;
      return { kind: "error", text: t.blocked(reasons[prepared.code] ?? prepared.code) };
    }
    return persistSpendDraft(communityId, prepared.actions) ? { kind: "draft" } : { kind: "error", text: t.draftFailed };
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (progress !== null) return;
    setTouched(true);
    setOutcome(null);
    if (Object.keys(errors).length > 0 || amount === null) return;
    const worker = values.worker.trim();
    const terms = {
      actionTypeId: BigInt(values.actionId),
      currency: currency.address,
      amount,
      deliveryDays: Number(values.days),
      chosenWorker: worker ? (worker as Address) : null,
    };
    setProgress(i18n.actions.sending);
    try {
      setOutcome(await (payer === "me" ? payMyself(terms) : proposeTreasury(terms)));
    } catch (error) {
      if (error instanceof WriteRejectedError) setOutcome({ kind: "note", text: i18n.actions.rejected });
      else setOutcome({ kind: "error", text: error instanceof UploadFailed ? error.message : offerErrorText(error, i18n.errors) });
    } finally {
      setProgress(null);
    }
  }

  // The same offer must not be published twice by pressing the button again
  if (outcome?.kind === "published") {
    return (
      <div role="status" className="card-tight space-y-3 text-sm">
        <p className="font-medium">{t.published}</p>
        <Link
          className="btn-primary"
          href={(outcome.offerId === null ? workOffersPath(communityId) : offerPath(communityId, moduleAddress, outcome.offerId)) as Route}
        >
          {outcome.offerId === null ? t.viewList : t.view}
        </Link>
      </div>
    );
  }

  return (
    <form className="card-tight space-y-5 text-sm" aria-label={t.title} noValidate onSubmit={(event) => void submit(event)}>
      <fieldset className="space-y-2" disabled={progress !== null}>
        <legend className="font-medium">{t.whoPays}</legend>
        {(["me", "treasury"] as const).map((option) => (
          <label key={option} className="flex items-start gap-2">
            <input
              type="radio"
              name="payer"
              className="mt-1"
              checked={payer === option}
              disabled={option === "me" && isMember === false}
              onChange={() => {
                setPayer(option);
                setOutcome(null);
              }}
            />
            <span>{t[option]}</span>
          </label>
        ))}
        {!account ? <p className="text-muted-foreground">{t.connect}</p> : null}
        {account && isMember === false ? <p className="text-muted-foreground">{t.notMember}</p> : null}
      </fieldset>

      <fieldset className="space-y-5" disabled={progress !== null}>
        <Field label={t.action} hint={t.actionHelp} error={shown("actionId")}>
          {(control) => (
            <Select {...control} value={values.actionId} onChange={(event) => set({ actionId: event.target.value })}>
              <option value="">{t.chooseAction}</option>
              {actions.map((item) => (
                <option key={item.actionId} value={String(item.actionId)}>
                  {item.title}
                </option>
              ))}
            </Select>
          )}
        </Field>
        {catalog.isError ? <p role="alert">{t.actionsError}</p> : null}
        {!catalog.isError && !catalog.isLoading && actions.length === 0 ? <p role="alert">{t.noActions}</p> : null}

        <div className="grid gap-5 sm:grid-cols-2">
          <Field label={t.amount} hint={balanceHint(payer, currency, money)} error={shown("amount")}>
            {(control) => <Input {...control} inputMode="decimal" autoComplete="off" value={values.amount} onChange={(event) => set({ amount: event.target.value })} />}
          </Field>
          <Field label={t.currency}>
            {(control) => (
              <Select {...control} value={currency.address} onChange={(event) => set({ currency: event.target.value })}>
                {context.currencies.map((option) => (
                  <option key={option.address} value={option.address}>
                    {option.symbol ?? option.address}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>

        <Field label={t.deliveryDays} hint={t.deliveryHelp(DELIVERY_DAYS.min, DELIVERY_DAYS.max)} error={shown("days")}>
          {(control) => <Input {...control} inputMode="numeric" autoComplete="off" value={values.days} onChange={(event) => set({ days: event.target.value })} />}
        </Field>
        <Field label={t.worker} hint={t.workerHelp} error={shown("worker")}>
          {(control) => <Input {...control} className="font-mono" placeholder="0x…" autoComplete="off" spellCheck={false} value={values.worker} onChange={(event) => set({ worker: event.target.value })} />}
        </Field>
        <Field label={t.taskTitle} error={shown("title")}>
          {(control) => <Input {...control} value={values.title} onChange={(event) => set({ title: event.target.value })} />}
        </Field>
        <Field label={t.description} hint={t.descriptionHelp} error={shown("body")}>
          {(control) => <textarea {...control} className={`${CONTROL_CLASS} min-h-[160px]`} value={values.body} onChange={(event) => set({ body: event.target.value })} />}
        </Field>
      </fieldset>

      {payer === "me" ? (
        <Notes lines={[t.reviewPeriod, t.twoSignatures]} />
      ) : treasuryNotGoverned ? (
        <p role="alert">{t.treasuryNotGoverned}</p>
      ) : (
        <Notes
          lines={[
            currency.limitsActive === true ? (amount === null ? t.limitDoubleNoAmount : t.limitDouble(money(amount), money(amount * 2n))) : null,
            currency.limitsActive === null ? t.limitUnknown : null,
            t.proposalHelp,
            t.objectInTime,
          ]}
        />
      )}

      <Button type="submit" className="w-full sm:w-auto" busy={progress !== null} disabled={!account || treasuryNotGoverned}>
        {payer === "me" ? t.submitMember : t.submitTreasury}
      </Button>
      {progress ? <p role="status">{progress}</p> : null}
      {outcome?.kind === "draft" ? (
        <div role="status" className="space-y-2">
          <p>{t.draftReady}</p>
          <Link className="btn-primary" href={`/communities/${communityId}/governance/proposals/new?template=treasury_spend` as Route}>
            {t.openComposer}
          </Link>
        </div>
      ) : null}
      {outcome?.kind === "note" ? <p role="status">{outcome.text}</p> : null}
      {outcome?.kind === "error" ? (
        <p role="alert" className="break-words text-red-700">
          {outcome.text}
        </p>
      ) : null}
    </form>
  );
}

class UploadFailed extends Error {}

function Notes({ lines }: { lines: Array<string | null> }): ReactNode {
  return (
    <ul className="list-disc space-y-1 pl-5 text-muted-foreground">
      {lines.filter((line): line is string => line !== null).map((line) => (
        <li key={line}>{line}</li>
      ))}
    </ul>
  );
}

function balanceHint(payer: Payer, currency: PublishContext["currencies"][number], money: (amount: bigint) => string): string | undefined {
  const t = getWorkOffersI18n().publish;
  if (payer === "treasury") return currency.treasuryBalance === null ? undefined : t.treasuryBalance(money(currency.treasuryBalance));
  return currency.balance === null ? undefined : t.balance(money(currency.balance));
}

/** The contract's own conditions, said next to each field before anything is stored or signed. */
function validate(
  values: Values,
  known: { amount: bigint | null; decimals: number; balance: bigint | null; funder?: string }
): Partial<Record<keyof Values, string>> {
  const i18n = getWorkOffersI18n();
  const t = i18n.publish;
  const errors: Partial<Record<keyof Values, string>> = {};
  if (!values.actionId) errors.actionId = t.chooseAction;
  if (known.amount === null) errors.amount = amountInputError(values.amount, known.decimals) === "decimals" ? t.amountDecimals(known.decimals) : t.amountInvalid;
  else if (known.balance !== null && known.amount > known.balance) errors.amount = t.amountBalance;
  const days = /^\d+$/.test(values.days.trim()) ? Number(values.days) : 0;
  if (days < DELIVERY_DAYS.min || days > DELIVERY_DAYS.max) errors.days = i18n.errors.InvalidDeliveryPeriod;
  const worker = values.worker.trim();
  if (worker && (!isAddress(worker, { strict: false }) || /^0x0{40}$/.test(worker))) errors.worker = i18n.actions.invalidAddress;
  else if (worker && sameAddress(worker, known.funder)) errors.worker = i18n.errors.OwnOffer;
  if (!values.title.trim()) errors.title = t.required;
  if (!values.body.trim()) errors.body = t.required;
  return errors;
}
