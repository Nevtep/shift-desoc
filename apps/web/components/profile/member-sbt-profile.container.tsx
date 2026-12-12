"use client";

import { isAddress } from "viem";

import { useApiQuery } from "../../hooks/useApiQuery";
import { useVerifierDetail } from "../../hooks/useVerifiers";
import { getSbtProfileI18n } from "../../lib/i18n-sbt-profile";
import { describeSbtStatus, groupSbtsByKind, SBT_KIND_ORDER, type WalletSbtsDto } from "../../lib/profile/sbts";

export function MemberSbtProfileContainer({ communityId, address }: { communityId: number; address: string }) {
  const t = getSbtProfileI18n();
  const valid = isAddress(address, { strict: false }) && Number.isFinite(communityId) && communityId > 0;
  const sbts = useApiQuery<WalletSbtsDto>(["wallet-sbts", communityId, address.toLowerCase()], `/communities/${communityId}/members/${address.toLowerCase()}/sbts`, {
    staleTime: 15_000,
    retry: false,
    enabled: valid
  });
  const verifier = useVerifierDetail(communityId, valid ? address : "");

  if (!valid) return <p role="alert" className="text-sm text-red-700">{t.invalid}</p>;
  if (sbts.isLoading) return <p className="text-sm text-muted-foreground">{t.loading}</p>;
  if (sbts.isError || !sbts.data) return <p role="status" className="text-sm text-red-700">{t.indexerError}</p>;

  const groups = groupSbtsByKind(sbts.data.items);
  const power = verifier.data?.item?.power;

  return (
    <div className="space-y-4">
      <p className="break-all font-mono text-xs text-muted-foreground">{sbts.data.address}</p>
      <ul className="flex flex-wrap gap-3 text-sm">
        {SBT_KIND_ORDER.map((kind) => (
          <li key={kind} className="card px-3 py-2">
            {t.kinds[kind]} · {t.active}: <span data-testid={`sbt-count-${kind}`}>{sbts.data.counts[kind] ?? 0}</span>
          </li>
        ))}
      </ul>
      {power ? <p className="text-sm">{t.verifierPower}: {power}</p> : null}
      {groups.length === 0 ? <p className="text-sm text-muted-foreground">{t.empty}</p> : null}
      {groups.map((group) => (
        <section key={group.kind} className="card space-y-2" aria-label={t.kinds[group.kind]}>
          <h2 className="text-lg font-semibold text-primary">{t.kinds[group.kind]}</h2>
          <ul className="divide-y divide-border">
            {group.items.map((sbt) => (
              <li key={`${sbt.kind}-${sbt.tokenId}`} data-testid={`sbt-${sbt.kind}-${sbt.tokenId}`} className="space-y-1 py-2 text-sm">
                <p>
                  {t.token} #{sbt.tokenId}
                  {sbt.label ? ` · ${sbt.label}` : ""}
                  {sbt.linkedTokenId ? ` · ${t.linkedTo} #${sbt.linkedTokenId}` : ""}
                  {sbt.points != null ? ` · ${t.points} ${sbt.points}` : ""}
                </p>
                <p className={sbt.status === "active" ? "text-xs text-muted-foreground" : "text-xs font-medium text-amber-700"}>
                  {describeSbtStatus(sbt)} · {t.issued} {new Date(sbt.issuedAt).toISOString().slice(0, 10)}
                </p>
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}
