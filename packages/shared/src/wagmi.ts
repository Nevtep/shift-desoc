import { http, createConfig } from "wagmi";
import { base, baseSepolia, mainnet, sepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";
import { walletConnect } from "wagmi/connectors";

import type { Config as WagmiConfig } from "wagmi";

import type { ShiftEnv } from "./env";

export type CreateShiftConfigOptions = {
  env?: ShiftEnv;
  /**
   * Chain ids the wallet layer must support (the Manager passes its chain registry's enabled ids).
   * Defaults to Base Sepolia only.
   */
  chainIds?: readonly number[];
};

const SUPPORTED_WAGMI_CHAINS = [baseSepolia, base, sepolia, mainnet] as const;

function resolveChains(chainIds: readonly number[] | undefined) {
  const ids = chainIds && chainIds.length > 0 ? chainIds : [baseSepolia.id];
  return ids.map((id) => {
    const chain = SUPPORTED_WAGMI_CHAINS.find((candidate) => candidate.id === id);
    if (!chain) throw new Error(`Chain id ${id} is not supported by the wallet configuration.`);
    return chain;
  });
}

export type BaseSepoliaRpcInput = {
  env?: Pick<ShiftEnv, "RPC_BASE_SEPOLIA" | "NEXT_PUBLIC_RPC_BASE_SEPOLIA">;
  isBrowser: boolean;
  /** Public chain endpoint used when nothing is configured. */
  fallback?: string;
};

/**
 * Base Sepolia RPC endpoint (SHI-205). Browsers can only see `NEXT_PUBLIC_*` values, so the dedicated
 * client variable (a domain-restricted key) wins there; server rendering prefers the private
 * `RPC_BASE_SEPOLIA`. The public endpoint is the last resort (it rate-limits and rejects ranges).
 */
export function resolveBaseSepoliaRpcUrl({ env, isBrowser, fallback }: BaseSepoliaRpcInput): string | undefined {
  const client = env?.NEXT_PUBLIC_RPC_BASE_SEPOLIA ?? process.env.NEXT_PUBLIC_RPC_BASE_SEPOLIA;
  const server = env?.RPC_BASE_SEPOLIA ?? process.env.RPC_BASE_SEPOLIA;
  return (isBrowser ? (client ?? server) : (server ?? client)) ?? fallback;
}

export function createShiftConfig({ env, chainIds }: CreateShiftConfigOptions = {}): WagmiConfig {
  const isBrowser = typeof window !== "undefined";

  const projectId =
    env?.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
    env?.WALLETCONNECT_PROJECT_ID ??
    process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
    process.env.WALLETCONNECT_PROJECT_ID;

  const chains = resolveChains(chainIds);

  const transports = chains.reduce<Record<number, ReturnType<typeof http>>>(
    (map, chain) => {
      const defaultRpc = chain.rpcUrls?.default?.http?.[0];
      const publicRpc = (chain.rpcUrls as { public?: { http?: readonly string[] } }).public?.http?.[0];

      if (chain.id === baseSepolia.id) {
        const url = resolveBaseSepoliaRpcUrl({ env, isBrowser, fallback: publicRpc ?? defaultRpc });
        if (!url) {
          throw new Error("RPC URL missing for Base Sepolia chain");
        }
        map[chain.id] = http(url);
      } else {
        // Other chains use the chain's default public endpoint until dedicated RPC variables exist.
        map[chain.id] = http(defaultRpc);
      }
      return map;
    },
    {}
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
