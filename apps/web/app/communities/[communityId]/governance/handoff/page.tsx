import { HandoffPanel } from "../../../../../components/governance-handoff/handoff-panel";
import { getGovernanceHandoffI18n } from "../../../../../lib/i18n-governance-handoff";
import { getServerLocale } from "../../../../../lib/server-locale";

export const metadata = { title: "Move to governance | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityGovernanceHandoffPage({ params }: PageParams) {
  const t = getGovernanceHandoffI18n(await getServerLocale());
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <HandoffPanel communityId={safeId} />
    </main>
  );
}
