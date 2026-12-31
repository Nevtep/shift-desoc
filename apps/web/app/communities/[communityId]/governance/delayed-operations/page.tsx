import { DelayedOperationsPanel } from "../../../../../components/access-delay/delayed-operations-panel";
import { getAccessDelayI18n } from "../../../../../lib/i18n-access-delay";
import { getServerLocale } from "../../../../../lib/server-locale";

export const metadata = { title: "Delayed operations | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityDelayedOperationsPage({ params }: PageParams) {
  const t = getAccessDelayI18n(await getServerLocale());
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <DelayedOperationsPanel communityId={safeId} />
    </main>
  );
}
