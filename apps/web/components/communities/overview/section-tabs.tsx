import Link from "next/link";
import type { Route } from "next";

import type { SectionTabState } from "../../../lib/community-overview/types";
import { getChromeI18n } from "../../../lib/i18n-chrome";

export function SectionTabs({ tabs }: { tabs: SectionTabState[] }) {
  const c = getChromeI18n().overview;
  return (
    <nav className="card" aria-label={c.sectionTabsAria}>
      <ul className="flex flex-wrap gap-2">
        {tabs.map((tab) => (
          <li key={tab.key}>
            {tab.enabled ? (
              <Link className="btn-ghost" href={tab.href as Route}>{tab.label}</Link>
            ) : (
              <button className="btn-ghost" disabled>
                {tab.label}
                {tab.comingSoon ? c.sectionTabsComingSoon : ""}
              </button>
            )}
          </li>
        ))}
      </ul>
    </nav>
  );
}
