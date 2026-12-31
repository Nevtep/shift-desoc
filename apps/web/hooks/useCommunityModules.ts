"use client";

import { useCallback, useMemo, useRef, useSyncExternalStore } from "react";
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

/** Waits before each automatic new attempt after a failed read: growing, and a limit, so a node that limits requests is not flooded. */
export const MODULE_READ_RETRY_DELAYS_MS = [2_000, 4_000, 8_000, 16_000, 32_000] as const;

/**
 * Modules read longer ago than this are read again in the background when a new component subscribes (a page
 * mount), so a module changed on-chain shows without a reload. The current modules stay visible meanwhile.
 */
export const MODULE_READ_STALE_MS = 5_000;

type ModulesSnapshot = {
  modules: CommunityModules | null;
  /** No answer yet: neither modules nor a failure. */
  isLoading: boolean;
  /** A read is running (the first one, an automatic new attempt or a Retry). */
  isFetching: boolean;
  /** The last read failed: the modules are unknown, which is not the same as missing. */
  isError: boolean;
  error: Error | null;
  /**
   * The read cannot run: disabled, no CommunityRegistry on this chain, no client or no valid community id. It ends
   * in a reason, never in a loading state that waits for nothing.
   */
  isUnavailable: boolean;
};

type Reader = () => Promise<unknown>;

type Entry = {
  snapshot: ModulesSnapshot;
  listeners: Set<() => void>;
  /** Bound to the entry's own chain, registry and community when the entry is created; never replaced. */
  read: Reader;
  /** When the last successful read finished, for the re-read on a new page mount. */
  readAt: number;
  failures: number;
  timer: ReturnType<typeof setTimeout> | null;
  running: boolean;
};

const IDLE: ModulesSnapshot = { modules: null, isLoading: false, isFetching: false, isError: false, error: null, isUnavailable: true };
const LOADING: ModulesSnapshot = { modules: null, isLoading: true, isFetching: true, isError: false, error: null, isUnavailable: false };

/**
 * One entry per (chain, registry, community), shared by every component that uses the hook: one read, one
 * schedule of new attempts, and a Retry from any page reaches all of them. Dropped with its last subscriber.
 */
const entries = new Map<string, Entry>();

function publish(entry: Entry, next: Partial<ModulesSnapshot>) {
  entry.snapshot = { ...entry.snapshot, ...next };
  entry.listeners.forEach((listener) => listener());
}

function runRead(key: string, entry: Entry) {
  if (entry.running) return;
  if (entry.timer) clearTimeout(entry.timer);
  entry.timer = null;
  entry.running = true;
  publish(entry, { isFetching: true });
  void entry.read().then(
    (data) => {
      entry.running = false;
      if (entries.get(key) !== entry) return;
      entry.failures = 0;
      entry.readAt = Date.now();
      publish(entry, { modules: mapModules(data), isLoading: false, isFetching: false, isError: false, error: null });
    },
    (readError: unknown) => {
      entry.running = false;
      if (entries.get(key) !== entry) return;
      // A failed re-read of modules already known keeps them: the next mount tries again
      if (entry.snapshot.modules) return publish(entry, { isFetching: false });
      const delay = MODULE_READ_RETRY_DELAYS_MS[entry.failures];
      entry.failures += 1;
      if (delay !== undefined) entry.timer = setTimeout(() => runRead(key, entry), delay);
      publish(entry, {
        modules: null,
        isLoading: false,
        isFetching: false,
        isError: true,
        error: readError instanceof Error ? readError : new Error(String(readError))
      });
    }
  );
}

function subscribe(key: string, read: Reader, listener: () => void): () => void {
  let entry = entries.get(key);
  if (!entry) {
    entry = { snapshot: LOADING, listeners: new Set(), read, readAt: 0, failures: 0, timer: null, running: false };
    entries.set(key, entry);
    runRead(key, entry);
  } else if (entry.snapshot.modules && Date.now() - entry.readAt > MODULE_READ_STALE_MS) {
    // Stale while revalidate: a new page mount reads again in the background
    runRead(key, entry);
  }
  entry.listeners.add(listener);
  const subscribed = entry;
  return () => {
    subscribed.listeners.delete(listener);
    if (subscribed.listeners.size > 0) return;
    if (subscribed.timer) clearTimeout(subscribed.timer);
    if (entries.get(key) === subscribed) entries.delete(key);
  };
}

/** Starts the read again now, with a fresh set of automatic attempts (a Retry button). */
function retry(key: string) {
  const entry = entries.get(key);
  if (!entry) return;
  entry.failures = 0;
  runRead(key, entry);
}

export function useCommunityModules({ communityId, chainId, enabled = true }: HookParams) {
  const publicClient = useCachedPublicClient();

  const communityRegistry = useMemo(() => {
    try {
      return getContractConfig("communityRegistry", chainId);
    } catch {
      return null;
    }
  }, [chainId]);

  const validCommunityId = Number.isFinite(communityId) && (communityId as number) > 0;
  const canQuery = Boolean(enabled && communityRegistry && validCommunityId && publicClient.raw);
  // Modules belong to the (chain, community) they were read for: after a switch the previous community's
  // modules are never exposed while the next lookup runs.
  const key = canQuery ? `${chainId ?? "none"}:${communityRegistry!.address}:${communityId}` : null;

  // The reader is built from the values of this key only: an entry created with it never reads another
  // community, whatever its subscribers render later (SHI-358 review).
  const keyed = useRef<{ key: string | null; read: Reader | null }>({ key: null, read: null });
  if (keyed.current.key !== key) {
    const registry = communityRegistry;
    const client = publicClient;
    const id = communityId;
    keyed.current = {
      key,
      read:
        key && registry
          ? () =>
              client.readContract(
                { address: registry.address, abi: registry.abi, functionName: "getCommunityModules", args: [BigInt(id as number)] },
                20_000
              )
          : null
    };
  }
  const read = keyed.current.key === key ? keyed.current.read : null;

  const subscribeKey = useCallback(
    (listener: () => void) => (key && read ? subscribe(key, read, listener) : () => undefined),
    [key, read]
  );
  const getSnapshot = useCallback(() => (key ? entries.get(key)?.snapshot ?? LOADING : IDLE), [key]);
  const snapshot = useSyncExternalStore(subscribeKey, getSnapshot, getSnapshot);

  /** Looks the modules up again, for a Retry after `isError`. */
  const refetch = useCallback(() => {
    if (key) retry(key);
  }, [key]);

  return { ...snapshot, refetch };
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
