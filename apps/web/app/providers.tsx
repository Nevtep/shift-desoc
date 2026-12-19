"use client";

import {
  QueryClient,
  QueryClientProvider
} from "@tanstack/react-query";
import { GraphQLClient } from "graphql-request";
import {
  PropsWithChildren,
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState
} from "react";
import type { Config as WagmiConfigType } from "wagmi";
import { WagmiProvider } from "wagmi";
import { createShiftConfig, getEnv } from "@shift/shared";
import { getEnabledChainIds } from "../lib/chains/registry";
import { installDevEmptyObjectConsoleFilter } from "../lib/dev-quiet-walletconnect";
import { createDeadlineFetch } from "../lib/graphql/request-deadline";
import { ToastProvider } from "../components/ui/toaster";

const GraphQLClientContext = createContext<GraphQLClient | null>(null);
const ApiBaseUrlContext = createContext<string | null>(null);
const wagmiConfigSingleton: WagmiConfigType = createShiftConfig({ env: getEnv(), chainIds: getEnabledChainIds() });

export function useGraphQLClient() {
  const client = useContext(GraphQLClientContext);
  if (!client) {
    throw new Error("useGraphQLClient must be used within <ShiftProviders>");
  }
  return client;
}

/** Like useApiBaseUrl but null outside <ShiftProviders> (hooks that degrade to "unknown"). */
export function useOptionalApiBaseUrl(): string | null {
  return useContext(ApiBaseUrlContext);
}

export function useApiBaseUrl() {
  const baseUrl = useContext(ApiBaseUrlContext);
  if (!baseUrl) {
    throw new Error("useApiBaseUrl must be used within <ShiftProviders>");
  }
  return baseUrl;
}

export type ShiftProvidersProps = PropsWithChildren<{
  graphqlUrl: string;
  apiBaseUrl: string;
  /** Overrides the indexer request deadline (tests). */
  requestDeadlineMs?: number;
}>;

export function ShiftProviders({
  graphqlUrl,
  apiBaseUrl,
  requestDeadlineMs,
  children
}: ShiftProvidersProps) {
  const [mounted, setMounted] = useState(false);
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            // Tests should surface errors immediately; in prod the default retry behavior is fine.
            retry: process.env.NODE_ENV === "test" ? false : undefined
          }
        }
      })
  );

  const graphClient = useMemo(
    () => new GraphQLClient(graphqlUrl, { fetch: createDeadlineFetch(requestDeadlineMs) }),
    [graphqlUrl, requestDeadlineMs]
  );

  // Defer Wagmi/WalletConnect setup until after mount to avoid setState warnings during hydration.
  useEffect(() => setMounted(true), []);

  useEffect(() => {
    return installDevEmptyObjectConsoleFilter();
  }, []);

  if (!mounted) {
    return null;
  }

  return (
    <WagmiProvider config={wagmiConfigSingleton}>
      <QueryClientProvider client={queryClient}>
        <GraphQLClientContext.Provider value={graphClient}>
          <ApiBaseUrlContext.Provider value={apiBaseUrl}>
            <ToastProvider>{children}</ToastProvider>
          </ApiBaseUrlContext.Provider>
        </GraphQLClientContext.Provider>
      </QueryClientProvider>
    </WagmiProvider>
  );
}
