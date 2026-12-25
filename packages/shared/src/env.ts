import { z } from "zod";

/** A variable left empty counts as not set. resolveRpcUrl checks the URL, for the networks in use only. */
const rpcUrl = z.preprocess((value) => value || undefined, z.string().optional());

const envSchema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().url().optional(),
  GRAPHQL_URL: z.string().url().optional(),
  NEXT_PUBLIC_GRAPHQL_URL: z.string().url().optional(),
  INDEXER_API_URL: z.string().url().optional(),
  NEXT_PUBLIC_INDEXER_API_URL: z.string().url().optional(),
  NEXT_PUBLIC_CHAIN_IDS: z.string().optional(),
  RPC_BASE_SEPOLIA: rpcUrl,
  RPC_BASE: rpcUrl,
  RPC_ARBITRUM_SEPOLIA: rpcUrl,
  RPC_ARBITRUM_ONE: rpcUrl,
  RPC_SEPOLIA: rpcUrl,
  RPC_ETHEREUM: rpcUrl,
  NEXT_PUBLIC_RPC_BASE_SEPOLIA: rpcUrl,
  NEXT_PUBLIC_RPC_BASE: rpcUrl,
  NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA: rpcUrl,
  NEXT_PUBLIC_RPC_ARBITRUM_ONE: rpcUrl,
  NEXT_PUBLIC_RPC_SEPOLIA: rpcUrl,
  NEXT_PUBLIC_RPC_ETHEREUM: rpcUrl,
  PINATA_JWT: z.string().optional(),
  NEXT_PUBLIC_IPFS_GATEWAY: z.string().url().optional(),
  WALLETCONNECT_PROJECT_ID: z.string().optional(),
  NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID: z.string().optional()
});

let cachedEnv: z.infer<typeof envSchema> | null = null;

export function getEnv() {
  if (!cachedEnv) {
    const parsed = envSchema.parse({
      NODE_ENV: process.env.NODE_ENV,
      DATABASE_URL: process.env.DATABASE_URL,
      GRAPHQL_URL: process.env.GRAPHQL_URL,
      NEXT_PUBLIC_GRAPHQL_URL: process.env.NEXT_PUBLIC_GRAPHQL_URL,
      INDEXER_API_URL: process.env.INDEXER_API_URL,
      NEXT_PUBLIC_INDEXER_API_URL: process.env.NEXT_PUBLIC_INDEXER_API_URL,
      NEXT_PUBLIC_CHAIN_IDS: process.env.NEXT_PUBLIC_CHAIN_IDS,
      // One pair for each network of config/networks.json, written out because Next only inlines literal names
      RPC_BASE_SEPOLIA: process.env.RPC_BASE_SEPOLIA,
      RPC_BASE: process.env.RPC_BASE,
      RPC_ARBITRUM_SEPOLIA: process.env.RPC_ARBITRUM_SEPOLIA,
      RPC_ARBITRUM_ONE: process.env.RPC_ARBITRUM_ONE,
      RPC_SEPOLIA: process.env.RPC_SEPOLIA,
      RPC_ETHEREUM: process.env.RPC_ETHEREUM,
      NEXT_PUBLIC_RPC_BASE_SEPOLIA: process.env.NEXT_PUBLIC_RPC_BASE_SEPOLIA,
      NEXT_PUBLIC_RPC_BASE: process.env.NEXT_PUBLIC_RPC_BASE,
      NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA: process.env.NEXT_PUBLIC_RPC_ARBITRUM_SEPOLIA,
      NEXT_PUBLIC_RPC_ARBITRUM_ONE: process.env.NEXT_PUBLIC_RPC_ARBITRUM_ONE,
      NEXT_PUBLIC_RPC_SEPOLIA: process.env.NEXT_PUBLIC_RPC_SEPOLIA,
      NEXT_PUBLIC_RPC_ETHEREUM: process.env.NEXT_PUBLIC_RPC_ETHEREUM,
      PINATA_JWT: process.env.PINATA_JWT,
      NEXT_PUBLIC_IPFS_GATEWAY: process.env.NEXT_PUBLIC_IPFS_GATEWAY,
      WALLETCONNECT_PROJECT_ID: process.env.WALLETCONNECT_PROJECT_ID,
      NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID:
        process.env.NEXT_PUBLIC_WALLETCONNECT_PROJECT_ID
    });
    cachedEnv = parsed;
  }

  return cachedEnv;
}

export type ShiftEnv = ReturnType<typeof getEnv>;
