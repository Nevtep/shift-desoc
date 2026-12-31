import list from "../../../../config/networks.json";

/**
 * Chain registry (SHI-234): what the Manager reads of `config/networks.json`, the list shared with the scripts and the
 * indexer (SHI-349). Consumers import from this module.
 * The set of chains this deployment supports comes from `NEXT_PUBLIC_CHAIN_IDS` (default: the default of the list),
 * so enabling another network is a configuration change, never a code edit.
 */

export type StableTokenOption = { label: string; address: string };

export type ChainInfo = {
  id: number;
  name: string;
  /** True for production networks where real value moves. */
  isProduction: boolean;
  explorerBaseUrl: string;
  /** Variable with the RPC address the browser uses. */
  rpcVariable: string;
  nativeSymbol: string;
  usdc?: StableTokenOption;
  /** Short name in Safe{Wallet}; null when it does not serve the network. */
  safePrefix: string | null;
  /** Chainlink VRF; null when juries cannot be drawn there. */
  juryVrf: { wrapper: string; confirmations: number } | null;
  /** Most gas one transaction may ask for. */
  maxTxGas: bigint;
};

const DEFAULT_ID = list.networks[list.default as keyof typeof list.networks].id;

export const CHAINS: Readonly<Record<number, ChainInfo>> = Object.fromEntries(
  Object.values(list.networks).map((network) => [
    network.id,
    {
      id: network.id,
      name: network.name,
      isProduction: network.isProduction,
      explorerBaseUrl: network.explorer,
      rpcVariable: `NEXT_PUBLIC_${network.rpcEnv}`,
      nativeSymbol: network.nativeCurrency.symbol,
      ...(network.usdc ? { usdc: { label: `USDC (${network.name})`, address: network.usdc } } : {}),
      safePrefix: network.safePrefix,
      juryVrf: network.juryVrf,
      maxTxGas: BigInt(network.maxTxGas)
    }
  ])
);

/**
 * Parses `NEXT_PUBLIC_CHAIN_IDS`. Unset/blank means the default network only; unknown or malformed ids throw.
 * Test networks go first, whatever the order: the contract addresses of the environment belong to the first one, so they
 * reach a production network only when it is listed without a test network, and then alone.
 */
export function parseEnabledChainIds(raw: string | undefined): number[] {
  if (!raw || raw.trim() === "") return [DEFAULT_ID];
  const ids: number[] = [];
  for (const part of raw.split(",")) {
    const token = part.trim();
    if (token === "") continue;
    const id = /^\d+$/.test(token) ? Number(token) : Number.NaN;
    if (!Number.isInteger(id) || !CHAINS[id]) {
      throw new Error(
        `NEXT_PUBLIC_CHAIN_IDS contains an unknown chain id "${token}". Known ids: ${Object.keys(CHAINS).join(", ")}.`
      );
    }
    if (!ids.includes(id)) ids.push(id);
  }
  if (ids.length === 0) return [DEFAULT_ID];
  const testNetworks = ids.filter((id) => !CHAINS[id].isProduction);
  if (testNetworks.length === 0 && ids.length > 1) {
    throw new Error(`NEXT_PUBLIC_CHAIN_IDS may have only one production network: the contract addresses belong to one. Received: ${ids.join(", ")}.`);
  }
  return [...testNetworks, ...ids.filter((id) => CHAINS[id].isProduction)];
}

/** Read at call time; Next.js inlines the literal `process.env.NEXT_PUBLIC_CHAIN_IDS` in client bundles. */
export function getEnabledChainIds(): number[] {
  return parseEnabledChainIds(process.env.NEXT_PUBLIC_CHAIN_IDS);
}

export function getEnabledChains(): ChainInfo[] {
  return getEnabledChainIds().map((id) => CHAINS[id]);
}

/**
 * The network of the Manager: the first enabled one, a test network if there is one. The contract addresses of the environment
 * belong to it, so every read, simulation and write goes there, and a wallet elsewhere is asked to switch.
 */
export function getDefaultChainId(): number {
  return getEnabledChainIds()[0];
}

export function getChain(chainId: number): ChainInfo | undefined {
  return CHAINS[chainId];
}

export function getChainName(chainId: number): string {
  return CHAINS[chainId]?.name ?? `Chain ${chainId}`;
}

/** Most gas one transaction may ask for on the network. */
export function getMaxTxGas(chainId: number): bigint {
  return (CHAINS[chainId] ?? CHAINS[DEFAULT_ID]).maxTxGas;
}

/** The currency the network charges in. */
export function getNativeSymbol(chainId: number): string {
  return CHAINS[chainId]?.nativeSymbol ?? "";
}

export function txExplorerUrl(chainId: number, txHash: string): string | undefined {
  const base = CHAINS[chainId]?.explorerBaseUrl;
  return base ? `${base}/tx/${txHash}` : undefined;
}

export function addressExplorerUrl(chainId: number, address: string): string | undefined {
  const base = CHAINS[chainId]?.explorerBaseUrl;
  return base ? `${base}/address/${address}` : undefined;
}

export function getStableTokenOptions(chainId: number): StableTokenOption[] {
  const usdc = CHAINS[chainId]?.usdc;
  return usdc ? [usdc] : [];
}

/**
 * Safety guard for state-changing actions: the chain must be known and explicitly enabled by this
 * deployment. A production chain is therefore never reachable unless the environment
 * lists it in `NEXT_PUBLIC_CHAIN_IDS`.
 */
export function assertChainEnabled(chainId: number): ChainInfo {
  const chain = CHAINS[chainId];
  const enabled = getEnabledChainIds();
  if (!chain || !enabled.includes(chainId)) {
    throw new Error(
      `Chain ${chainId} is not enabled for this deployment. Enabled chains: ${enabled
        .map((id) => `${CHAINS[id].name} (${id})`)
        .join(", ")}.`
    );
  }
  return chain;
}
