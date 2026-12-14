export type TokenEventKind =
  | "minted"
  | "redeemed"
  | "redemptionFeeUpdated"
  | "treasuryUpdated"
  | "maxSupplyUpdated";

/** a/b/c carry the event's numeric args in declaration order (see handlers). */
export type TokenEventRow = { kind: TokenEventKind; a: bigint; b: bigint; c: bigint };

export type TokenSummary = {
  mintedTokens: bigint;
  mintedBacking: bigint;
  redeemedTokens: bigint;
  redeemedBacking: bigint;
  fees: bigint;
  /** Deprecated: the token is reserve-only (SHI-280), there is no treasury deposit. Always 0, kept so API consumers do not break. */
  treasuryDeposited: bigint;
  /** Deprecated: see `treasuryDeposited`. */
  treasuryWithdrawn: bigint;
};

export function summarizeToken(events: TokenEventRow[]): TokenSummary {
  const out: TokenSummary = { mintedTokens: 0n, mintedBacking: 0n, redeemedTokens: 0n, redeemedBacking: 0n, fees: 0n, treasuryDeposited: 0n, treasuryWithdrawn: 0n };
  for (const e of events) {
    switch (e.kind) {
      case "minted": // TokensMinted(to, usdcAmount=a, tokensAmount=b)
        out.mintedBacking += e.a;
        out.mintedTokens += e.b;
        break;
      case "redeemed": // TokensRedeemed(from, tokensAmount=a, usdcAmount=b, fee=c)
        out.redeemedTokens += e.a;
        out.redeemedBacking += e.b;
        out.fees += e.c;
        break;
      default:
    }
  }
  return out;
}
