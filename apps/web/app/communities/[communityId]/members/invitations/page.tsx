import { getMembersI18n } from "../../../../../lib/i18n-members";
import { getServerLocale } from "../../../../../lib/server-locale";
import Link from "next/link";
import type { Route } from "next";

import { InvitationsPanel } from "../../../../../components/members/invitations-panel";

export const metadata = { title: "Invitations | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityInvitationsPage({ params }: PageParams) {
  const t = getMembersI18n(await getServerLocale());
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t.invitationsTitle}</h1>
      <Link className="text-sm underline" href={`/communities/${safeId}/members` as Route}>
        ← Members
      </Link>
      <InvitationsPanel communityId={safeId} />
    </main>
  );
}
