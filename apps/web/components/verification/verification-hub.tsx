"use client";

import Link from "next/link";
import type { Route } from "next";
import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { buildCommunityNavigation } from "../../lib/community-overview/navigation";
import { getI18n } from "../../lib/i18n";
import { ModuleReadNotice } from "../ui/module-read-notice";

export function VerificationHub({ communityId }: { communityId: number }) {
  const i18n = getI18n();
  const t = i18n.verificationHub;
  const labels = i18n.communityNav.items as Record<string, string>;
  const bodies = t.bodies as Record<string, string>;
  const chainId = useChainId();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules, isLoading } = modulesRead;
  const section = buildCommunityNavigation(communityId, modules).find((s) => s.key === "verification");

  return (
    <>
      {!modules && modulesRead.isError ? <ModuleReadNotice read={modulesRead} /> : null}
      <section className="grid gap-4 md:grid-cols-2" aria-label={t.title}>
        {section?.items.map((item) => (
          <article key={item.key} className="card-tight space-y-2" data-testid={`verification-card-${item.key}`}>
            <h2 className="text-base font-semibold">{labels[item.key] ?? item.key}</h2>
            <p className="text-sm text-muted-foreground">{bodies[item.key]}</p>
            <p className="text-xs">{item.status === "loading" || isLoading ? "…" : item.href ? t.deployed : t.notDeployed}</p>
            {item.href ? (
              <Link className="text-sm underline" href={item.href as Route}>
                {t.open}
              </Link>
            ) : null}
          </article>
        ))}
      </section>
    </>
  );
}
