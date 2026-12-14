import { TreasuryHeading } from "../../../../../components/treasury/treasury-heading";
import { IntegrityView } from "../../../../../components/economy/integrity-view";
import { TreasuryPanel } from "../../../../../components/economy/treasury-panel";

export const metadata = { title: "Treasury | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityTreasuryPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <TreasuryHeading />
      <IntegrityView communityId={safeId} />
      <TreasuryPanel communityId={safeId} />
    </main>
  );
}
