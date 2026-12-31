import Link from "next/link";

import { getAccessDelayI18n } from "../../../../../lib/i18n-access-delay";
import { getGovernanceHandoffI18n } from "../../../../../lib/i18n-governance-handoff";
import { getRolesI18n } from "../../../../../lib/i18n-roles";
import { getServerLocale } from "../../../../../lib/server-locale";
import { RolesPanel } from "../../../../../components/roles/roles-panel";

export const metadata = { title: "Roles | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityRolesPage({ params }: PageParams) {
  const locale = await getServerLocale();
  const t = getRolesI18n(locale);
  const handoff = getGovernanceHandoffI18n(locale);
  const delayed = getAccessDelayI18n(locale);
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <nav className="flex flex-wrap gap-4 text-sm">
        <Link className="underline" href={`/communities/${safeId}/governance/handoff`}>
          {handoff.title}
        </Link>
        <Link className="underline" href={`/communities/${safeId}/governance/delayed-operations`}>
          {delayed.title}
        </Link>
      </nav>
      <RolesPanel communityId={safeId} />
    </main>
  );
}
