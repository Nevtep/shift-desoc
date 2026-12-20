import { notFound } from "next/navigation";
import { isAddress } from "viem";

import { OfferDetail } from "../../../../../../../components/work-offers/offer-detail";
import { parseCommunityId, workOffersMetadata } from "../../../../../../../lib/work-offers/page";

export const generateMetadata = () => workOffersMetadata((t) => t.metaTitle);

type PageProps = { params: Promise<{ communityId: string; moduleAddress: string; offerId: string }> };

export default async function WorkOfferPage({ params }: PageProps) {
  const { communityId, moduleAddress, offerId } = await params;
  if (!isAddress(moduleAddress, { strict: false }) || !/^\d{1,30}$/.test(offerId)) notFound();
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-10 sm:px-6">
      <OfferDetail communityId={parseCommunityId(communityId)} moduleAddress={moduleAddress} offerId={BigInt(offerId)} />
    </main>
  );
}
