export type TokenSummaryDto = {
  mintedTokens: string;
  mintedBacking: string;
  redeemedTokens: string;
  redeemedBacking: string;
  fees: string;
  treasuryDeposited: string;
  treasuryWithdrawn: string;
};

export type TokenEventDto = { id: string; kind: string; account: string | null; a: string; b: string; c: string; note: string | null; txHash: string; at: string };

export type TokenDto = { communityId: number; summary: TokenSummaryDto; events: TokenEventDto[] };

/** CommunityToken.BackingMode: 0 Unbacked, 1 SingleAsset. */
export function backingModeLabel(mode: unknown): "unbacked" | "single-asset" | "unknown" {
  if (Number(mode) === 0) return "unbacked";
  if (Number(mode) === 1) return "single-asset";
  return "unknown";
}

/** Functions that revert with NotBacked on an Unbacked token. */
export const BACKED_ONLY_FUNCTIONS = ["mint", "redeem", "depositToTreasury", "withdrawFromTreasury", "requestEmergencyWithdrawal", "executeEmergencyWithdrawal"] as const;

export function isBackedOnly(functionName: string): boolean {
  return (BACKED_ONLY_FUNCTIONS as readonly string[]).includes(functionName);
}

/** Redemption preview mirrors CommunityToken.calculateRedemption (1:1 gross, fee in bps); 0 for Unbacked. */
export function previewRedemption(tokenAmount: bigint, feeBps: bigint, backed: boolean) {
  if (!backed) return { gross: 0n, fee: 0n, net: 0n };
  const fee = (tokenAmount * feeBps) / 10000n;
  return { gross: tokenAmount, fee, net: tokenAmount - fee };
}
