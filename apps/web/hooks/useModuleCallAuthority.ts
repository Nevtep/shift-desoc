"use client";

import { useEffect, useMemo, useState } from "react";
import type { Abi } from "viem";

import { readCanCall, type CanCallReader } from "../lib/admin/can-call";
import { resolveFunctionSelector } from "../lib/admin/module-call";
import type { ValuableActionDirectAuthorityStatus } from "./useValuableActionAuthorityMode";

type MinimalPublicClient = CanCallReader;

export type ModuleCallAuthority = {
  status: ValuableActionDirectAuthorityStatus;
  hasDirectWrite: boolean;
  isChecking: boolean;
};

/**
 * Asks the community AccessManager whether `walletAddress` can call `functionName` on `target` right now.
 * This is the only wallet `canCall` hook (SHI-301 S4); `useWriteSurface` builds on it. Fail-closed.
 */
export function useModuleCallAuthority(input: {
  walletAddress?: string;
  target?: string;
  accessManager?: string;
  abi: Abi;
  functionName: string;
  publicClient?: MinimalPublicClient | null;
  enabled?: boolean;
}): ModuleCallAuthority {
  const { walletAddress, target, accessManager, abi, functionName, publicClient, enabled = true } = input;
  const [status, setStatus] = useState<ValuableActionDirectAuthorityStatus>("unknown");
  const [isChecking, setIsChecking] = useState(false);
  const selector = useMemo(() => resolveFunctionSelector(abi, functionName), [abi, functionName]);

  useEffect(() => {
    let cancelled = false;
    if (!enabled) {
      setStatus("unknown");
      setIsChecking(false);
      return;
    }
    if (!walletAddress || !target || !accessManager || !publicClient || !selector) {
      setStatus("unavailable");
      setIsChecking(false);
      return;
    }
    setIsChecking(true);
    setStatus("unknown");
    void readCanCall({ client: publicClient, accessManager, who: walletAddress, target, selector }).then((next) => {
      if (cancelled) return;
      setStatus(next);
      setIsChecking(false);
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, walletAddress, target, accessManager, publicClient, selector]);

  return { status, hasDirectWrite: status === "verified", isChecking };
}
