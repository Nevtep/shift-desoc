import { cookies } from "next/headers";

import { RequestDetail } from "../../../components/requests/request-detail";
import { getDraftsRequestsI18n } from "../../../lib/i18n-drafts-requests";
import { defaultLocale, LOCALE_COOKIE_KEY, sanitizeLocale } from "../../../lib/i18n";

export const metadata = {
  title: "Request Detail | Shift"
};

type PageProps = {
  params: Promise<{
    requestId: string;
  }>;
};

export default async function RequestDetailPage({ params }: PageProps) {
  const { requestId } = await params;
  const cookieStore = await cookies();
  const rawLocale = cookieStore.get(LOCALE_COOKIE_KEY)?.value;
  const t = getDraftsRequestsI18n(rawLocale ? sanitizeLocale(rawLocale) : defaultLocale).pages;
  const safeRequestId = (() => {
    try {
      return decodeURIComponent(requestId);
    } catch {
      return requestId;
    }
  })();
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{t.requestEyebrow}</p>
        <h1 className="text-3xl font-semibold">{t.requestHeading(safeRequestId)}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t.requestDescription}
        </p>
      </header>
      <section className="space-y-6">
        <RequestDetail requestId={safeRequestId} />
      </section>
    </main>
  );
}
