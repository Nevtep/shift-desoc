import { PublishOffer } from "../../../../../../components/work-offers/publish-offer-form";
import { parseCommunityId, workOffersMetadata } from "../../../../../../lib/work-offers/page";

export const generateMetadata = () => workOffersMetadata((t) => t.publishMetaTitle);

type PageProps = { params: Promise<{ communityId: string }> };

export default async function PublishWorkOfferPage({ params }: PageProps) {
  const { communityId } = await params;
  return (
    <main className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-4 py-10 sm:px-6">
      <PublishOffer communityId={parseCommunityId(communityId)} />
    </main>
  );
}
