import { getDefaultChainId, txExplorerUrl as registryTxExplorerUrl } from "../chains/registry";

/** Explorer link for a transaction; an unknown chain falls back to the deployment's default chain explorer. */
export function txExplorerUrl(chainId: number, txHash: string): string {
  return (
    registryTxExplorerUrl(chainId, txHash) ??
    registryTxExplorerUrl(getDefaultChainId(), txHash) ??
    txHash
  );
}
