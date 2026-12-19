"use client";

import { getTreasuryI18n } from "../../lib/i18n-economy-treasury";

export function TreasuryHeading() {
  return (
    <header className="space-y-1">
      <h1 className="text-2xl font-semibold">{getTreasuryI18n().title}</h1>
    </header>
  );
}
