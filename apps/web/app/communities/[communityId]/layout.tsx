import type { ReactNode } from "react";

import { CommunitySectionNav } from "../../../components/communities/community-section-nav";

type LayoutProps = {
  children: ReactNode;
  params: Promise<{ communityId: string }>;
};

export default async function CommunityLayout({ children, params }: LayoutProps) {
  const { communityId } = await params;
  const numericId = Number(communityId);
  const safeId = Number.isInteger(numericId) && numericId > 0 ? numericId : 0;

  return (
    <>
      {safeId > 0 ? <CommunitySectionNav communityId={safeId} /> : null}
      {children}
    </>
  );
}
