import type { Abi, Address } from "viem";
import { getAddress } from "viem";

import { getChainName, getDefaultChainId } from "./chains/registry";

import communityRegistryArtifact from "../abis/CommunityRegistry.json" assert { type: "json" };
import requestHubArtifact from "../abis/RequestHub.json" assert { type: "json" };
import draftsManagerArtifact from "../abis/DraftsManager.json" assert { type: "json" };
import engagementsArtifact from "../abis/Engagements.json" assert { type: "json" };
import governorArtifact from "../abis/ShiftGovernor.json" assert { type: "json" };
import valuableActionRegistryArtifact from "../abis/ValuableActionRegistry.json" assert { type: "json" };

type LayerFactoryKey =
  | "governanceLayerFactory"
  | "verificationLayerFactory"
  | "economicLayerFactory"
  | "commerceLayerFactory"
  | "coordinationLayerFactory";

type EnvBackedContractKey =
  | LayerFactoryKey
  | "communityRegistry"
  | "paramController"
  | "bootstrapCoordinator";

type ContractKey =
  | LayerFactoryKey
  | "communityRegistry"
  | "paramController"
  | "accessManager"
  | "governor"
  | "timelock"
  | "requestHub"
  | "draftsManager"
  | "engagements"
  | "positionManager"
  | "valuableActionRegistry"
  | "verifierPowerToken"
  | "verifierElection"
  | "verifierManager"
  | "valuableActionSBT"
  | "treasuryAdapter"
  | "communityToken"
  | "marketplace"
  | "revenueRouter"
  | "bootstrapCoordinator";

const ENV_BY_KEY: Record<EnvBackedContractKey, string> = {
  communityRegistry: "NEXT_PUBLIC_COMMUNITY_REGISTRY",
  paramController: "NEXT_PUBLIC_PARAM_CONTROLLER",
  bootstrapCoordinator: "NEXT_PUBLIC_BOOTSTRAP_COORDINATOR",
  governanceLayerFactory: "NEXT_PUBLIC_GOVERNANCE_LAYER_FACTORY",
  verificationLayerFactory: "NEXT_PUBLIC_VERIFICATION_LAYER_FACTORY",
  economicLayerFactory: "NEXT_PUBLIC_ECONOMIC_LAYER_FACTORY",
  commerceLayerFactory: "NEXT_PUBLIC_COMMERCE_LAYER_FACTORY",
  coordinationLayerFactory: "NEXT_PUBLIC_COORDINATION_LAYER_FACTORY"
};

const ENV_VALUE_BY_KEY: Record<EnvBackedContractKey, string | undefined> = {
  communityRegistry: process.env.NEXT_PUBLIC_COMMUNITY_REGISTRY,
  paramController: process.env.NEXT_PUBLIC_PARAM_CONTROLLER,
  bootstrapCoordinator: process.env.NEXT_PUBLIC_BOOTSTRAP_COORDINATOR,
  governanceLayerFactory: process.env.NEXT_PUBLIC_GOVERNANCE_LAYER_FACTORY,
  verificationLayerFactory: process.env.NEXT_PUBLIC_VERIFICATION_LAYER_FACTORY,
  economicLayerFactory: process.env.NEXT_PUBLIC_ECONOMIC_LAYER_FACTORY,
  commerceLayerFactory: process.env.NEXT_PUBLIC_COMMERCE_LAYER_FACTORY,
  coordinationLayerFactory: process.env.NEXT_PUBLIC_COORDINATION_LAYER_FACTORY
};

const requestHubAbi = requestHubArtifact.abi as Abi;
const communityRegistryAbi = communityRegistryArtifact.abi as Abi;

const engagementsAbi = engagementsArtifact.abi as Abi;
const governorAbi = governorArtifact.abi as Abi;
const draftsManagerAbi = draftsManagerArtifact.abi as Abi;
const valuableActionRegistryAbi = valuableActionRegistryArtifact.abi as Abi;

export const CONTRACTS = {
  requestHub: {
    key: "requestHub" as ContractKey,
    abi: requestHubAbi
  },
  engagements: {
    key: "engagements" as ContractKey,
    abi: engagementsAbi
  },
  governor: {
    key: "governor" as ContractKey,
    abi: governorAbi
  },
  draftsManager: {
    key: "draftsManager" as ContractKey,
    abi: draftsManagerAbi
  },
  communityRegistry: {
    key: "communityRegistry" as ContractKey,
    abi: communityRegistryAbi
  },
  valuableActionRegistry: {
    key: "valuableActionRegistry" as ContractKey,
    abi: valuableActionRegistryAbi
  }
};

export function getContractAddress(key: ContractKey, chainId?: number): Address {
  // The addresses of the environment belong to one network: the default one
  const deployedOn = getDefaultChainId();
  if ((Number(chainId) || deployedOn) !== deployedOn) {
    throw new Error(`Unsupported chain. Switch to ${getChainName(deployedOn)}.`);
  }

  const envKey = ENV_BY_KEY[key as EnvBackedContractKey];
  if (!envKey) {
    throw new Error(
      `Address for ${key} is not env-backed. Resolve this module address from CommunityRegistry wiring by communityId.`
    );
  }
  const rawAddress = ENV_VALUE_BY_KEY[key as EnvBackedContractKey];
  if (!rawAddress || !/^0x[a-fA-F0-9]{40}$/.test(rawAddress)) {
    throw new Error(`Missing or invalid address for ${key}. Set ${envKey} in .env for the web app.`);
  }

  try {
    return getAddress(rawAddress) as Address;
  } catch {
    throw new Error(`Missing or invalid address for ${key}. Set ${envKey} in .env for the web app.`);
  }
}

export function getContractConfig<TAbi extends Abi>(key: keyof typeof CONTRACTS, chainId?: number) {
  const meta = CONTRACTS[key];
  return {
    address: getContractAddress(meta.key, chainId),
    abi: meta.abi as TAbi
  } as const;
}
