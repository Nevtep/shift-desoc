import list from "../../../config/networks.json";

/** Deployment file of each network, plus the local Hardhat node. */
export const CHAIN_ID_TO_NETWORK: Record<number, string> = {
  ...Object.fromEntries(Object.entries(list.networks).map(([key, network]) => [network.id, key])),
  31337: "hardhat",
  1337: "hardhat"
};

export const KNOWN_NETWORKS = new Set(Object.values(CHAIN_ID_TO_NETWORK));
export const DEFAULT_NETWORK = list.default;
