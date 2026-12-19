import { redirect } from "next/navigation";

export const metadata = { title: "Co-housing | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

/** Housing is sold through the community store: its offers live in the catalog like any other offer. */
export default async function HousingPage({ params }: PageParams) {
  const { communityId } = await params;
  redirect(`/communities/${Number(communityId)}/commerce/marketplace`);
}
