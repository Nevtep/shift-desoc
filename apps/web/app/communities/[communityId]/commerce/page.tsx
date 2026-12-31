import type { Route } from "next";
import Link from "next/link";

export const metadata = { title: "Commerce | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommercePage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold">Commerce</h1>
      <ul className="space-y-2">
        <li>
          <Link className="underline" href={`/communities/${safeId}/commerce/marketplace` as Route}>
            Store
          </Link>
        </li>
        <li>
          <Link className="underline" href={`/communities/${safeId}/commerce/sanctions` as Route}>
            Sanctions and SBT requirements
          </Link>
        </li>
      </ul>
    </main>
  );
}
