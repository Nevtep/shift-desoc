import Link from "next/link";
import { cookies } from "next/headers";

import { DraftCreateForm } from "../../../components/drafts/draft-create-form";
import { defaultLocale, LOCALE_COOKIE_KEY, sanitizeLocale } from "../../../lib/i18n";
import { getDraftsRequestsI18n } from "../../../lib/i18n-drafts-requests";

export const metadata = {
  title: "Drafts Expert Composer | Shift"
};

export default async function DraftsExpertPage() {
  const cookieStore = await cookies();
  const rawLocale = cookieStore.get(LOCALE_COOKIE_KEY)?.value;
  const t = getDraftsRequestsI18n(rawLocale ? sanitizeLocale(rawLocale) : defaultLocale).pages;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-2">
        <h1 className="text-2xl font-semibold">{t.expertTitle}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t.expertDescription}
        </p>
        <Link className="text-sm underline" href="/drafts">
          {t.backToGuided}
        </Link>
      </header>

      <DraftCreateForm mode="expert" guidedHref="/drafts" />
    </main>
  );
}
