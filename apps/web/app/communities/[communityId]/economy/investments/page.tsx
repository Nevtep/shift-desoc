import Link from "next/link";
import type { Route } from "next";

import { InvestmentsPanel } from "../../../../../components/economy/investments-panel";

export const metadata = { title: "Investments | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityInvestmentsPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Investments</h1>
        <Link className="text-sm underline" href={`/communities/${safeId}/economy` as Route}>
          ← Economy
        </Link>
      </header>
      <InvestmentsPanel communityId={safeId} />
    </main>
  );
}
