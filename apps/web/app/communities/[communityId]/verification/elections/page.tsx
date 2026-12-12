import Link from "next/link";
import type { Metadata } from "next";

import { VerifierElectionsContainer } from "../../../../../components/verifiers/verifier-elections.container";
import { communityBasePath } from "../../../../../lib/community-overview/routes";
import { getElectionsI18n } from "../../../../../lib/i18n-elections";

export const metadata: Metadata = { title: "Verifier elections" };

type PageProps = { params: Promise<{ communityId: string }> };

export default async function VerifierElectionsPage({ params }: PageProps) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  const t = getElectionsI18n();
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <header className="space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight">{t.title}</h1>
        <Link className="text-sm underline" href={communityBasePath(safeId) as never}>←</Link>
      </header>
      <VerifierElectionsContainer communityId={safeId} />
    </main>
  );
}
