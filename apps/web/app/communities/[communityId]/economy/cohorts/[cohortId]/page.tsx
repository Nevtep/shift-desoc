import { RoundDetail } from "../../../../../../components/economy/round-detail";

export const metadata = { title: "Investment round | Shift" };

type PageParams = { params: Promise<{ communityId: string; cohortId: string }> };

export default async function CommunityRoundPage({ params }: PageParams) {
  const { communityId, cohortId } = await params;
  const id = Number(communityId);
  const round = Number(cohortId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  const safeRound = Number.isInteger(round) && round > 0 ? round : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Investment round #{safeRound}</h1>
      </header>
      <RoundDetail communityId={safeId} cohortId={safeRound} />
    </main>
  );
}
