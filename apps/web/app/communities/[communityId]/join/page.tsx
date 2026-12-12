
import { JoinPanel } from "../../../../components/members/join-panel";

export const metadata = { title: "Join the community | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityJoinPanelPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">Join the community</h1>
      <JoinPanel communityId={safeId} />
    </main>
  );
}
