"use client";

import Link from "next/link";
import type { Route } from "next";

import { getClientLocale } from "../../lib/i18n";
import { getWorkOffersI18n } from "../../lib/i18n-work-offers";
import type { TokenMeta } from "../../lib/treasury/token-meta";
import { formatAmount, formatTimestamp, shortAddress } from "../../lib/treasury/format";
import { workOffersPath } from "../../lib/work-offers/offer";

const DAY = 86_400;

export const formatMoment = (seconds: number): string => formatTimestamp(seconds, getClientLocale());

/** A period in days, rounded to at most one decimal. */
export const formatPeriod = (seconds: number): string => getWorkOffersI18n().days(Math.round((seconds / DAY) * 10) / 10);

export const formatPayment = (amount: bigint, currency: string, currencies: Record<string, TokenMeta>): string => {
  const meta = currencies[currency.toLowerCase()];
  return formatAmount(amount, meta?.decimals ?? null, meta?.symbol ?? shortAddress(currency));
};

/** An account: short on screen, complete for whoever needs to check it. */
export function Account({ address, me }: { address: string; me?: string }) {
  return (
    <span title={address}>
      <code className="text-xs">{shortAddress(address)}</code>
      {me && me.toLowerCase() === address.toLowerCase() ? ` (${getWorkOffersI18n().you})` : null}
    </span>
  );
}

export function BackToOffers({ communityId }: { communityId: number }) {
  return (
    <Link className="text-sm underline" href={workOffersPath(communityId) as Route}>
      ← {getWorkOffersI18n().back}
    </Link>
  );
}

/** A failed read, with a way to try again. */
export function ReadError({ text, onRetry }: { text: string; onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-3 text-sm text-red-700">
      <p>{text}</p>
      <button type="button" className="underline" onClick={onRetry}>
        {getWorkOffersI18n().retry}
      </button>
    </div>
  );
}
