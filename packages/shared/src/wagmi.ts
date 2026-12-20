import { http, createConfig } from "wagmi";
import { arbitrum, arbitrumSepolia, base, baseSepolia, mainnet, sepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";
import { walletConnect } from "wagmi/connectors";

import type { Config as WagmiConfig } from "wagmi";

import list from "../../../config/networks.json";
import { getEnv, type ShiftEnv } from "./env";

export type CreateShiftConfigOptions = {
  env?: ShiftEnv;
  /**
   * Chain ids the wallet layer must support (the Manager passes its chain registry's enabled ids).
   * Defaults to the default network of config/networks.json.
   */
  chainIds?: readonly number[];
};

/** Wallet definitions of the networks of config/networks.json; a test checks that none is missing. */
const SUPPORTED_WAGMI_CHAINS = [baseSepolia, base, arbitrumSepolia, arbitrum, sepolia, mainnet] as const;
const NETWORKS = Object.values(list.networks);
const DEFAULT_CHAIN_ID = list.networks[list.default as keyof typeof list.networks].id;

function resolveChains(chainIds: readonly number[] | undefined) {
  const ids = chainIds && chainIds.length > 0 ? chainIds : [DEFAULT_CHAIN_ID];
  return ids.map((id) => {
    const chain = SUPPORTED_WAGMI_CHAINS.find((candidate) => candidate.id === id);
    if (!chain) throw new Error(`Chain id ${id} is not supported by the wallet configuration.`);
    return chain;
  });
}

/**
 * RPC endpoint of a network (SHI-205, SHI-349). Browsers can only see `NEXT_PUBLIC_*` values, so the dedicated client
 * variable (a domain-restricted key) wins there; server rendering prefers the private one. The public endpoint of the
 * list is the last resort (it rate-limits and rejects ranges).
 */
export function resolveRpcUrl({ chainId, env, isBrowser }: { chainId: number; env: Partial<ShiftEnv>; isBrowser: boolean }): string {
  const network = NETWORKS.find((candidate) => candidate.id === chainId);
  if (!network) throw new Error(`Chain id ${chainId} is not in config/networks.json.`);
  const values = env as Record<string, string | undefined>;
  const [client, server] = [`NEXT_PUBLIC_${network.rpcEnv}`, network.rpcEnv].map((variable) => {
    const value = values[variable];
    if (value && !URL.canParse(value)) throw new Error(`${variable} is not a valid URL.`);
    return value;
  });
  return (isBrowser ? (client ?? server) : (server ?? client)) ?? network.publicRpc;
}

export function createShiftConfig({ env, chainIds }: CreateShiftConfigOptions = {}): WagmiConfig {
  const isBrowser = typeof window !== "undefined";

  const projectId =
    env?.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
    env?.WALLETCONNECT_PROJECT_ID ??
    process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
    process.env.WALLETCONNECT_PROJECT_ID;

  const chains = resolveChains(chainIds);

  const transports: Record<number, ReturnType<typeof http>> = Object.fromEntries(
    chains.map((chain) => [chain.id, http(resolveRpcUrl({ chainId: chain.id, env: env ?? getEnv(), isBrowser }))])
  );

  const connectors = [injected({ shimDisconnect: true })];

  // Avoid initializing WalletConnect core on the server (SSR/edge) to prevent duplicate cores
  // and Fast Refresh re-initialization warnings.
  if (projectId && isBrowser) {
    const origin = typeof window !== "undefined" ? window.location.origin : "https://localhost";
    connectors.push(
      walletConnect({
        projectId,
        showQrModal: true,
        metadata: {
          name: "Shift DeSoc",
          description: "Shift community coordination and governance",
          url: origin,
          icons: [`${origin}/favicon.ico`]
        }
      }) as unknown as (typeof connectors)[number]
    );
  }

  return createConfig({
    chains: chains as unknown as readonly [(typeof chains)[number], ...(typeof chains)[number][]],
    transports,
    connectors: connectors as unknown as typeof connectors,
    // Coalesce the many small contract reads a page issues (one per list row) into a single multicall eth_call.
    batch: { multicall: { wait: 16 } },
    // Enable SSR-safe hydration so wagmi defers setState to effects instead of render.
    ssr: true
  });
}
