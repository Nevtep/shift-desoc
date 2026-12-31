import type { Metadata } from "next";

import { PublicProfile } from "../../../components/profile/public-profile";
import { getReputationI18n } from "../../../lib/i18n-reputation";
import { getServerLocale } from "../../../lib/server-locale";

export async function generateMetadata(): Promise<Metadata> {
  const t = getReputationI18n(await getServerLocale()).profile;
  return { title: `${t.metaTitle} | Shift`, description: t.metaDescription };
}

type PageParams = { params: Promise<{ address: string }> };

/** Public, read-only profile of any wallet: no wallet connection required. */
export default async function PublicProfilePage({ params }: PageParams) {
  const t = getReputationI18n(await getServerLocale()).profile;
  const { address } = await params;
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <h1 className="text-3xl font-semibold tracking-tight">{t.title}</h1>
      <PublicProfile address={decodeURIComponent(address)} />
    </main>
  );
}
