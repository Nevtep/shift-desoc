import { VerificationHub } from "../../../../components/verification/verification-hub";
import { getI18n } from "../../../../lib/i18n";

export const metadata = { title: "Verification | Shift" };

type PageParams = { params: Promise<{ communityId: string }> };

export default async function CommunityVerificationPage({ params }: PageParams) {
  const { communityId } = await params;
  const id = Number(communityId);
  const safeId = Number.isFinite(id) && id > 0 ? id : 0;
  const t = getI18n().verificationHub;
  return (
    <main className="mx-auto flex w-full max-w-6xl flex-col gap-6 px-6 py-10">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">{t.title}</h1>
        <p className="text-sm text-muted-foreground">{t.subtitle}</p>
        <p className="text-xs text-muted-foreground">#{safeId}</p>
      </header>
      <VerificationHub communityId={safeId} />
    </main>
  );
}
