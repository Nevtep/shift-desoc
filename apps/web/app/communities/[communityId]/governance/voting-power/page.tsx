import { getVotingI18n } from "../../../../../lib/i18n-voting";
import { getServerLocale } from "../../../../../lib/server-locale";
import { VotingPowerPanel } from "../../../../../components/voting/voting-power-panel";

export const metadata = { title: "Voting power | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function VotingPowerPage({ params }: PageParams) {
  const t = getVotingI18n(await getServerLocale());
  const { communityId } = await params;
  const id = Number(communityId);
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <VotingPowerPanel communityId={Number.isInteger(id) && id > 0 ? id : 0} />
    </main>
  );
}
