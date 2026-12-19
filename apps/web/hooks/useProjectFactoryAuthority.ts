"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePublicClient } from "wagmi";

import { getAllowlistedSignatureSet } from "../lib/actions/allowlist";
import {
  checkQueuedProjectActions,
  gateProjectFactoryTarget,
  readExecutableProjectFactorySignatures,
} from "../lib/actions/project-factory-authority";
import type { ActionTargetAvailability } from "../lib/actions/target-resolution";
import type { CanCallReader } from "../lib/admin/can-call";
import { getProjectsI18n } from "../lib/i18n-projects";

/** Both composers' view of whether the community timelock can execute ProjectFactory calls. */
export function useProjectFactoryAuthority(input: { factory?: string | null; governor?: string; draftsManager?: string }) {
  const { factory, governor, draftsManager } = input;
  const client = usePublicClient() as unknown as CanCallReader | undefined;
  const key = `${governor}:${draftsManager}:${factory}`;
  // Kept with the inputs it was read for, so a community switch never shows the previous community's answer.
  const [read, setRead] = useState<{ key: string; signatures: string[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readExecutableProjectFactorySignatures({ client, governor, draftsManager }, factory).then((signatures) => {
      if (!cancelled) setRead({ key, signatures });
    });
    return () => {
      cancelled = true;
    };
  }, [client, governor, draftsManager, factory, key]);

  const executable = read?.key === key ? read.signatures : null;
  const signatures = useMemo(
    () => new Set([...getAllowlistedSignatureSet("projectFactory")].filter((signature) => executable?.includes(signature))),
    [executable]
  );

  const gate = useCallback(
    (entries: ActionTargetAvailability[]) => gateProjectFactoryTarget(entries, executable, getProjectsI18n().composer),
    [executable]
  );

  /** Null when every queued ProjectFactory action may be submitted, else the reason to show. */
  const recheck = useCallback(
    async (actions: ReadonlyArray<{ targetId?: string; target: string; calldata: string }>) => {
      const result = await checkQueuedProjectActions({ client, governor, draftsManager }, factory, actions);
      return result === "ok" ? null : getProjectsI18n().composer[result];
    },
    [client, governor, draftsManager, factory]
  );

  return { gate, recheck, signatures };
}
