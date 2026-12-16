"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { usePublicClient } from "wagmi";

import { getAllowlistedSignatureSet } from "../lib/actions/allowlist";
import {
  canExecuteQueuedProjectActions,
  gateProjectFactoryTarget,
  readExecutableProjectFactorySignatures,
} from "../lib/actions/project-factory-authority";
import type { ActionTargetAvailability } from "../lib/actions/target-resolution";
import type { CanCallReader } from "../lib/admin/can-call";
import { getProjectsI18n } from "../lib/i18n-projects";

/** Both composers' view of whether the community timelock can execute ProjectFactory calls. */
export function useProjectFactoryAuthority(input: { factory?: string | null; timelock?: string; accessManager?: string }) {
  const { factory, timelock, accessManager } = input;
  const client = usePublicClient() as unknown as CanCallReader | undefined;
  const key = `${accessManager}:${timelock}:${factory}`;
  // Kept with the inputs it was read for, so a community switch never shows the previous community's answer.
  const [read, setRead] = useState<{ key: string; signatures: string[] } | null>(null);

  useEffect(() => {
    let cancelled = false;
    void readExecutableProjectFactorySignatures({ client, accessManager, timelock, factory }).then((signatures) => {
      if (!cancelled) setRead({ key, signatures });
    });
    return () => {
      cancelled = true;
    };
  }, [client, accessManager, timelock, factory, key]);

  const executable = read?.key === key ? read.signatures : null;
  const signatures = useMemo(
    () => new Set([...getAllowlistedSignatureSet("projectFactory")].filter((signature) => executable?.includes(signature))),
    [executable]
  );

  const gate = useCallback(
    (entries: ActionTargetAvailability[]) => gateProjectFactoryTarget(entries, executable, getProjectsI18n().composer),
    [executable]
  );

  const recheck = useCallback(
    (actions: ReadonlyArray<{ targetId?: string; calldata: string }>) =>
      canExecuteQueuedProjectActions({ client, accessManager, timelock, factory }, actions),
    [client, accessManager, timelock, factory]
  );

  return { gate, recheck, signatures, unavailableMessage: getProjectsI18n().composer.unavailable };
}
