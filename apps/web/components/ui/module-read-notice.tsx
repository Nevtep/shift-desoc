"use client";

import type { ReactNode } from "react";

import { moduleReadState, type CommunityModulesRead } from "../../lib/community-module-read";
import { getModuleReadI18n } from "../../lib/i18n-module-read";
import { Button } from "./button";

/** A read of the community modules that is still running, or that failed with its Retry. */
export function ModuleReadNotice({ read }: { read: CommunityModulesRead }) {
  const t = getModuleReadI18n();
  if (!read.isError && read.isUnavailable) return <p role="alert">{t.unavailable}</p>;
  if (!read.isError) return <p role="status">{t.loading}</p>;
  return (
    <div role="alert" className="space-y-2" data-testid="module-read-failed">
      <p>{t.failed}</p>
      <Button variant="secondary" busy={Boolean(read.isFetching)} onClick={() => read.refetch?.()}>
        {read.isFetching ? t.retrying : t.retry}
      </Button>
    </div>
  );
}

/**
 * What a page shows instead of its content when it has no module address: the read in progress, the failed read
 * with Retry, or `missing` (today's "not deployed" text) only when the modules were read and it is not there.
 * `null` when the module is there.
 */
export function moduleReadFallback(read: CommunityModulesRead, address: string | null | undefined, missing: ReactNode): ReactNode | null {
  const state = moduleReadState(read, address);
  if (state === "ready") return null;
  if (state === "missing") return missing;
  return <ModuleReadNotice read={read} />;
}

/** The failed read with its Retry, or the reason it cannot run; nothing while it loads or once it answered. */
export function ModuleReadProblem({ read }: { read: CommunityModulesRead }) {
  const state = moduleReadState(read);
  return state === "failed" || state === "unavailable" ? <ModuleReadNotice read={read} /> : null;
}
