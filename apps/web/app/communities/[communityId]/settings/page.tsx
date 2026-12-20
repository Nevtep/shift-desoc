import { getSettingsI18n } from "../../../../lib/i18n-settings";
import { getServerLocale } from "../../../../lib/server-locale";
import { AddonsPanel } from "../../../../components/settings/addons-panel";
import { CommunityTokenPanel } from "../../../../components/settings/community-token-panel";
import { SettingsPanel } from "../../../../components/settings/settings-panel";

export const metadata = { title: "Community settings | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunitySettingsPage({ params }: PageParams) {
  const t = getSettingsI18n(await getServerLocale());
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <SettingsPanel communityId={safeId} />
      <AddonsPanel communityId={safeId} />
      <CommunityTokenPanel communityId={safeId} />
    </main>
  );
}
