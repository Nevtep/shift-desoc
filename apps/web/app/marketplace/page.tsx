import type { Metadata } from "next";
import { cookies } from "next/headers";

import { CommunityList } from "../../components/communities/community-list";
import { getI18n, LOCALE_COOKIE_KEY, sanitizeLocale } from "../../lib/i18n";

async function pageCopy() {
  const cookieStore = await cookies();
  const locale = sanitizeLocale(cookieStore.get(LOCALE_COOKIE_KEY)?.value);
  return getI18n(locale).marketplacePage;
}

export async function generateMetadata(): Promise<Metadata> {
  const t = await pageCopy();
  return { title: t.metaTitle, description: t.metaDescription };
}

/** Offers and reservations are community-scoped: this page only picks the community. */
export default async function MarketplacePage() {
  const t = await pageCopy();
  return (
    <main className="mx-auto flex min-h-screen w-full max-w-6xl flex-col gap-10 px-6 py-10 sm:py-12">
      <header className="space-y-4">
        <p className="inline-flex rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-primary">
          {t.badge}
        </p>
        <div className="space-y-2 sm:space-y-3">
          <h1 className="max-w-3xl text-3xl font-semibold tracking-tight sm:text-4xl">{t.title}</h1>
          <p className="max-w-3xl text-muted-foreground">{t.subtitle}</p>
        </div>
      </header>
      <section>
        <CommunityList target={{ pathSuffix: "/commerce/marketplace", actionLabel: t.openAction }} />
      </section>
    </main>
  );
}
