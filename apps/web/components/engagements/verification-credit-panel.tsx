"use client";

import { useState } from "react";

import { useVerificationCredit } from "../../hooks/useVerificationCredit";
import { ENGAGEMENTS_ABI } from "../../lib/engagements/verification-credit";
import { getEngagementsUiI18n } from "../../lib/i18n-engagements-ui";
import { DirectActionButton } from "../admin/direct-action-button";

type Props = { communityId: number; engagementId: number };

/**
 * A juror who voted with the final outcome claims one credit, and anyone closes the verification (SHI-354). Both calls are
 * open on chain, so there is no proposal path. Nothing is offered when the contract cannot be read.
 */
export function VerificationCreditPanel({ communityId, engagementId }: Props) {
  const t = getEngagementsUiI18n().verificationCredit;
  const { engagements, account, state, refetch } = useVerificationCredit(communityId, engagementId);
  // What was done from here, because a node can take a moment to show it. The claim belongs to the wallet that made it.
  const [done, setDone] = useState<readonly string[]>([]);
  const closeKey = `${engagements}:${engagementId}`;
  const claimKey = `${closeKey}:${account}`;
  const finish = (key: string) => () => {
    setDone((keys) => [...keys, key]);
    refetch();
  };
  const call = { communityId, target: engagements, abi: ENGAGEMENTS_ABI, args: [BigInt(engagementId)] };

  if (state === "loading") return <p className="text-sm text-muted-foreground">{t.reading}</p>;
  if (state === "unread") {
    return (
      <section className="space-y-2">
        <h2 className="text-lg font-medium">{t.title}</h2>
        <p className="text-sm text-destructive">{t.unread}</p>
        <button type="button" className="text-xs underline" onClick={refetch}>
          {t.retry}
        </button>
      </section>
    );
  }

  const claimBlock = done.includes(claimKey) ? "alreadyClaimed" : state.claimBlock;
  const closeBlock = !state.final ? t.blocked.notFinal : state.closed || done.includes(closeKey) ? t.alreadyClosed : null;

  return (
    <section className="space-y-3">
      <h2 className="text-lg font-medium">{t.title}</h2>
      <div className="card space-y-2 text-sm">
        {state.reward !== null ? <p className="text-muted-foreground">{t.receives(state.reward)}</p> : null}
        <DirectActionButton key={claimKey} {...call} functionName="claimVerificationCredit" label={t.claim} disabled={claimBlock !== null} onDone={finish(claimKey)} />
        {/* The button itself asks for a wallet */}
        {claimBlock && claimBlock !== "disconnected" ? <p className="text-xs text-muted-foreground">{t.blocked[claimBlock]}</p> : null}
      </div>
      <div className="card space-y-2 text-sm">
        <h3 className="text-base font-semibold">{t.closeTitle}</h3>
        <p className="text-muted-foreground">{t.closeHint}</p>
        <DirectActionButton key={closeKey} {...call} functionName="finalizeVerification" label={t.close} disabled={closeBlock !== null} onDone={finish(closeKey)} />
        {closeBlock ? <p className="text-xs text-muted-foreground">{closeBlock}</p> : null}
      </div>
    </section>
  );
}
