"use client";

import Link from "next/link";
import type { Route } from "next";
import { useState, type ReactNode } from "react";
import { formatEther, isAddress, type Address } from "viem";
import { useChainId } from "wagmi";

import { useDeliverable } from "../../hooks/useWorkOffers";
import { getNativeSymbol } from "../../lib/chains/registry";
import { getWorkOffersI18n } from "../../lib/i18n-work-offers";
import { evidenceUri } from "../../lib/work-offers/documents";
import { offerPath, sameAddress, type WorkOffer } from "../../lib/work-offers/offer";
import type { OfferState } from "../../lib/work-offers/read-offer";
import { availableActions, managerToken, takeBlockers, takeWarnings, type ManagerCall, type OfferViewer, type TakeBlocker, type TakeWarning } from "../../lib/work-offers/rules";
import { EngagementSubmitForm } from "../engagements/engagement-submit-form";
import { CONTROL_CLASS, Input } from "../ui/input";
import { Field } from "../ui/field";
import { Select } from "../ui/select";
import { FieldProblem, OfferActionForm } from "./offer-action";
import { Account, ReadError, formatMoment, formatPeriod } from "./offer-text";

type Common = { communityId: number; offer: WorkOffer; onDone: () => void };

/** What the connected account can do now. Only what the contract would accept is shown. */
export function OfferActions({ communityId, state, onDone }: { communityId: number; state: OfferState; onDone: () => void }) {
  const t = getWorkOffersI18n();
  const { offer, facts, permitsUnknown } = state;
  const { viewer } = facts;
  if (!viewer) return <p className="text-sm">{t.detail.connect}</p>;

  const actions = availableActions(offer, facts);
  const can = (action: (typeof actions)[number]) => actions.includes(action);
  const common = { communityId, offer, onDone };
  const token = (call: ManagerCall) => managerToken(offer, viewer, call) ?? 0n;
  const blockers = offer.status === "OPEN" ? takeBlockers(offer, facts) : [];
  // With an action to show, "it is your own offer" explains nothing
  const showBlockers = blockers.length > 0 && !(actions.length > 0 && blockers.every((b) => b.reason === "ownOffer"));

  return (
    <div className="space-y-6">
      {showBlockers ? <TakeBlockers communityId={communityId} offer={offer} blockers={blockers} /> : null}
      {can("take") ? <TakeAction {...common} state={state} /> : null}
      {can("deliver") ? <DeliverAction {...common} worker={viewer.address} /> : null}
      {can("startReview") ? (
        <OfferActionForm
          {...common}
          action="startReview"
          label={t.actions.startReview}
          help={<p>{facts.jury.phase === "final" && facts.jury.approved ? t.actions.startReviewApproved : t.actions.startReviewRejected}</p>}
          build={() => ({ action: "startReview" })}
        />
      ) : null}

      <ManagedAs offer={offer} viewer={viewer} actions={actions} />
      {can("accept") ? (
        <OfferActionForm {...common} action="accept" label={t.actions.accept} help={<p>{t.actions.acceptHelp}</p>} build={() => ({ action: "accept", token: token("accept") })} />
      ) : null}
      {can("object") ? (
        <EvidenceAction {...common} action="object" help={<ArbitratorHelp intro={t.actions.objectHelp} silence={t.actions.silentApproved} fee={state.fee} />} toInput={(uri) => ({ action: "object", uri, token: token("object") })} />
      ) : null}
      {can("disputeRejection") ? (
        <EvidenceAction
          {...common}
          action="disputeRejection"
          help={<ArbitratorHelp intro={t.actions.disputeRejectionHelp} silence={t.actions.silentRejected} fee={state.fee} />}
          toInput={(uri) => ({ action: "disputeRejection", uri })}
        />
      ) : null}
      {can("submitEvidence") ? (
        <EvidenceAction
          {...common}
          action="submitEvidence"
          help={<p>{offer.approved ? t.actions.silentApproved : t.actions.silentRejected}</p>}
          toInput={(uri) => ({ action: "submitEvidence", uri, token: token("submitEvidence") })}
        />
      ) : null}
      {can("settle") ? <OfferActionForm {...common} action="settle" label={t.actions.settle} build={() => ({ action: "settle" })} /> : null}
      {can("reopen") ? <OfferActionForm {...common} action="reopen" label={t.actions.reopen} help={<p>{t.actions.reopenHelp}</p>} build={() => ({ action: "reopen" })} /> : null}
      {can("chooseWorker") ? <ChooseWorkerAction {...common} me={viewer.address} token={token("chooseWorker")} /> : null}
      {can("giveBack") ? (
        <OfferActionForm {...common} secondary action="giveBack" label={t.actions.giveBack} help={<p>{t.actions.giveBackHelp}</p>} build={() => ({ action: "giveBack" })} />
      ) : null}
      {can("cancel") ? (
        <OfferActionForm {...common} secondary action="cancel" label={t.actions.cancel} help={<p>{t.actions.cancelHelp}</p>} build={() => ({ action: "cancel", token: token("cancel") })} />
      ) : null}

      {permitsUnknown ? <p className="text-sm text-amber-700">{t.detail.permitsUnknown}</p> : null}
      {actions.length === 0 && !showBlockers ? <p className="text-sm">{t.detail.noActions}</p> : null}
    </div>
  );
}

/** On a treasury offer, what gives this account the right to act. */
function ManagedAs({ offer, viewer, actions }: { offer: WorkOffer; viewer: OfferViewer; actions: readonly string[] }) {
  const t = getWorkOffersI18n().detail;
  if (!offer.fromTreasury) return null;
  const tokens = Object.entries(viewer.permits).filter(([call]) => actions.includes(call) && managerToken(offer, viewer, call as ManagerCall) !== null);
  if (tokens.length === 0) return null;
  const used = [...new Set(tokens.map(([, token]) => token))];
  return (
    <div className="text-sm text-muted-foreground">
      {used.map((token) => (
        <p key={String(token)}>{token === 0n ? t.asAuthority : t.withPosition(String(token))}</p>
      ))}
    </div>
  );
}

function TakeBlockers({ communityId, offer, blockers }: { communityId: number; offer: WorkOffer; blockers: TakeBlocker[] }) {
  const t = getWorkOffersI18n().blockers;
  const text = (blocker: TakeBlocker): ReactNode => {
    switch (blocker.reason) {
      case "notChosen":
        return <span title={blocker.chosen}>{t.notChosen(`${blocker.chosen.slice(0, 6)}…${blocker.chosen.slice(-4)}`)}</span>;
      case "cannotTakeAgain":
        return blocker.why ? t[blocker.why] : t.before;
      case "holdsTask":
        return (
          <>
            {t.holdsTask}{" "}
            <Link className="underline" href={offerPath(communityId, offer.moduleAddress, blocker.offerId) as Route}>
              {t.holdsTaskLink}
            </Link>
          </>
        );
      default:
        return t[blocker.reason];
    }
  };
  return (
    <div className="space-y-1 text-sm" data-testid="take-blockers">
      <h3 className="font-semibold">{t.title}</h3>
      <ul className="list-disc space-y-1 pl-5">
        {blockers.map((blocker) => (
          <li key={blocker.reason}>{text(blocker)}</li>
        ))}
      </ul>
    </div>
  );
}

function TakeAction({ communityId, offer, onDone, state }: Common & { state: OfferState }) {
  const t = getWorkOffersI18n();
  const [accepted, setAccepted] = useState(false);
  const warnings = state.action ? takeWarnings(offer, state.facts.now, state.action) : null;
  const text = (warning: TakeWarning): string => {
    switch (warning.kind) {
      case "cooldown":
        return (warning.pastDeadline ? t.warnings.cooldownPast : t.warnings.cooldown)(formatMoment(warning.until));
      case "openLimit":
        return t.warnings.openLimit(warning.open, warning.max);
      case "fewVerifiers":
        return t.warnings.fewVerifiers(warning.needed, warning.available);
      default:
        return t.warnings.inactiveAction;
    }
  };
  const risky = (warnings?.length ?? 0) > 0;
  return (
    <OfferActionForm
      communityId={communityId}
      offer={offer}
      onDone={onDone}
      action="take"
      label={t.actions.take}
      help={<p>{t.actions.takeHelp(formatPeriod(offer.deliveryPeriod))}</p>}
      disabled={risky && !accepted}
      build={() => ({ action: "take" })}
    >
      {warnings === null ? <p className="text-amber-700">{t.warnings.unread}</p> : null}
      {risky ? (
        <div className="space-y-2 rounded-xl border border-amber-500/60 p-3" data-testid="take-warnings">
          <h3 className="font-semibold">{t.warnings.title}</h3>
          <ul className="list-disc space-y-1 pl-5">
            {warnings!.map((warning) => (
              <li key={warning.kind}>{text(warning)}</li>
            ))}
          </ul>
          <label className="flex items-start gap-2">
            <input type="checkbox" className="mt-1" checked={accepted} onChange={(event) => setAccepted(event.target.checked)} />
            <span>{t.warnings.confirm}</span>
          </label>
        </div>
      ) : null}
    </OfferActionForm>
  );
}

function DeliverAction({ communityId, offer, onDone, worker }: Common & { worker: Address }) {
  const t = getWorkOffersI18n().actions;
  const { engagements, isLoading, isError, refetch } = useDeliverable(communityId, offer, worker);
  const [picked, setPicked] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const chosen = engagements?.find((e) => String(e.engagementId) === picked) ?? engagements?.[0];
  return (
    <section className="space-y-4 text-sm" aria-label={t.deliverTitle}>
      <div className="space-y-1">
        <h3 className="font-semibold">{t.deliverTitle}</h3>
        <p className="text-muted-foreground">{t.deliverHelp}</p>
      </div>
      <div className="space-y-2">
        <h4 className="font-medium">{t.deliverStep1}</h4>
        {submitting ? (
          <EngagementSubmitForm fixed={{ communityId, typeId: Number(offer.actionTypeId), engagements: offer.engagements, onSubmitted: () => void refetch() }} />
        ) : (
          <button type="button" className="btn-outline-pill w-full sm:w-auto" onClick={() => setSubmitting(true)}>
            {t.deliverStep1Open}
          </button>
        )}
      </div>
      <div className="space-y-2">
        <h4 className="font-medium">{t.deliverStep2}</h4>
        {isLoading ? <p>{getWorkOffersI18n().loading}</p> : null}
        {isError ? <ReadError text={t.deliverError} onRetry={() => void refetch()} /> : null}
        {engagements && !chosen ? (
          <p>
            {t.deliverNone}{" "}
            <button type="button" className="underline" onClick={() => void refetch()}>
              {t.deliverReload}
            </button>
          </p>
        ) : null}
        {chosen ? (
          <OfferActionForm communityId={communityId} offer={offer} onDone={onDone} action="deliver" label={t.deliver} build={() => ({ action: "deliver", engagementId: chosen.engagementId })}>
            <Field label={t.deliverChoose}>
              {(control) => (
                <Select {...control} value={String(chosen.engagementId)} onChange={(event) => setPicked(event.target.value)}>
                  {engagements!.map((e) => (
                    <option key={String(e.engagementId)} value={String(e.engagementId)}>
                      {t.engagementOption(String(e.engagementId), t.engagementStatuses[e.status])}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
          </OfferActionForm>
        ) : null}
      </div>
    </section>
  );
}

function ArbitratorHelp({ intro, silence, fee }: { intro: string; silence: string; fee: bigint | null }) {
  const t = getWorkOffersI18n().actions;
  const chainId = useChainId();
  return (
    <>
      <p>{intro}</p>
      <p>
        {t.feePayer} {fee === null ? t.feeUnknown : t.fee(`${formatEther(fee)} ${getNativeSymbol(chainId)}`)}
      </p>
      <p>{silence}</p>
    </>
  );
}

type EvidenceProps = Common & {
  action: "object" | "disputeRejection" | "submitEvidence";
  help: ReactNode;
  toInput: (uri: string) => Parameters<typeof OfferActionForm>[0]["build"] extends () => infer R ? Awaited<R> : never;
};

function EvidenceAction({ communityId, offer, onDone, action, help, toInput }: EvidenceProps) {
  const t = getWorkOffersI18n().actions;
  const [text, setText] = useState("");
  // A retry after a refused signature must not store the same text again
  const [stored, setStored] = useState<{ text: string; uri: string } | null>(null);

  async function build() {
    if (!text.trim()) throw new FieldProblem(t.evidenceRequired);
    if (stored?.text === text) return toInput(stored.uri);
    const uri = await evidenceUri(text).catch((error) => {
      throw new FieldProblem(t.uploadFailed(error instanceof Error ? error.message : String(error)));
    });
    setStored({ text, uri });
    return toInput(uri);
  }

  return (
    <OfferActionForm communityId={communityId} offer={offer} onDone={onDone} action={action} label={t[action]} help={help} build={build}>
      <Field label={t.evidence} hint={t.evidenceHelp}>
        {(control) => <textarea {...control} className={`${CONTROL_CLASS} min-h-[100px]`} value={text} onChange={(event) => setText(event.target.value)} />}
      </Field>
    </OfferActionForm>
  );
}

function ChooseWorkerAction({ communityId, offer, onDone, me, token }: Common & { me: Address; token: bigint }) {
  const t = getWorkOffersI18n().actions;
  const [worker, setWorker] = useState("");
  return (
    <OfferActionForm
      communityId={communityId}
      offer={offer}
      onDone={onDone}
      secondary
      action="chooseWorker"
      label={t.chooseWorker}
      help={
        <>
          <p>{t.chooseWorkerHelp}</p>
          {offer.chosenWorker ? (
            <p>
              <Account address={offer.chosenWorker} me={me} />
            </p>
          ) : null}
        </>
      }
      build={() => {
        const value = worker.trim();
        if (!value) return { action: "chooseWorker", worker: null, token };
        if (!isAddress(value, { strict: false })) throw new FieldProblem(t.invalidAddress);
        if (sameAddress(value, offer.funder)) throw new FieldProblem(t.workerIsFunder);
        if (sameAddress(value, me)) throw new FieldProblem(t.workerIsYou);
        return { action: "chooseWorker", worker: value, token };
      }}
    >
      <Field label={t.worker} hint={t.workerHint}>
        {(control) => <Input {...control} className="font-mono" placeholder="0x…" autoComplete="off" spellCheck={false} value={worker} onChange={(event) => setWorker(event.target.value)} />}
      </Field>
    </OfferActionForm>
  );
}
