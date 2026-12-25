import { VerifierDetailView } from "../../../../../components/verifiers/verifier-detail";
import { getI18n } from "../../../../../lib/i18n";

type PageProps = { params: Promise<{ communityId: string; address: string }> };

export default async function CommunityVerifierDetailPage({ params }: PageProps) {
  const { communityId, address } = await params;
  const id = Number(communityId);
  const safeId = Number.isInteger(id) && id > 0 ? id : 0;
  const t = getI18n().verifiers.detail;

  return (
    <main className="mx-auto flex w-full max-w-4xl flex-col gap-6 px-6 py-10">
      <h1 className="text-3xl font-semibold tracking-tight">{t.title}</h1>
      <VerifierDetailView communityId={safeId} address={address} />
    </main>
  );
}
