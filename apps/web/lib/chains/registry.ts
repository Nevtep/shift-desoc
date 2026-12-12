/**
 * Chain registry (SHI-234): the single source of chain facts for the Manager.
 * Every raw chain id, chain name, explorer URL and USDC address lives here; consumers import from this module.
 * The set of chains this deployment supports comes from `NEXT_PUBLIC_CHAIN_IDS` (default: Base Sepolia only),
 * so enabling Base mainnet is a configuration change, never a code edit.
 */

export type StableTokenOption = { label: string; address: string };

export type ChainInfo = {
  id: number;
  name: string;
  /** True for production networks where real value moves. */
  isProduction: boolean;
  explorerBaseUrl: string;
  usdc?: StableTokenOption;
};

const BASE_SEPOLIA_ID = 84532;

export const CHAINS: Readonly<Record<number, ChainInfo>> = {
  [BASE_SEPOLIA_ID]: {
    id: BASE_SEPOLIA_ID,
    name: "Base Sepolia",
    isProduction: false,
    explorerBaseUrl: "https://sepolia.basescan.org",
    usdc: { label: "USDC (Base Sepolia)", address: "0x036CbD53842c5426634e7929541eC2318f3dCF7e" }
  },
  8453: {
    id: 8453,
    name: "Base",
    isProduction: true,
    explorerBaseUrl: "https://basescan.org",
    usdc: { label: "USDC (Base)", address: "0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913" }
  },
  11155111: {
    id: 11155111,
    name: "Ethereum Sepolia",
    isProduction: false,
    explorerBaseUrl: "https://sepolia.etherscan.io"
  },
  1: {
    id: 1,
    name: "Ethereum",
    isProduction: true,
    explorerBaseUrl: "https://etherscan.io"
  }
};

/** Parses `NEXT_PUBLIC_CHAIN_IDS`. Unset/blank means Base Sepolia only; unknown or malformed ids throw. */
export function parseEnabledChainIds(raw: string | undefined): number[] {
  if (!raw || raw.trim() === "") return [BASE_SEPOLIA_ID];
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
  return ids.length > 0 ? ids : [BASE_SEPOLIA_ID];
}

/** Read at call time; Next.js inlines the literal `process.env.NEXT_PUBLIC_CHAIN_IDS` in client bundles. */
export function getEnabledChainIds(): number[] {
  return parseEnabledChainIds(process.env.NEXT_PUBLIC_CHAIN_IDS);
}

export function getEnabledChains(): ChainInfo[] {
  return getEnabledChainIds().map((id) => CHAINS[id]);
}

export function isChainEnabled(chainId: number): boolean {
  return getEnabledChainIds().includes(chainId);
}

/** First enabled chain: the chain the app expects the wallet to be on. */
export function getDefaultChainId(): number {
  return getEnabledChainIds()[0];
}

export function getChain(chainId: number): ChainInfo | undefined {
  return CHAINS[chainId];
}

export function getChainName(chainId: number): string {
  return CHAINS[chainId]?.name ?? `Chain ${chainId}`;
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
 * deployment. A production chain (Base mainnet) is therefore never reachable unless the environment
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
