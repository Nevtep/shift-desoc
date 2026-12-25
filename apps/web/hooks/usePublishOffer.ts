"use client";

import { useQuery } from "@tanstack/react-query";
import { useCallback } from "react";
import { erc20Abi, type Address } from "viem";
import { useAccount, useChainId, usePublicClient } from "wagmi";

import { createPreflightChain, createSafeWrapReader, readWindowSeconds, type ReadClient } from "../lib/treasury/chain-readers";
import { isGovernedBy } from "../lib/treasury/custody";
import type { PublishTerms } from "../lib/work-offers/calls";
import { prepareTreasuryOffer, readPublishContext } from "../lib/work-offers/publish";
import { useCommunityModules } from "./useCommunityModules";
import { useIsMember } from "./useMembers";
import { useTreasuryCustody } from "./useTreasuryCustody";
import { workOfferKeys } from "./useWorkOffers";

const address = (value?: string | null): Address | undefined => (value && /^0x[0-9a-fA-F]{40}$/.test(value) && !/^0x0{40}$/.test(value) ? (value as Address) : undefined);

/** Whether an offer can be published now, and with which currencies. `isMember`: null while unknown. */
export function usePublishContext(communityId: number, moduleAddress: Address | undefined) {
  const chainId = useChainId();
  const { address: account } = useAccount();
  const client = usePublicClient();
  const { modules, isError: modulesError, refetch: findModules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const adapter = address(modules?.treasuryAdapter);
  const membership = useIsMember(address(modules?.credentialManager), account);
  const query = useQuery({
    queryKey: [...workOfferKeys.chain(communityId), "publish", moduleAddress ?? null, adapter ?? null, account ?? null],
    enabled: Boolean(client && moduleAddress && adapter),
    retry: false,
    queryFn: () =>
      readPublishContext(client as never, { moduleAddress: moduleAddress!, treasuryAdapter: adapter!, treasuryVault: address(modules?.treasuryVault), account }),
  });
  return {
    context: query.data,
    isError: modulesError || query.isError || Boolean(modules && !adapter),
    isMember: membership.isMember,
    // Without the modules there is nothing to read: look for them again, and the query follows
    refetch: () => (modules ? void query.refetch() : findModules?.()),
  };
}

export function useReadAllowance() {
  const client = usePublicClient();
  return useCallback(
    async (token: Address, owner: Address, spender: Address): Promise<bigint> => {
      if (!client) throw new Error("No network client");
      return (await client.readContract({ address: token, abi: erc20Abi, functionName: "allowance", args: [owner, spender] })) as bigint;
    },
    [client]
  );
}

export type PrepareTreasuryOfferInput = {
  moduleAddress: Address;
  terms: Omit<PublishTerms, "descriptionUri">;
  upload: () => Promise<string>;
  summaries: { approve: string; publish: string };
};

export type TreasuryOfferPreparation =
  | { status: "ready"; prepare: (input: PrepareTreasuryOfferInput) => ReturnType<typeof prepareTreasuryOffer> }
  /** The Safe does not obey the Timelock alone, so no proposal can move its money (admin-managed communities). */
  | { status: "notGoverned" }
  /** The treasury's contracts are not known. */
  | { status: "unavailable" };

/** Checks the treasury's rules and builds the proposal, which only the Timelock's signature executes. */
export function usePrepareTreasuryOffer(communityId: number): TreasuryOfferPreparation {
  const chainId = useChainId();
  const client = usePublicClient() as unknown as ReadClient | undefined;
  const { modules } = useCommunityModules({ communityId, chainId, enabled: communityId > 0 });
  const safe = address(modules?.treasuryVault);
  const timelock = address(modules?.timelock);
  const adapter = address(modules?.treasuryAdapter);
  const paramController = address(modules?.paramController);
  const custody = useTreasuryCustody({ safe, adapter }).data;
  const guard = address(custody?.policyGuard);
  const governed = custody && timelock ? isGovernedBy(custody, timelock) : null;
  if (governed === false) return { status: "notGoverned" };
  if (!client || !safe || !timelock || !adapter || !guard || governed === null) return { status: "unavailable" };
  const prepare = async (input: PrepareTreasuryOfferInput) =>
    prepareTreasuryOffer({
      ...input,
      chain: createPreflightChain(client, adapter, guard),
      reader: createSafeWrapReader({ safe, timelock }),
      now: Math.floor(Date.now() / 1000),
      windowSeconds: paramController ? await readWindowSeconds(client, { guard, paramController, communityId }) : null,
    });
  return { status: "ready", prepare };
}
