import { parseEngagementRef } from "../../../lib/engagements/engagement-id";
import { EngagementDetail } from "../../../components/engagements/engagement-detail";
import { getEngagementsUiI18n } from "../../../lib/i18n-engagements-ui";

export const metadata = {
  title: "Engagement Detail | Shift"
};

type PageProps = {
  params: Promise<{
    engagementId: string;
  }>;
};

function displayId(raw: string) {
  const ref = parseEngagementRef(raw);
  return ref ? ref.engagementId : raw;
}

export function EngagementDetailPageContent({ engagementId }: { engagementId: string }) {
  const t = getEngagementsUiI18n().engagementPage;
  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-8 px-6 py-10">
      <header className="space-y-2">
        <p className="text-xs uppercase tracking-wide text-muted-foreground">{t.badge}</p>
        <h1 className="text-3xl font-semibold">{t.title(displayId(engagementId))}</h1>
        <p className="max-w-2xl text-sm text-muted-foreground">
          {t.description}
        </p>
      </header>
      <EngagementDetail engagementId={engagementId} />
    </main>
  );
}

export default async function EngagementDetailPage({ params }: PageProps) {
  const { engagementId } = await params;
  return <EngagementDetailPageContent engagementId={engagementId} />;
}
