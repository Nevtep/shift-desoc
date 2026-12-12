"use client";

import { useEffect, useMemo, useState } from "react";
import type { Abi } from "viem";

import { SHIFT_ACCESS_MANAGER_ABI } from "../lib/deploy/compiled-abis";
import { resolveFunctionSelector } from "../lib/admin/module-call";
import { mapCanCallToDirectAuthority, type ValuableActionDirectAuthorityStatus } from "./useValuableActionAuthorityMode";

type MinimalPublicClient = {
  readContract(args: {
    address: `0x${string}`;
    abi: readonly unknown[];
    functionName: string;
    args: readonly unknown[];
  }): Promise<unknown>;
};

export type ModuleCallAuthority = {
  status: ValuableActionDirectAuthorityStatus;
  hasDirectWrite: boolean;
  isChecking: boolean;
};

/**
 * Asks the community AccessManager whether the wallet can call `functionName` on `target` right now.
 * Fail-closed: anything but an immediate grant keeps the governance proposal as the only path.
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
    publicClient
      .readContract({
        address: accessManager as `0x${string}`,
        abi: SHIFT_ACCESS_MANAGER_ABI,
        functionName: "canCall",
        args: [walletAddress, target, selector],
      })
      .then((result) => !cancelled && setStatus(mapCanCallToDirectAuthority(result)))
      .catch(() => !cancelled && setStatus("unavailable"))
      .finally(() => !cancelled && setIsChecking(false));
    return () => {
      cancelled = true;
    };
  }, [enabled, walletAddress, target, accessManager, publicClient, selector]);

  return { status, hasDirectWrite: status === "verified", isChecking };
}
