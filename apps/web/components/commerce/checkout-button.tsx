"use client";

import { formatUnits } from "viem";

import { useCheckout } from "../../hooks/useCheckout";
import { Button } from "../ui/button";
import { getCheckoutI18n } from "../../lib/i18n-commerce-checkout";
import { getWriteSurfaceI18n } from "../../lib/i18n-write-surface";

type Props = { communityId: number; offerId: string; price: bigint; params?: `0x${string}` };

/** One-transaction mint+pay purchase of an offer from a wallet that holds only USDC (SHI-291). */
export function CheckoutButton({ communityId, offerId, price, params }: Props) {
  const t = getCheckoutI18n();
  const ws = getWriteSurfaceI18n();
  const c = useCheckout({ communityId, offerId, price, params });
  const id = `checkout-${offerId}`;

  if (c.readError) {
    return (
      <p role="alert" className="text-sm">
        {t.unavailable}
      </p>
    );
  }
  if (!c.ready) {
    return (
      <p className="text-sm" role="status">
        {t.loading}
      </p>
    );
  }

  const decimals = c.decimals;
  const fmt = (v: bigint) => (decimals === null ? v.toString() : formatUnits(v, decimals));
  const blocked = c.plan.blocked;
  const busy = c.status.kind === "approving" || c.status.kind === "simulating" || c.status.kind === "awaiting_signature" || c.status.kind === "sending";
  const approveFirst = c.plan.needsApproval && !c.batching;
  const label = approveFirst ? t.approve : c.plan.needsApproval && c.batching ? t.buyBatch : t.buy;
  const steps = c.plan.needsApproval ? (c.batching ? t.stepsBatch : t.stepsApprove) : t.stepsDirect;

  return (
    <div className="space-y-1 text-sm" data-testid={id}>
      <p data-testid="checkout-pay">
        {t.youPay}: {fmt(c.plan.usdcToMove)}
      </p>
      <p data-testid="checkout-mint">
        {t.youMint}: {fmt(c.plan.mintedTokens)} {c.symbol}
      </p>
      {c.usdcBalance !== null ? (
        <p>
          {t.balance}: {fmt(c.usdcBalance)}
        </p>
      ) : null}
      <p>{steps}</p>
      <Button disabled={blocked !== null || busy} aria-describedby={blocked ? `${id}-reason` : undefined} onClick={() => void (approveFirst ? c.approve() : c.buy())}>
        {label}
      </Button>
      {blocked ? (
        <p id={`${id}-reason`} data-testid={`${id}-reason`}>
          {t.blocked[blocked]}
        </p>
      ) : null}
      {c.status.kind === "simulating" ? <p role="status">{t.simulating}</p> : null}
      {c.status.kind === "awaiting_signature" ? <p role="status">{ws.awaitingSignature}</p> : null}
      {c.status.kind === "sending" ? <p role="status">{t.submitted}</p> : null}
      {c.status.kind === "done" ? <p role="status">{t.done}</p> : null}
      {c.status.kind === "error" ? <p role="alert">{t.errors[c.status.key]}</p> : null}
    </div>
  );
}
