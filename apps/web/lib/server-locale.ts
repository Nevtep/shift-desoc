import { cookies } from "next/headers";

import { LOCALE_COOKIE_KEY, defaultLocale, sanitizeLocale, type AppLocale } from "./i18n";

/** Locale for server components, from the same cookie the client switcher writes. */
export async function getServerLocale(): Promise<AppLocale> {
  const store = await cookies();
  const raw = store.get(LOCALE_COOKIE_KEY)?.value;
  // No cookie: use the configured default, exactly like the client (resolveLocaleFromCookieString).
  return raw ? sanitizeLocale(raw) : defaultLocale;
}
