import type { Abi, Address, PublicClient } from "viem";

import { getContractAddress } from "../contracts";
import { getChromeI18n } from "../i18n-chrome";
import { COMMUNITY_REGISTRY_ABI, PARAM_CONTROLLER_ABI } from "./compiled-abis";
import { getWizardPrereqsI18n } from "./i18n-wizard-prereqs";
import { juryVrfNetwork } from "./jury-randomness";
import { getOrFetchPersistentCache } from "./persistent-cache";
import type { FundingAssessment, PreflightAssessment, ProbeStatus, SharedInfraStatus } from "./types";

const PREFLIGHT_PROBE_TTL_MS = 45_000;

export type FundsEstimateInput = {
  estimatedTxCount: number;
  estimatedGasPerTx: bigint;
  maxFeePerGasWei: bigint;
  currentBalanceWei: bigint;
  bufferMultiplierBps?: number;
};

export function estimateFunding(input: FundsEstimateInput): FundingAssessment {
  const bufferMultiplierBps = input.bufferMultiplierBps ?? 12500;
  const baseRequiredWei = BigInt(input.estimatedTxCount) * input.estimatedGasPerTx * input.maxFeePerGasWei;
  const requiredWei = (baseRequiredWei * BigInt(bufferMultiplierBps)) / 10_000n;
  const isSufficient = input.currentBalanceWei >= requiredWei;
  return {
    requiredWei,
    currentBalanceWei: input.currentBalanceWei,
    bufferMultiplierBps,
    estimatedTxCount: input.estimatedTxCount,
    estimatedGasPerTx: input.estimatedGasPerTx,
    maxFeePerGasWei: input.maxFeePerGasWei,
    isSufficient,
    recommendedAdditionalWei: isSufficient ? undefined : requiredWei - input.currentBalanceWei
  };
}

async function probe(
  publicClient: PublicClient,
  chainId: number,
  address: Address,
  abi: Abi,
  functionName: string
): Promise<ProbeStatus> {
  const cacheKey = `preflight:probe:${chainId}:${address.toLowerCase()}:${functionName}`;
  return getOrFetchPersistentCache(cacheKey, PREFLIGHT_PROBE_TTL_MS, async () => {
    const code = await publicClient.getBytecode({ address });
    if (!code || code === "0x") {
      return { address, hasCode: false, abiProbePassed: false, reason: "Missing bytecode" };
    }

    try {
      await publicClient.readContract({
        address,
        abi,
        functionName,
        args: []
      });
      return { address, hasCode: true, abiProbePassed: true };
    } catch {
      return { address, hasCode: true, abiProbePassed: false, reason: `ABI probe failed: ${functionName}` };
    }
  });
}

type Bundle = { bytecode: string };

/** The factories of the wizard's settings, with their environment variable and the bundled code the wizard calls them with. */
const LAYER_FACTORIES = {
  governanceLayerFactory: { name: "GovernanceLayerFactory", env: "NEXT_PUBLIC_GOVERNANCE_LAYER_FACTORY", bundle: (): Promise<Bundle> => import("./bundled-contracts/GovernanceLayerFactory.json") },
  verificationLayerFactory: { name: "VerificationLayerFactory", env: "NEXT_PUBLIC_VERIFICATION_LAYER_FACTORY", bundle: (): Promise<Bundle> => import("./bundled-contracts/VerificationLayerFactory.json") },
  economicLayerFactory: { name: "EconomicLayerFactory", env: "NEXT_PUBLIC_ECONOMIC_LAYER_FACTORY", bundle: (): Promise<Bundle> => import("./bundled-contracts/EconomicLayerFactory.json") },
  commerceLayerFactory: { name: "CommerceLayerFactory", env: "NEXT_PUBLIC_COMMERCE_LAYER_FACTORY", bundle: (): Promise<Bundle> => import("./bundled-contracts/CommerceLayerFactory.json") },
  coordinationLayerFactory: { name: "CoordinationLayerFactory", env: "NEXT_PUBLIC_COORDINATION_LAYER_FACTORY", bundle: (): Promise<Bundle> => import("./bundled-contracts/CoordinationLayerFactory.json") }
} as const;

type LayerFactoryKey = keyof typeof LAYER_FACTORIES;

/** The metadata solc appends to the code: it changes with comments and file names, not with behaviour. */
export const withoutMetadata = (code: string) =>
  code.toLowerCase().replace(/^0x/, "").replace(/a2646970667358221220[0-9a-f]{64}64736f6c6343[0-9a-f]{6}0033/g, "");

/**
 * Whether the address runs the bundled factory. The factories have no immutables, so the code on chain is the end of the
 * bundled creation code, metadata aside.
 */
async function probeLayerFactory(publicClient: PublicClient, chainId: number, key: LayerFactoryKey, address: Address): Promise<ProbeStatus> {
  const cacheKey = `preflight:factory:${chainId}:${key}:${address.toLowerCase()}`;
  return getOrFetchPersistentCache(cacheKey, PREFLIGHT_PROBE_TTL_MS, async () => {
    const code = await publicClient.getBytecode({ address });
    if (!code || code === "0x") {
      return { address, hasCode: false, abiProbePassed: false, reason: "Missing bytecode" };
    }
    const { bytecode } = await LAYER_FACTORIES[key].bundle();
    const current = withoutMetadata(bytecode).endsWith(withoutMetadata(code));
    return { address, hasCode: true, abiProbePassed: current, outdated: !current };
  });
}

export async function probeSharedInfra(publicClient: PublicClient, chainId: number): Promise<SharedInfraStatus> {
  try {
    const resolveOptionalAddress = (key: string): Address | undefined => {
      try {
        return getContractAddress(key as never, chainId);
      } catch {
        return undefined;
      }
    };

    const paramController = getContractAddress("paramController", chainId);
    const communityRegistry = getContractAddress("communityRegistry", chainId);

    const probeFactory = async (key: LayerFactoryKey): Promise<ProbeStatus> => {
      const address = resolveOptionalAddress(key);
      if (!address) {
        return { hasCode: false, abiProbePassed: false, reason: "Address resolution failed" };
      }
      return probeLayerFactory(publicClient, chainId, key, address);
    };

    const [pc, cr, govFactory, verFactory, ecoFactory, comFactory, coordFactory] = await Promise.all([
      probe(publicClient, chainId, paramController, PARAM_CONTROLLER_ABI, "communityRegistry"),
      probe(publicClient, chainId, communityRegistry, COMMUNITY_REGISTRY_ABI, "nextCommunityId"),
      probeFactory("governanceLayerFactory"),
      probeFactory("verificationLayerFactory"),
      probeFactory("economicLayerFactory"),
      probeFactory("commerceLayerFactory"),
      probeFactory("coordinationLayerFactory")
    ]);

    const isUsable = pc.hasCode && pc.abiProbePassed && cr.hasCode && cr.abiProbePassed;
    return {
      addressesPresent: true,
      paramController: pc,
      communityRegistry: cr,
      governanceLayerFactory: govFactory,
      verificationLayerFactory: verFactory,
      economicLayerFactory: ecoFactory,
      commerceLayerFactory: comFactory,
      coordinationLayerFactory: coordFactory,
      isUsable
    };
  } catch {
    const unavailable: ProbeStatus = { hasCode: false, abiProbePassed: false, reason: "Address resolution failed" };
    return {
      addressesPresent: false,
      paramController: unavailable,
      communityRegistry: unavailable,
      governanceLayerFactory: unavailable,
      verificationLayerFactory: unavailable,
      economicLayerFactory: unavailable,
      commerceLayerFactory: unavailable,
      coordinationLayerFactory: unavailable,
      isUsable: false
    };
  }
}

export type BuildPreflightInput = {
  walletConnected: boolean;
  connectedAddress?: `0x${string}`;
  chainId: number;
  supportedChainIds: number[];
  sharedInfra: SharedInfraStatus;
  funding: FundingAssessment;
  /** The community's contracts are already deployed (a run that continues), so the factories are not called again. */
  stackDeployed?: boolean;
};

export function buildPreflightAssessment(input: BuildPreflightInput): PreflightAssessment {
  const supportedNetwork = input.supportedChainIds.includes(input.chainId);
  const blockingReasons: string[] = [];
  const missingRequiredFactory =
    !input.sharedInfra.governanceLayerFactory.hasCode ||
    !input.sharedInfra.verificationLayerFactory.hasCode ||
    !input.sharedInfra.economicLayerFactory.hasCode ||
    !input.sharedInfra.commerceLayerFactory.hasCode ||
    !input.sharedInfra.coordinationLayerFactory.hasCode;

  if (!input.walletConnected) blockingReasons.push("Connect wallet to start deployment.");
  if (!supportedNetwork) blockingReasons.push("Switch to a supported network.");
  if (supportedNetwork && !input.sharedInfra.isUsable) {
    blockingReasons.push("Shared infrastructure is missing or invalid.");
  }
  if (supportedNetwork && input.sharedInfra.isUsable && missingRequiredFactory) {
    blockingReasons.push("One or more layer factory addresses are missing or invalid.");
  }
  // SHI-348: without a Chainlink VRF wrapper no jury could be drawn, so no work could be submitted.
  if (supportedNetwork && !juryVrfNetwork(input.chainId)) {
    blockingReasons.push(getWizardPrereqsI18n().juryVrf.missingWrapper(input.chainId));
  }
  const outdated = (Object.keys(LAYER_FACTORIES) as LayerFactoryKey[]).filter((key) => input.sharedInfra[key].outdated);
  if (supportedNetwork && outdated.length > 0 && !input.stackDeployed) {
    const named = outdated.map((key) => `${LAYER_FACTORIES[key].name} (${LAYER_FACTORIES[key].env})`).join(", ");
    blockingReasons.push(getChromeI18n().deployPreflight.outdatedFactories(named));
  }
  if (!input.funding.isSufficient) blockingReasons.push("Insufficient native token balance for estimated deployment cost.");

  return {
    walletConnected: input.walletConnected,
    connectedAddress: input.connectedAddress,
    supportedNetwork,
    chainId: input.chainId,
    sharedInfra: input.sharedInfra,
    funding: input.funding,
    blockingReasons
  };
}
