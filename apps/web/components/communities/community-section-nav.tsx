"use client";

import Link from "next/link";
import type { Route } from "next";
import { usePathname } from "next/navigation";
import { useMemo, type ReactNode } from "react";
import { useChainId } from "wagmi";

import { useCommunityModules } from "../../hooks/useCommunityModules";
import { useExtensionModule } from "../../hooks/useExtensionModule";
import { WORK_OFFERS_KEY } from "../../lib/community-extension-modules";
import { getI18n } from "../../lib/i18n";
import {
  buildCommunityNavigation,
  type CommunityNavItem,
  type CommunityNavSection
} from "../../lib/community-overview/navigation";
import { communityBasePath } from "../../lib/community-overview/routes";
import { MembershipBadge } from "../members/membership-badge";
import { ModuleReadNotice } from "../ui/module-read-notice";

export function CommunitySectionNavView({
  communityId,
  sections,
  currentPath,
  notice
}: {
  communityId: number;
  sections: CommunityNavSection[];
  currentPath?: string;
  /** Shown in place of the sections, e.g. a failed read of the community modules. */
  notice?: ReactNode;
}) {
  const t = getI18n().communityNav;
  const labels = t.items as Record<string, string>;
  const sectionLabels = t.sections as Record<string, string>;
  const overviewHref = communityBasePath(communityId);

  const renderItem = (item: CommunityNavItem) => {
    const label = labels[item.key] ?? item.key;
    if (item.status === "unavailable") return null;
    if (item.status === "available" && item.href) {
      const active = currentPath === item.href || Boolean(currentPath?.startsWith(`${item.href}/`));
      return (
        <li key={item.key}>
          <Link
            href={item.href as Route}
            aria-current={active ? "page" : undefined}
            className={`block whitespace-nowrap rounded-lg px-3 py-1.5 text-sm ${active ? "bg-primary/15 font-semibold text-primary" : "text-foreground hover:bg-primary/10"}`}
          >
            {label}
          </Link>
        </li>
      );
    }
    return (
      <li key={item.key}>
        <span
          aria-disabled="true"
          className="block whitespace-nowrap rounded-lg px-3 py-1.5 text-sm text-muted-foreground"
        >
          {label} · {t.loading}
        </span>
      </li>
    );
  };

  return (
    <nav aria-label={t.ariaLabel} className="mx-auto w-full max-w-6xl px-4 pt-4 sm:px-6">
      <div className="card-tight flex flex-col gap-3 overflow-x-auto md:flex-row md:flex-wrap md:items-start md:gap-x-6">
        <Link
          href={overviewHref as Route}
          aria-current={currentPath === overviewHref ? "page" : undefined}
          className="rounded-lg px-3 py-1.5 text-sm font-semibold text-primary hover:bg-primary/10"
        >
          {t.overview}
        </Link>
        {notice}
        {sections
          .filter((section) => section.visible)
          .map((section) => (
            <div key={section.key} className="min-w-0">
              <p className="px-3 text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {sectionLabels[section.key]}
              </p>
              <ul className="flex flex-wrap gap-1 md:flex-col">{section.items.map(renderItem)}</ul>
            </div>
          ))}
      </div>
    </nav>
  );
}

/** Per-community navigation: shows only what the community's registered modules support. */
export function CommunitySectionNav({ communityId }: { communityId: number }) {
  const chainId = useChainId();
  const pathname = usePathname();
  const modulesRead = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const { modules } = modulesRead;
  const { address, isLoading, isError } = useExtensionModule(communityId, WORK_OFFERS_KEY);
  // A failed read ends the loading items in the error with its Retry (SHI-358)
  const failed = !modules && Boolean(modulesRead.isError || modulesRead.isUnavailable);
  const sections = useMemo(
    () => buildCommunityNavigation(communityId, modules, { workOffers: { address, isLoading, isError } }),
    [communityId, modules, address, isLoading, isError]
  );
  return (
    <>
      <CommunitySectionNavView
        communityId={communityId}
        sections={failed ? [] : sections}
        currentPath={pathname ?? undefined}
        notice={failed ? <ModuleReadNotice read={modulesRead} /> : null}
      />
      <div className="mx-auto w-full max-w-6xl px-4 pt-2 sm:px-6">
        <MembershipBadge communityId={communityId} />
      </div>
    </>
  );
}
