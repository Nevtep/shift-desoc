import { EconomyHub } from "../../../../components/economy/economy-hub";

export const metadata = { title: "Economy | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityEconomyPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Economy</h1>
        <p className="text-xs text-muted-foreground">Community #{safeId}</p>
      </header>
      <EconomyHub communityId={safeId} />
    </main>
  );
}
