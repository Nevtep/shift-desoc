import { cookies } from "next/headers";

import { DraftDetail } from "../../../components/drafts/draft-detail";
import { defaultLocale, LOCALE_COOKIE_KEY, sanitizeLocale } from "../../../lib/i18n";
import { getDraftsRequestsI18n } from "../../../lib/i18n-drafts-requests";

export const metadata = {
  title: "Draft Detail | Shift"
};

type PageProps = {
  params: Promise<{
    draftId: string;
  }>;
};

export default async function DraftDetailPage({ params }: PageProps) {
  const { draftId } = await params;
  const cookieStore = await cookies();
  const rawLocale = cookieStore.get(LOCALE_COOKIE_KEY)?.value;
  const t = getDraftsRequestsI18n(rawLocale ? sanitizeLocale(rawLocale) : defaultLocale).pages;
  const safeDraftId = (() => {
    try {
      return decodeURIComponent(draftId);
    } catch {
      return draftId;
    }
  })();
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-6 py-10">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{t.draftEyebrow}</p>
        <h1 className="text-3xl font-semibold">{t.draftHeading(safeDraftId)}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t.draftDescription}
        </p>
      </header>
      <DraftDetail draftId={safeDraftId} />
    </main>
  );
}
