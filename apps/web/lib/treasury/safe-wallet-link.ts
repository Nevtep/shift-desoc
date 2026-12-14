import { arbitrum, base, baseSepolia, mainnet, optimism, sepolia } from "viem/chains";

/** Safe{Wallet} short chain names (the `safe=<shortName>:<address>` prefix). Unknown chains have no hosted UI. */
const SAFE_WALLET_CHAIN_PREFIX: Record<number, string> = {
  [mainnet.id]: "eth",
  [optimism.id]: "oeth",
  [base.id]: "base",
  [arbitrum.id]: "arb1",
  [baseSepolia.id]: "basesep",
  [sepolia.id]: "sep",
};

/** SHI-247 S8: link to the Safe in the hosted Safe{Wallet} UI, or null when the chain has no hosted UI. */
export function safeWalletUrl(chainId: number, safe: string): string | null {
  const prefix = SAFE_WALLET_CHAIN_PREFIX[chainId];
  return prefix ? `https://app.safe.global/home?safe=${prefix}:${safe}` : null;
}
