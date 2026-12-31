"use client";

import type { Abi, Address } from "viem";
import { useReadContract } from "wagmi";

import sbtArtifact from "../abis/ValuableActionSBT.json" assert { type: "json" };

const SBT_ABI = sbtArtifact.abi as Abi;

/**
 * The add-ons registered in an SBT contract, read from the contract. Every panel uses this one query, so a refresh after
 * an add or a removal in one of them updates all of them.
 */
export function useSbtAddons(sbt: Address | undefined) {
  const query = useReadContract({ address: sbt, abi: SBT_ABI, functionName: "addons", query: { enabled: Boolean(sbt) } });
  return { ...query, data: query.data as readonly Address[] | undefined };
}
