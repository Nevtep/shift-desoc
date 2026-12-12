import { cookies } from "next/headers";

import { LOCALE_COOKIE_KEY, sanitizeLocale, type AppLocale } from "./i18n";

/** Locale for server components, from the same cookie the client switcher writes. */
export async function getServerLocale(): Promise<AppLocale> {
  const store = await cookies();
  return sanitizeLocale(store.get(LOCALE_COOKIE_KEY)?.value);
}
