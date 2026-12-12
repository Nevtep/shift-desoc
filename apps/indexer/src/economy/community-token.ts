export type TokenEventKind =
  | "minted"
  | "redeemed"
  | "treasuryDeposit"
  | "treasuryWithdrawal"
  | "emergencyRequested"
  | "emergencyExecuted"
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
  treasuryDeposited: bigint;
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
      case "treasuryDeposit":
        out.treasuryDeposited += e.a;
        break;
      case "treasuryWithdrawal":
        out.treasuryWithdrawn += e.a;
        break;
      default:
    }
  }
  return out;
}
