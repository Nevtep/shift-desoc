"use client";

import { useQuery } from "@tanstack/react-query";
import { useAccount, useChainId, useChains, usePublicClient } from "wagmi";
import type { Address } from "viem";

import { assessDraw, readJuryDraw, type DrawAssessment, type DrawReadClient } from "../lib/engagements/jury-draw";

/** `idle`: there is nothing to ask about yet (no contract or no action). */
export type JuryDraw = { state: "idle" | "loading" | "unread"; retry: () => void } | { state: "read"; draw: DrawAssessment };

/** The price of a jury and whatever would stop it, for the connected account, kept up to date while the form is open. */
export function useJuryDraw({ engagements, typeId, appealOf }: { engagements?: Address; typeId: number; appealOf?: number }): JuryDraw {
  const client = usePublicClient();
  const chainId = useChainId();
  const { address } = useAccount();
  const enabled = Boolean(client && engagements) && Number.isSafeInteger(typeId) && typeId > 0;
  const query = useQuery({
    queryKey: ["jury-draw", chainId, engagements, typeId, appealOf ?? null, address ?? null],
    queryFn: () =>
      readJuryDraw(client as DrawReadClient, {
        engagements: engagements as Address,
        typeId: BigInt(typeId),
        participant: address,
        appealOf: appealOf === undefined ? undefined : BigInt(appealOf),
      }),
    enabled,
    // Gas prices and the list of verifiers change while somebody writes
    refetchInterval: 30_000,
    retry: false,
  });
  if (query.data) return { state: "read", draw: assessDraw(query.data) };
  return { state: !enabled ? "idle" : query.isError ? "unread" : "loading", retry: () => void query.refetch() };
}

/** The currency the network charges in, from the chain itself. */
export function useNativeCurrency(): { symbol: string; decimals: number } {
  const chainId = useChainId();
  return useChains().find((chain) => chain.id === chainId)?.nativeCurrency ?? { symbol: "", decimals: 18 };
}
