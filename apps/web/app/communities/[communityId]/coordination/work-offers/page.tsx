import { OffersPanel } from "../../../../../components/work-offers/offers-panel";
import { parseCommunityId, workOffersMetadata } from "../../../../../lib/work-offers/page";

export const generateMetadata = () => workOffersMetadata((t) => t.metaTitle);

type PageProps = { params: Promise<{ communityId: string }> };

export default async function WorkOffersPage({ params }: PageProps) {
  const { communityId } = await params;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-10 sm:px-6">
      <OffersPanel communityId={parseCommunityId(communityId)} />
    </main>
  );
}
