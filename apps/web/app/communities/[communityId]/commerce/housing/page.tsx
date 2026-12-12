import { HousingPanel } from "../../../../../components/commerce/housing-panel";

export const metadata = { title: "Co-housing | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function HousingPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <h1 className="text-2xl font-semibold">Co-housing</h1>
      <HousingPanel communityId={safeId} />
    </main>
  );
}
