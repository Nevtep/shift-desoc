import { getAddress } from "viem";

import { indexerNetwork } from "./indexer-network.js";

export type StartupEnvInput = {
  /** A name of config/networks.json. */
  network: string;
  communityRegistryAddressRaw?: string;
  communityRegistryStartBlockRaw?: string;
  communityRegistryChainIdRaw?: string;
};

export type StartupEnvValidation = {
  communityRegistryAddress: `0x${string}`;
  startBlock: number;
};

export const validateStartupEnv = (input: StartupEnvInput): StartupEnvValidation => {
  if (!input.communityRegistryAddressRaw) {
    throw new Error("Missing required env COMMUNITY_REGISTRY_ADDRESS");
  }

  if (!input.communityRegistryStartBlockRaw) {
    throw new Error("Missing required env COMMUNITY_REGISTRY_START_BLOCK");
  }

  let communityRegistryAddress: `0x${string}`;
  try {
    communityRegistryAddress = getAddress(input.communityRegistryAddressRaw) as `0x${string}`;
  } catch {
    throw new Error("Invalid COMMUNITY_REGISTRY_ADDRESS format");
  }

  if (communityRegistryAddress === "0x0000000000000000000000000000000000000000") {
    throw new Error("Invalid COMMUNITY_REGISTRY_ADDRESS: zero address is not allowed");
  }

  const startBlock = Number.parseInt(input.communityRegistryStartBlockRaw, 10);
  if (!Number.isFinite(startBlock) || startBlock < 0) {
    throw new Error("Invalid COMMUNITY_REGISTRY_START_BLOCK: expected non-negative integer");
  }

  const { chainId } = indexerNetwork({ PONDER_NETWORK: input.network });
  if (input.communityRegistryChainIdRaw && input.communityRegistryChainIdRaw !== String(chainId)) {
    throw new Error(`Invalid COMMUNITY_REGISTRY_CHAIN_ID for ${input.network} network`);
  }

  return { communityRegistryAddress, startBlock };
};
