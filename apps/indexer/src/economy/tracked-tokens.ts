/**
 * ERC-20 tokens whose direct transfers into a community Safe the indexer records as inflows (SHI-247). Money that
 * reaches the Safe without passing through a protocol event (for example USDC sent from an exchange) is invisible
 * otherwise: Ponder needs a static address list to watch a token no registry key points to.
 */
export const TRACKED_TOKENS_PLACEHOLDER = "0x000000000000000000000000000000000000dead";

const ADDRESS = /^0x[0-9a-fA-F]{40}$/;

/** `TREASURY_TRACKED_TOKENS` is a comma separated address list. Empty yields an inert placeholder (no real token has it). */
export const parseTrackedTokens = (raw: string | undefined): string[] => {
  const parts = (raw ?? "").split(",").map((part) => part.trim()).filter(Boolean);
  if (parts.length === 0) return [TRACKED_TOKENS_PLACEHOLDER];
  const seen = new Set<string>();
  for (const part of parts) {
    if (!ADDRESS.test(part)) throw new Error(`TREASURY_TRACKED_TOKENS contains an invalid address: ${part}`);
    seen.add(part.toLowerCase());
  }
  return [...seen];
};
