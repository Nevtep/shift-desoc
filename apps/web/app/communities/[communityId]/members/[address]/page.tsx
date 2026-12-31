import Link from "next/link";
import type { Metadata } from "next";

import { MemberSbtProfileContainer } from "../../../../../components/profile/member-sbt-profile.container";
import { communityBasePath } from "../../../../../lib/community-overview/routes";
import { getSbtProfileI18n } from "../../../../../lib/i18n-sbt-profile";

export const metadata: Metadata = { title: "SBT profile" };

type PageProps = { params: Promise<{ communityId: string; address: string }> };

export default async function MemberSbtProfilePage({ params }: PageProps) {
  const { communityId, address } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  const t = getSbtProfileI18n();
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <header className="space-y-3">
        <h1 className="text-3xl font-semibold tracking-tight">{t.title}</h1>
        <Link className="text-sm underline" href={communityBasePath(safeId) as never}>←</Link>
      </header>
      <MemberSbtProfileContainer communityId={safeId} address={address} />
    </main>
  );
}
