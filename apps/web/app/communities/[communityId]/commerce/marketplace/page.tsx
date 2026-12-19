import type { Route } from "next";
import Link from "next/link";

import { ClaimsPanel } from "../../../../../components/commerce/claims-panel";
import { StorePanel } from "../../../../../components/commerce/store-panel";
import { getStoreI18n } from "../../../../../lib/i18n-commerce-store";

export const metadata = { title: "Store | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function StorePage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  const t = getStoreI18n("en");
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t.title}</h1>
        <p className="text-sm">{t.subtitle}</p>
        <Link className="text-sm underline" href={`/communities/${safeId}/commerce` as Route}>
          ← {t.back}
        </Link>
        {" · "}
        <Link className="text-sm underline" href={`/communities/${safeId}/commerce/marketplace/admin` as Route}>
          {t.admin}
        </Link>
      </header>
      <StorePanel communityId={safeId} />
      <ClaimsPanel communityId={safeId} role="buyer" />
    </main>
  );
}
