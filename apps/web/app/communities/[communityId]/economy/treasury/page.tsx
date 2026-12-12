import Link from "next/link";
import type { Route } from "next";

import { TreasuryPanel } from "../../../../../components/economy/treasury-panel";

export const metadata = { title: "Treasury adapter | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityTreasuryPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Treasury adapter</h1>
        <Link className="text-sm underline" href={`/communities/${safeId}/economy` as Route}>
          ← Economy
        </Link>
      </header>
      <TreasuryPanel communityId={safeId} />
    </main>
  );
}
