import type { Route } from "next";
import Link from "next/link";

import { MarketplacePanel } from "../../../../../components/commerce/marketplace-panel";

export const metadata = { title: "Marketplace | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function MarketplacePage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Marketplace</h1>
        <Link className="text-sm underline" href={`/communities/${safeId}/commerce` as Route}>
          ← Commerce
        </Link>
        {" · "}
        <Link className="text-sm underline" href={`/communities/${safeId}/commerce/marketplace/admin` as Route}>
          Admin
        </Link>
      </header>
      <MarketplacePanel communityId={safeId} />
    </main>
  );
}
