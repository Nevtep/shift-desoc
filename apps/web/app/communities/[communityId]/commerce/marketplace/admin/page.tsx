import type { Route } from "next";
import Link from "next/link";

import { StoreAdminPanel } from "../../../../../../components/commerce/store-admin-panel";
import { getStoreI18n } from "../../../../../../lib/i18n-commerce-store";

export const metadata = { title: "Store admin | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function StoreAdminPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  const t = getStoreI18n("en");
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t.admin}</h1>
        <Link className="text-sm underline" href={`/communities/${safeId}/commerce/marketplace` as Route}>
          ← {t.title}
        </Link>
      </header>
      <StoreAdminPanel communityId={safeId} />
    </main>
  );
}
