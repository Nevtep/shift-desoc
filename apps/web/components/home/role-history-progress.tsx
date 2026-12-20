"use client";

import { useSyncExternalStore } from "react";

import { getWizardPrereqsI18n } from "../../lib/deploy/i18n-wizard-prereqs";
import { roleHistoryProgress } from "../../lib/deploy/role-history";

/** SHI-348: a node that limits its queries makes this read long, so the reader sees that it goes on. */
export function RoleHistoryProgress() {
  const percent = useSyncExternalStore(roleHistoryProgress.subscribe, roleHistoryProgress.get, () => undefined);
  if (percent === undefined) return null;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {getWizardPrereqsI18n().roleHistory(percent)}
    </p>
  );
}
