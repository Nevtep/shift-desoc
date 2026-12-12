import {
  getDefaultChainId,
  getStableTokenOptions as getChainStableTokens,
  isChainEnabled
} from "../chains/registry";
import type { StableTokenOption } from "../chains/registry";

export type { StableTokenOption };

/**
 * USDC options for the wizard. A wallet on a chain this deployment does not enable (preflight blocks the deploy there)
 * sees the default chain's options instead of an empty picker. An enabled chain without a listed token gets none:
 * another chain's token address must never reach its deploy.
 */
export function getStableTokenOptions(chainId: number): StableTokenOption[] {
  const own = getChainStableTokens(chainId);
  if (own.length > 0 || isChainEnabled(chainId)) return own;
  return getChainStableTokens(getDefaultChainId());
}
