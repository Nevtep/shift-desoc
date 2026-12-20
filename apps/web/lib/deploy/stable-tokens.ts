import {
  getDefaultChainId,
  getStableTokenOptions as getChainStableTokens
} from "../chains/registry";
import type { StableTokenOption } from "../chains/registry";

export type { StableTokenOption };

/**
 * USDC options for the wizard: the ones of the network of the Manager, wherever the wallet is (preflight blocks the deploy
 * from another one). Another network's token address must never reach a deploy.
 */
export function getStableTokenOptions(): StableTokenOption[] {
  return getChainStableTokens(getDefaultChainId());
}
