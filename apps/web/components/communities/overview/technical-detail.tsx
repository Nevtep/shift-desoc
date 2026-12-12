import type { ReactNode } from "react";

import { getChromeI18n } from "../../../lib/i18n-chrome";

export function TechnicalDetail({ children }: { children: ReactNode }) {
  const c = getChromeI18n().overview;
  return (
    <details data-testid="community-technical-detail" className="card group min-w-0">
      <summary className="cursor-pointer text-lg font-semibold">{c.technicalDetailTitle}</summary>
      <p className="mt-2 text-sm text-muted-foreground">{c.technicalDetailBlurb}</p>
      <div className="mt-4 min-w-0 space-y-6">{children}</div>
    </details>
  );
}
