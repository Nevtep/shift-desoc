import { http, createConfig } from "wagmi";
import { baseSepolia } from "wagmi/chains";
import { injected } from "wagmi/connectors";
import { walletConnect } from "wagmi/connectors";

import type { Config as WagmiConfig } from "wagmi";

import type { ShiftEnv } from "./env";

export type CreateShiftConfigOptions = {
  env?: ShiftEnv;
};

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

export function createShiftConfig({ env }: CreateShiftConfigOptions = {}): WagmiConfig {
  const isBrowser = typeof window !== "undefined";

  const projectId =
    env?.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
    env?.WALLETCONNECT_PROJECT_ID ??
    process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID ??
    process.env.WALLETCONNECT_PROJECT_ID;

  // Base Sepolia is the supported network for this build; add Base mainnet when deployments are ready.
  const chains = [baseSepolia] as const;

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
    chains,
    transports,
    connectors: connectors as unknown as typeof connectors,
    // Coalesce the many small contract reads a page issues (one per list row) into a single multicall eth_call.
    batch: { multicall: { wait: 16 } },
    // Enable SSR-safe hydration so wagmi defers setState to effects instead of render.
    ssr: true
  });
}
