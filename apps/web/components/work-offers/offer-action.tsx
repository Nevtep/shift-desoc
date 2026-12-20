"use client";

import { useId, useState, type ReactNode } from "react";

import { useWriteSurface, type WritePhase } from "../../hooks/useWriteSurface";
import { WriteRejectedError } from "../../lib/admin/write-surface";
import { describeWriteSurface, getWriteSurfaceI18n } from "../../lib/i18n-write-surface";
import { getWorkOffersI18n } from "../../lib/i18n-work-offers";
import { WORK_OFFERS_ABI, offerCall, type OfferActionInput } from "../../lib/work-offers/calls";
import { offerErrorText } from "../../lib/work-offers/errors";
import type { WorkOffer } from "../../lib/work-offers/offer";
import { Button } from "../ui/button";

/** Refused by a field before anything is sent. */
export class FieldProblem extends Error {}

type Props = {
  communityId: number;
  offer: WorkOffer;
  action: OfferActionInput["action"];
  label: string;
  help?: ReactNode;
  /** Fields of the action, inside the form. */
  children?: ReactNode;
  disabled?: boolean;
  secondary?: boolean;
  /** Builds the call when the person sends it; it can store the evidence first. Throws `FieldProblem` for a bad field. */
  build: () => OfferActionInput | Promise<OfferActionInput>;
  onDone: () => void;
};

/**
 * One action of an offer, sent to the offer's own contract. Every call is simulated first, so a change nobody saw yet
 * ends in an explanation and not in a failed transaction.
 */
export function OfferActionForm({ communityId, offer, action, label, help, children, disabled, secondary, build, onDone }: Props) {
  const t = getWorkOffersI18n();
  const ws = getWriteSurfaceI18n();
  const helpId = useId();
  const writer = useWriteSurface({ communityId, target: offer.moduleAddress, abi: WORK_OFFERS_ABI, functionName: action, unrestricted: true });
  const [phase, setPhase] = useState<WritePhase | "preparing" | null>(null);
  const [message, setMessage] = useState<{ kind: "ok" | "note" | "error"; text: string } | null>(null);
  const blocked = writer.surface.kind === "disabled" ? describeWriteSurface(writer.surface, { functionName: label }) : null;

  async function run(event: React.FormEvent) {
    event.preventDefault();
    if (phase !== null) return;
    setMessage(null);
    setPhase("preparing");
    try {
      const { args, valueFrom, valueFromArgs } = offerCall(offer.offerId, await build());
      const { txHash } = await writer.execute(args, { valueFrom, valueFromArgs, waitForReceipt: true, onPhase: setPhase });
      setMessage({ kind: "ok", text: `${t.actions.done} ${txHash}` });
      onDone();
    } catch (error) {
      if (error instanceof WriteRejectedError) setMessage({ kind: "note", text: t.actions.rejected });
      else setMessage({ kind: "error", text: error instanceof FieldProblem ? error.message : offerErrorText(error, t.errors) });
    } finally {
      setPhase(null);
    }
  }

  const progress = phase && { preparing: t.actions.sending, simulating: ws.simulating, awaiting_signature: ws.awaitingSignature, confirming: ws.confirming }[phase];
  return (
    <form className="space-y-3 text-sm" aria-label={label} noValidate onSubmit={(event) => void run(event)}>
      {help ? (
        <div id={helpId} className="space-y-1 text-muted-foreground">
          {help}
        </div>
      ) : null}
      {children}
      <Button type="submit" className="w-full sm:w-auto" variant={secondary ? "secondary" : "primary"} busy={phase !== null} disabled={disabled || blocked !== null} aria-describedby={help ? helpId : undefined}>
        {label}
      </Button>
      {blocked ? <p className="text-xs text-muted-foreground">{blocked}</p> : null}
      {progress ? <p role="status">{progress}</p> : null}
      {message ? (
        <p role={message.kind === "error" ? "alert" : "status"} className={`break-all ${{ ok: "text-green-700", note: "text-muted-foreground", error: "text-red-700" }[message.kind]}`}>
          {message.text}
        </p>
      ) : null}
    </form>
  );
}
