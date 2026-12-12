import { cookies } from "next/headers";

import { getManagerCapabilityMetadata } from "../../../../lib/community-overview/availability";
import { MANAGER_CAPABILITY_ROUTE_KEYS } from "../../../../lib/community-overview/routes";
import { defaultLocale, LOCALE_COOKIE_KEY, sanitizeLocale } from "../../../../lib/i18n";
import { getDraftsRequestsI18n } from "../../../../lib/i18n-drafts-requests";

export const metadata = {
  title: "Offer Detail (Coming Soon) | Shift"
};

type PageProps = {
  params: Promise<{
    offerId: string;
  }>;
};

export default async function OfferDetailPage({ params }: PageProps) {
  const { offerId } = await params;
  const cookieStore = await cookies();
  const rawLocale = cookieStore.get(LOCALE_COOKIE_KEY)?.value;
  const t = getDraftsRequestsI18n(rawLocale ? sanitizeLocale(rawLocale) : defaultLocale).pages;
  const capability = getManagerCapabilityMetadata(MANAGER_CAPABILITY_ROUTE_KEYS.MARKETPLACE_OFFER_DETAIL);

  return (
    <main
      className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-6 py-10"
      data-capability-key={capability.key}
      data-capability-state={capability.status}
    >
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{t.offerEyebrow}</p>
        <h1 className="text-3xl font-semibold">{t.offerHeading(offerId)}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t.offerDescription}
        </p>
      </header>
      <section className="space-y-4">
        <div className="card">
          <h2 className="text-lg font-medium">{t.currentStatus}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {t.offerStatusBody}
          </p>
        </div>
        <div className="card">
          <h2 className="text-lg font-medium">{t.stillGated}</h2>
          <p className="mt-2 text-sm text-muted-foreground">
            {t.offerGatedBody}
          </p>
        </div>
      </section>
    </main>
  );
}
