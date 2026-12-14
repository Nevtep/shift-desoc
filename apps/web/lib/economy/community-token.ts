export type TokenSummaryDto = {
  mintedTokens: string;
  mintedBacking: string;
  redeemedTokens: string;
  redeemedBacking: string;
  fees: string;
};

export type TokenEventDto = { id: string; kind: string; account: string | null; a: string; b: string; c: string; note: string | null; txHash: string; at: string };

export type TokenDto = { communityId: number; summary: TokenSummaryDto; events: TokenEventDto[] };

/** Redemption preview mirrors CommunityToken.calculateRedemption (1:1 gross; the fee in bps goes to the treasury). */
export function previewRedemption(tokenAmount: bigint, feeBps: bigint) {
  const fee = (tokenAmount * feeBps) / 10000n;
  return { gross: tokenAmount, fee, net: tokenAmount - fee };
}

/** CommunityToken.decimals() equals the backing token's; there is no safe default, so an unreadable value is null. */
export function onchainDecimals(raw: unknown): number | null {
  if (typeof raw !== "number" && typeof raw !== "bigint") return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 && n <= 77 ? n : null;
}
