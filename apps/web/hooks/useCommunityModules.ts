"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import type { Abi, Address } from "viem";

import { CONTRACTS, getContractConfig } from "../lib/contracts";
import { useCachedPublicClient } from "./useCachedPublicClient";
import timelockArtifact from "../abis/ShiftTimelockController.json" assert { type: "json" };
import verifierPowerTokenArtifact from "../abis/VerifierPowerToken1155.json" assert { type: "json" };
import verifierElectionArtifact from "../abis/VerifierElection.json" assert { type: "json" };
import verifierManagerArtifact from "../abis/VerifierManager.json" assert { type: "json" };
import valuableActionSBTArtifact from "../abis/ValuableActionSBT.json" assert { type: "json" };
import treasuryAdapterArtifact from "../abis/TreasuryAdapter.json" assert { type: "json" };
import paramControllerArtifact from "../abis/ParamController.json" assert { type: "json" };

export type CommunityModules = {
  accessManager?: Address;
  membershipToken?: Address;
  governor?: Address;
  timelock?: Address;
  countingMultiChoice?: Address;
  requestHub?: Address;
  draftsManager?: Address;
  engagementsManager?: Address;
  valuableActionRegistry?: Address;
  verifierPowerToken?: Address;
  verifierElection?: Address;
  verifierManager?: Address;
  valuableActionSBT?: Address;
  positionManager?: Address;
  credentialManager?: Address;
  cohortRegistry?: Address;
  investmentCohortManager?: Address;
  revenueRouter?: Address;
  treasuryVault?: Address;
  treasuryAdapter?: Address;
  storeCatalog?: Address;
  sbtPermissions?: Address;
  positionSanctions?: Address;
  paramController?: Address;
  commerceDisputes?: Address;
  marketplace?: Address;
  housingManager?: Address;
  projectFactory?: Address;
};

type HookParams = {
  communityId?: number;
  chainId?: number;
  enabled?: boolean;
};

function parseAddress(value: unknown): Address | undefined {
  if (typeof value !== "string") return undefined;
  return /^0x[a-fA-F0-9]{40}$/.test(value) ? (value as Address) : undefined;
}

function mapModules(raw: unknown): CommunityModules | null {
  if (!raw || typeof raw !== "object") return null;

  const value = raw as Record<string, unknown> & unknown[];

  return {
    accessManager: parseAddress(value.accessManager ?? value[0]),
    membershipToken: parseAddress(value.membershipToken ?? value[1]),
    governor: parseAddress(value.governor ?? value[2]),
    timelock: parseAddress(value.timelock ?? value[3]),
    countingMultiChoice: parseAddress(value.countingMultiChoice ?? value[4]),
    requestHub: parseAddress(value.requestHub ?? value[5]),
    draftsManager: parseAddress(value.draftsManager ?? value[6]),
    engagementsManager: parseAddress(value.engagementsManager ?? value[7]),
    valuableActionRegistry: parseAddress(value.valuableActionRegistry ?? value[8]),
    verifierPowerToken: parseAddress(value.verifierPowerToken ?? value[9]),
    verifierElection: parseAddress(value.verifierElection ?? value[10]),
    verifierManager: parseAddress(value.verifierManager ?? value[11]),
    valuableActionSBT: parseAddress(value.valuableActionSBT ?? value[12]),
    positionManager: parseAddress(value.positionManager ?? value[13]),
    credentialManager: parseAddress(value.credentialManager ?? value[14]),
    cohortRegistry: parseAddress(value.cohortRegistry ?? value[15]),
    investmentCohortManager: parseAddress(value.investmentCohortManager ?? value[16]),
    revenueRouter: parseAddress(value.revenueRouter ?? value[17]),
    treasuryVault: parseAddress(value.treasuryVault ?? value[18]),
    treasuryAdapter: parseAddress(value.treasuryAdapter ?? value[19]),
    paramController: parseAddress(value.paramController ?? value[20]),
    commerceDisputes: parseAddress(value.commerceDisputes ?? value[21]),
    marketplace: parseAddress(value.marketplace ?? value[22]),
    storeCatalog: parseAddress(value.storeCatalog ?? value[23]),
    sbtPermissions: parseAddress(value.sbtPermissions ?? value[24]),
    positionSanctions: parseAddress(value.positionSanctions ?? value[25]),
    housingManager: parseAddress(value.housingManager ?? value[26]),
    projectFactory: parseAddress(value.projectFactory ?? value[27])
  };
}

export function useCommunityModules({ communityId, chainId, enabled = true }: HookParams) {
  const publicClient = useCachedPublicClient();
  // Modules are stored with the (chain, community) they were read for and only
  // exposed while that still matches. Otherwise, after switching community the
  // previous community's modules object would stay visible during the new
  // lookup, and consumers could attach stale on-chain reads to the wrong context.
  const requestKey = `${chainId ?? "none"}:${communityId ?? "none"}`;
  const [loaded, setLoaded] = useState<{ key: string; modules: CommunityModules | null }>({ key: "", modules: null });
  const modules = loaded.key === requestKey ? loaded.modules : null;
  const [isLoading, setIsLoading] = useState(false);
  const [isFetching, setIsFetching] = useState(false);
  const [isError, setIsError] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [attempt, setAttempt] = useState(0);
  /** Looks the modules up again, for a Retry after `isError`. */
  const refetch = useCallback(() => setAttempt((n) => n + 1), []);

  const communityRegistry = useMemo(() => {
    try {
      return getContractConfig("communityRegistry", chainId);
    } catch {
      return null;
    }
  }, [chainId]);

  const validCommunityId = Number.isFinite(communityId) && (communityId as number) > 0;

  useEffect(() => {
    let cancelled = false;
    const canQuery = Boolean(enabled && communityRegistry && validCommunityId && publicClient.raw);

    if (!canQuery) {
      setLoaded({ key: requestKey, modules: null });
      setIsLoading(false);
      setIsFetching(false);
      setIsError(false);
      setError(null);
      return;
    }

    const run = async () => {
      setIsLoading(true);
      setIsFetching(true);
      setIsError(false);
      setError(null);

      try {
        const data = await publicClient.readContract({
          address: communityRegistry!.address,
          abi: communityRegistry!.abi,
          functionName: "getCommunityModules",
          args: [BigInt(communityId as number)]
        }, 20_000);

        if (cancelled) return;
        setLoaded({ key: requestKey, modules: mapModules(data) });
      } catch (readError) {
        if (cancelled) return;
        setLoaded({ key: requestKey, modules: null });
        setIsError(true);
        setError(readError instanceof Error ? readError : new Error(String(readError)));
      } finally {
        if (cancelled) return;
        setIsLoading(false);
        setIsFetching(false);
      }
    };

    void run();

    return () => {
      cancelled = true;
    };
  }, [attempt, communityId, communityRegistry, enabled, publicClient, requestKey, validCommunityId]);

  return {
    modules,
    isLoading,
    isFetching,
    isError,
    error,
    refetch
  };
}

export const COMMUNITY_MODULE_ABIS = {
  requestHub: CONTRACTS.requestHub.abi,
  draftsManager: CONTRACTS.draftsManager.abi,
  engagements: CONTRACTS.engagements.abi,
  valuableActionRegistry: CONTRACTS.valuableActionRegistry.abi,
  governor: CONTRACTS.governor.abi,
  timelock: timelockArtifact.abi as Abi,
  verifierPowerToken: verifierPowerTokenArtifact.abi as Abi,
  verifierElection: verifierElectionArtifact.abi as Abi,
  verifierManager: verifierManagerArtifact.abi as Abi,
  valuableActionSBT: valuableActionSBTArtifact.abi as Abi,
  treasuryAdapter: treasuryAdapterArtifact.abi as Abi,
  paramController: paramControllerArtifact.abi as Abi
} as const;
