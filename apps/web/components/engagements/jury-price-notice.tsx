"use client";

import Link from "next/link";
import type { Route } from "next";

import { useNativeCurrency, type JuryDraw } from "../../hooks/useJuryDraw";
import { formatNative, type DrawAssessment } from "../../lib/engagements/jury-draw";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { communityVerifiersPath } from "../../lib/verifiers/roster";

/** Nothing is sent unless the price was read and nothing stops the draw. */
export const canRequestJury = (jury: JuryDraw): boolean => jury.state === "idle" || (jury.state === "read" && jury.draw.ok);

/** What choosing the jury costs before signing, or why it cannot be requested. */
export function JuryPriceNotice({ communityId, jury, appeal = false }: { communityId: number; jury: JuryDraw; appeal?: boolean }) {
  const t = getEngagementsUiI18n().juryPrice;
  const currency = useNativeCurrency();
  if (jury.state === "idle") return null;

  const blocked = jury.state === "read" && !jury.draw.ok;
  return (
    <section aria-label={t.title} aria-live="polite" className={`card-tight space-y-1 text-sm ${blocked ? "border-destructive/25" : ""}`}>
      <h4 className="font-medium">{t.title}</h4>
      {jury.state === "loading" ? <p className="text-muted-foreground">{t.loading}</p> : null}
      {jury.state === "unread" ? (
        <p className="text-destructive">
          {t.unread}{" "}
          <button type="button" className="underline" onClick={jury.retry}>
            {t.retry}
          </button>
        </p>
      ) : null}
      {jury.state === "read" ? <Assessment communityId={communityId} draw={jury.draw} appeal={appeal} amount={(wei) => formatNative(wei, currency)} /> : null}
    </section>
  );
}

function Assessment({ communityId, draw, appeal, amount }: { communityId: number; draw: DrawAssessment; appeal: boolean; amount: (wei: bigint) => string }) {
  const t = getEngagementsUiI18n().juryPrice;
  if (draw.ok || draw.reason === "lowBalance") {
    return (
      <>
        <p>{t.price(amount(draw.price))}</p>
        <p className="text-muted-foreground">{t.payment(amount(draw.payment))}</p>
        {draw.ok ? null : <p className="text-destructive">{t.lowBalance(amount(draw.payment))}</p>}
      </>
    );
  }
  switch (draw.reason) {
    case "fewVerifiers":
      return (
        <p className="text-destructive">
          {(appeal ? t.fewAppealVerifiers : t.fewVerifiers)(draw.needed, draw.available)}{" "}
          <Link className="underline" href={communityVerifiersPath(communityId) as Route}>
            {t.seeVerifiers}
          </Link>
        </p>
      );
    case "tooManyVerifiers":
      return <p className="text-destructive">{t.tooManyVerifiers(draw.count, draw.max)}</p>;
    case "panelTooBig":
      return <p className="text-destructive">{t.panelTooBig(draw.panelSize)}</p>;
    default:
      return <p className="text-destructive">{t[draw.reason]}</p>;
  }
}
