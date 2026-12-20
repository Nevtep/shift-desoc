"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useCallback } from "react";
import type { Address, Hex } from "viem";
import { usePublicClient } from "wagmi";

import guardArtifact from "../abis/TreasuryPolicyGuard.json" assert { type: "json" };
import { useWriteContract } from "./useWriteContract";
import { runPause } from "../lib/treasury/pause-flow";

/** Sends `guard.pause()`, waits for the receipt and refreshes the treasury-custody query (the pause state shown on the page). */
export function useTreasuryPause(guard: Address | null): () => Promise<string> {
  const { writeContractAsync } = useWriteContract();
  const publicClient = usePublicClient();
  const queryClient = useQueryClient();
  return useCallback(
    () =>
      runPause({
        write: async () => (await writeContractAsync({ address: guard as Address, abi: guardArtifact.abi, functionName: "pause" } as never)) as Hex,
        waitForReceipt: async (hash) => {
          const receipt = await publicClient?.waitForTransactionReceipt({ hash });
          return { status: receipt?.status === "success" ? "success" : "reverted" };
        },
        onConfirmed: () => queryClient.invalidateQueries({ queryKey: ["treasury-custody"] }),
      }),
    [guard, writeContractAsync, publicClient, queryClient]
  );
}
