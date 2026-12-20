import { getChain } from "../chains/registry";

/** SHI-247 S8: link to the Safe in the hosted Safe{Wallet} UI, or null when the chain has no hosted UI. */
export function safeWalletUrl(chainId: number, safe: string): string | null {
  const prefix = getChain(chainId)?.safePrefix;
  return prefix ? `https://app.safe.global/home?safe=${prefix}:${safe}` : null;
}
