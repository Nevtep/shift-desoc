"use client";

import Link from "next/link";
import type { Route } from "next";
import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { ECONOMY_SECTIONS, isSectionDeployed } from "../../lib/economy/sections";
import { getEconomyI18n } from "../../lib/i18n-economy";
import { ModuleReadNotice } from "../ui/module-read-notice";

export function EconomyHub({ communityId }: { communityId: number }) {
  const t = getEconomyI18n().hub;
  const chainId = useChainId();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules, isLoading } = modulesRead;
  // Without the modules nothing is known: no card says "not deployed" (SHI-358)
  const unknown = !modules && (isLoading || modulesRead.isError);

  return (
    <>
      {!modules && modulesRead.isError ? <ModuleReadNotice read={modulesRead} /> : null}
      <section className="grid gap-4 md:grid-cols-2" aria-label={t.title}>
        {ECONOMY_SECTIONS.map((section) => {
          const deployed = isSectionDeployed(section, modules);
          return (
            <article key={section.key} className="card-tight space-y-2" data-testid={`economy-card-${section.key}`}>
              <h2 className="text-base font-semibold">{t[section.key]}</h2>
              <p className="text-sm text-muted-foreground">{t[`${section.key}Body` as const]}</p>
              <p className="text-xs" data-testid={`economy-status-${section.key}`}>
                {unknown ? "…" : deployed ? t.deployed : t.notDeployed}
              </p>
              {deployed ? (
                <Link className="text-sm underline" href={section.path(communityId) as Route}>
                  {t.open}
                </Link>
              ) : null}
            </article>
          );
        })}
      </section>
    </>
  );
}
