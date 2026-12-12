import { getDefaultChainId, getStableTokenOptions as getChainStableTokens } from "../chains/registry";
import type { StableTokenOption } from "../chains/registry";

export type { StableTokenOption };

/**
 * USDC options for the wizard. A wallet on a chain with no listed token (preflight blocks the deploy there anyway)
 * sees the options of the deployment's default chain instead of an empty picker.
 */
export function getStableTokenOptions(chainId: number): StableTokenOption[] {
  const own = getChainStableTokens(chainId);
  return own.length > 0 ? own : getChainStableTokens(getDefaultChainId());
}
