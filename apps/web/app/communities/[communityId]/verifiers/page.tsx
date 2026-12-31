import Link from "next/link";
import type { Metadata } from "next";
import { cookies } from "next/headers";

import { VerifierRosterContainer } from "../../../../components/verifiers/verifier-roster.container";
import { communityBasePath } from "../../../../lib/community-overview/routes";
import { getI18n, LOCALE_COOKIE_KEY, sanitizeLocale } from "../../../../lib/i18n";

export async function generateMetadata(): Promise<Metadata> {
  const cookieStore = await cookies();
  const t = getI18n(sanitizeLocale(cookieStore.get(LOCALE_COOKIE_KEY)?.value)).verifiers;
  return { title: t.metaTitle, description: t.metaDescription };
}

type PageProps = { params: Promise<{ communityId: string }> };

export default async function CommunityVerifiersPage({ params }: PageProps) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  const t = getI18n().verifiers;

  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-3">
        <p className="inline-flex rounded-full border border-primary/30 bg-primary/10 px-3 py-1 text-xs font-semibold uppercase tracking-wide text-primary">
          {t.badge}
        </p>
        <h1 className="text-3xl font-semibold tracking-tight">{t.title}</h1>
        <p className="max-w-3xl text-muted-foreground">{t.subtitle}</p>
        <Link className="text-sm underline" href={communityBasePath(safeId) as never}>
          {t.back}
        </Link>
      </header>
      <VerifierRosterContainer communityId={safeId} />
    </main>
  );
}
