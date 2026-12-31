import type { Metadata } from "next";
import { cookies } from "next/headers";

import { LOCALE_COOKIE_KEY, sanitizeLocale } from "../i18n";
import { getWorkOffersI18n, type WorkOffersI18n } from "../i18n-work-offers";

/** Page metadata in the visitor's language. */
export async function workOffersMetadata(title: (t: WorkOffersI18n) => string): Promise<Metadata> {
  const locale = sanitizeLocale((await cookies()).get(LOCALE_COOKIE_KEY)?.value);
  return { title: title(getWorkOffersI18n(locale)) };
}

export function parseCommunityId(raw: string): number {
  const id = Number(raw);
  return Number.isSafeInteger(id) && id > 0 ? id : 0;
}
