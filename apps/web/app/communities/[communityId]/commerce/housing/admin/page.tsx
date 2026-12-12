import { HousingAdminPanel } from "../../../../../../components/commerce/housing-admin-panel";

export const metadata = { title: "Co-housing admin | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function HousingAdminPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold">Co-housing admin</h1>
      <HousingAdminPanel communityId={safeId} />
    </main>
  );
}
