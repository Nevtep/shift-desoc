import { getParamsI18n } from "../../../../lib/i18n-params";
import { getServerLocale } from "../../../../lib/server-locale";
import { ParamHistoryPanel } from "../../../../components/params/param-history-panel";
import { ParamsPanel } from "../../../../components/params/params-panel";

export const metadata = { title: "Parameters | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityParametersPage({ params }: PageParams) {
  const t = getParamsI18n(await getServerLocale());
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-4 py-8 sm:px-6">
      <h1 className="text-2xl font-semibold">{t.title}</h1>
      <ParamsPanel communityId={safeId} />
      <ParamHistoryPanel communityId={safeId} />
    </main>
  );
}
